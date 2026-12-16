import { getSupabaseAdmin } from '../lib/supabase.js';
import { invalidateCache } from '../lib/ttlCache.js';

export class EconomyHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface WalletSnapshot {
  diamonds: number;
  coins: number;
  is_vip: boolean;
}

const DIAMOND_TO_COIN_RATE = 100;
const DAILY_CHECKIN_BASE_REWARD = 25;
const inFlightEconomyLocks = new Map<string, Promise<unknown>>();

function toNonNegInt(val: unknown, fallback = 0): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.round(n));
}

export function getWitaDateString(date = new Date()): string {
  const witaMs = date.getTime() + 8 * 60 * 60 * 1000;
  return new Date(witaMs).toISOString().slice(0, 10);
}

function getPreviousWitaDateString(witaDate: string): string {
  const base = new Date(`${witaDate}T00:00:00.000Z`);
  base.setUTCDate(base.getUTCDate() - 1);
  return base.toISOString().slice(0, 10);
}

function withUserLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const active = inFlightEconomyLocks.get(key) as Promise<T> | undefined;
  if (active) return active;
  const task = fn().finally(() => {
    inFlightEconomyLocks.delete(key);
  });
  inFlightEconomyLocks.set(key, task);
  return task;
}

export async function getWalletSnapshot(userId: string): Promise<{
  wallet: WalletSnapshot;
  fallback?: boolean;
}> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('profiles')
    .select('diamonds, coins, is_vip')
    .eq('id', userId)
    .maybeSingle();

  if (!error && data) {
    return {
      wallet: {
        diamonds: toNonNegInt(data.diamonds, 0),
        coins: toNonNegInt(data.coins, 0),
        is_vip: Boolean(data.is_vip),
      },
    };
  }

  // Fallback non-throwing dari topup_transactions berstatus paid/credited
  const { data: paidTx } = await supabase
    .from('topup_transactions')
    .select('diamonds, bonus_diamonds')
    .eq('user_id', userId)
    .in('status', ['paid', 'credited']);

  const sumDiamonds = Array.isArray(paidTx)
    ? paidTx.reduce(
        (acc, row) =>
          acc + toNonNegInt(row.diamonds, 0) + toNonNegInt(row.bonus_diamonds, 0),
        0
      )
    : 0;

  return {
    wallet: {
      diamonds: sumDiamonds,
      coins: 0,
      is_vip: false,
    },
    fallback: true,
  };
}

export async function convertDiamondsToCoins(
  userId: string,
  rawDiamonds: unknown
): Promise<{
  convertedDiamonds: number;
  receivedCoins: number;
  rate: number;
  wallet: WalletSnapshot;
}> {
  const diamonds = Math.round(Number(rawDiamonds));
  if (!Number.isSafeInteger(diamonds) || diamonds < 1 || diamonds > 1_000_000) {
    throw new EconomyHttpError(
      400,
      'Jumlah Berlian wajib bilangan bulat antara 1 hingga 1.000.000.'
    );
  }

  return withUserLock(`convert:${userId}`, async () => {
    const supabase = getSupabaseAdmin();
    const receivedCoins = diamonds * DIAMOND_TO_COIN_RATE;

    // Coba RPC server-side terlebih dahulu
    const rpcRes = await supabase.rpc('convert_diamonds_to_coins', {
      p_user_id: userId,
      p_diamonds: diamonds,
    });

    if (rpcRes.error) {
      // Fallback atomik via service_role
      const { data: prof, error: readErr } = await supabase
        .from('profiles')
        .select('diamonds, coins, is_vip')
        .eq('id', userId)
        .single();

      if (readErr || !prof) {
        throw new EconomyHttpError(404, 'Profil pemain tidak ditemukan.');
      }

      const currentDiamonds = toNonNegInt(prof.diamonds, 0);
      const currentCoins = toNonNegInt(prof.coins, 0);

      if (currentDiamonds < diamonds) {
        throw new EconomyHttpError(
          400,
          `Saldo Berlian tidak mencukupi (tersedia ${currentDiamonds} Berlian).`
        );
      }

      const nextDiamonds = currentDiamonds - diamonds;
      const nextCoins = currentCoins + receivedCoins;

      const { error: upErr } = await supabase
        .from('profiles')
        .update({
          diamonds: nextDiamonds,
          coins: nextCoins,
          updated_at: new Date().toISOString(),
        })
        .eq('id', userId);

      if (upErr) {
        throw new EconomyHttpError(
          500,
          `Gagal memproses konversi Berlian: ${upErr.message}`
        );
      }
    }

    invalidateCache(`auth:session:${userId}`);
    const snap = await getWalletSnapshot(userId);

    return {
      convertedDiamonds: diamonds,
      receivedCoins,
      rate: DIAMOND_TO_COIN_RATE,
      wallet: snap.wallet,
    };
  });
}

interface CheckinStorageRecord {
  lastCheckinWitaDate: string | null;
  streak: number;
  totalCheckins: number;
  history: Array<{ date: string; rewardCoins: number; claimedAt: string }>;
}

async function readCheckinRecord(userId: string): Promise<CheckinStorageRecord> {
  const supabase = getSupabaseAdmin();
  try {
    const { data, error } = await supabase.storage
      .from('game-assets')
      .download(`checkins/${userId}.json`);
    if (!error && data) {
      const parsed = JSON.parse(await data.text()) as Partial<CheckinStorageRecord>;
      return {
        lastCheckinWitaDate:
          typeof parsed.lastCheckinWitaDate === 'string'
            ? parsed.lastCheckinWitaDate
            : null,
        streak: toNonNegInt(parsed.streak, 0),
        totalCheckins: toNonNegInt(parsed.totalCheckins, 0),
        history: Array.isArray(parsed.history) ? parsed.history.slice(0, 30) : [],
      };
    }
  } catch {
    // Default kosong jika belum pernah check-in
  }
  return {
    lastCheckinWitaDate: null,
    streak: 0,
    totalCheckins: 0,
    history: [],
  };
}

async function writeCheckinRecord(
  userId: string,
  record: CheckinStorageRecord
): Promise<void> {
  const supabase = getSupabaseAdmin();
  await supabase.storage
    .from('game-assets')
    .upload(`checkins/${userId}.json`, JSON.stringify(record, null, 2), {
      contentType: 'application/json',
      upsert: true,
      cacheControl: '5',
    });
}

export async function getDailyCheckinStatus(userId: string) {
  const witaDate = getWitaDateString();
  const prevDate = getPreviousWitaDateString(witaDate);
  const [rec, snap] = await Promise.all([
    readCheckinRecord(userId),
    getWalletSnapshot(userId),
  ]);

  const claimedToday = rec.lastCheckinWitaDate === witaDate;
  const effectiveStreak =
    rec.lastCheckinWitaDate === witaDate || rec.lastCheckinWitaDate === prevDate
      ? rec.streak
      : 0;
  const nextStreak = claimedToday ? effectiveStreak : effectiveStreak + 1;
  const nextRewardCoins =
    DAILY_CHECKIN_BASE_REWARD + Math.min(6, Math.max(0, nextStreak - 1)) * 5;

  return {
    witaDate,
    claimedToday,
    streak: effectiveStreak,
    totalCheckins: rec.totalCheckins,
    rewardCoins: claimedToday
      ? rec.history[0]?.rewardCoins ?? DAILY_CHECKIN_BASE_REWARD
      : nextRewardCoins,
    wallet: snap.wallet,
  };
}

export async function claimDailyCheckin(userId: string) {
  return withUserLock(`checkin:${userId}`, async () => {
    const witaDate = getWitaDateString();
    const prevDate = getPreviousWitaDateString(witaDate);
    const rec = await readCheckinRecord(userId);

    if (rec.lastCheckinWitaDate === witaDate) {
      const snap = await getWalletSnapshot(userId);
      return {
        witaDate,
        claimedToday: true,
        alreadyClaimed: true,
        streak: rec.streak,
        totalCheckins: rec.totalCheckins,
        rewardCoins: rec.history[0]?.rewardCoins ?? DAILY_CHECKIN_BASE_REWARD,
        wallet: snap.wallet,
      };
    }

    const nextStreak = rec.lastCheckinWitaDate === prevDate ? rec.streak + 1 : 1;
    const rewardCoins =
      DAILY_CHECKIN_BASE_REWARD + Math.min(6, Math.max(0, nextStreak - 1)) * 5;

    const supabase = getSupabaseAdmin();
    const { data: prof, error: readErr } = await supabase
      .from('profiles')
      .select('coins')
      .eq('id', userId)
      .single();

    if (readErr || !prof) {
      throw new EconomyHttpError(404, 'Profil pemain tidak ditemukan.');
    }

    const nowIso = new Date().toISOString();

    let rpcRes = await supabase.rpc('add_game_coins', {
      p_user_id: userId,
      p_coins: rewardCoins,
      p_game_slug: `checkin-${witaDate}`,
    });

    if (rpcRes.error) {
      rpcRes = await supabase.rpc('add_game_coins', {
        p_user_id: userId,
        p_coins: rewardCoins,
        p_game_slug: 'juragan-ojol',
      });
    }

    if (rpcRes.error) {
      throw new EconomyHttpError(
        500,
        `Gagal menambahkan Koin absen harian: ${rpcRes.error.message}`
      );
    }

    const updatedRec: CheckinStorageRecord = {
      lastCheckinWitaDate: witaDate,
      streak: nextStreak,
      totalCheckins: rec.totalCheckins + 1,
      history: [
        { date: witaDate, rewardCoins, claimedAt: nowIso },
        ...rec.history,
      ].slice(0, 30),
    };

    await writeCheckinRecord(userId, updatedRec);
    invalidateCache(`auth:session:${userId}`);

    const snap = await getWalletSnapshot(userId);
    return {
      witaDate,
      claimedToday: true,
      alreadyClaimed: false,
      streak: nextStreak,
      totalCheckins: updatedRec.totalCheckins,
      rewardCoins,
      wallet: snap.wallet,
    };
  });
}

export async function spendUserCoins(
  userId: string,
  rawAmount: unknown,
  rawReason?: unknown
): Promise<{
  spentCoins: number;
  reason: string;
  wallet: WalletSnapshot;
}> {
  const amount = Math.round(Number(rawAmount));
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 10_000_000) {
    throw new EconomyHttpError(
      400,
      'Nominal pemotongan Koin wajib bilangan bulat positif.'
    );
  }
  const reason =
    typeof rawReason === 'string' && rawReason.trim()
      ? rawReason.trim().slice(0, 80)
      : 'portal_spend';

  return withUserLock(`spend:${userId}`, async () => {
    const supabase = getSupabaseAdmin();
    const rpcRes = await supabase.rpc('spend_portal_coins', {
      p_user_id: userId,
      p_amount: amount,
      p_reason: reason,
    });

    if (rpcRes.error) {
      const { data: prof, error: readErr } = await supabase
        .from('profiles')
        .select('coins')
        .eq('id', userId)
        .single();

      if (readErr || !prof) {
        throw new EconomyHttpError(404, 'Profil pemain tidak ditemukan.');
      }

      const currentCoins = toNonNegInt(prof.coins, 0);
      if (currentCoins < amount) {
        throw new EconomyHttpError(
          400,
          `Saldo Koin tidak mencukupi (tersedia ${currentCoins} Koin).`
        );
      }

      const { error: upErr } = await supabase
        .from('profiles')
        .update({
          coins: currentCoins - amount,
          updated_at: new Date().toISOString(),
        })
        .eq('id', userId);

      if (upErr) {
        throw new EconomyHttpError(
          500,
          `Gagal memotong saldo Koin: ${upErr.message}`
        );
      }
    }

    invalidateCache(`auth:session:${userId}`);
    const snap = await getWalletSnapshot(userId);
    return {
      spentCoins: amount,
      reason,
      wallet: snap.wallet,
    };
  });
}

export async function getWalletHistory(userId: string) {
  const supabase = getSupabaseAdmin();
  const [topupRes, donationRes, checkinRec] = await Promise.all([
    supabase
      .from('topup_transactions')
      .select('order_id, package_name, diamonds, bonus_diamonds, amount_idr, status, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(15),
    supabase
      .from('server_donations')
      .select('order_id, amount_idr, bonus_diamonds, status, paid_at, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(15),
    readCheckinRecord(userId),
  ]);

  const items: Array<Record<string, unknown>> = [];

  if (Array.isArray(topupRes.data)) {
    for (const row of topupRes.data) {
      const totalDiamonds =
        toNonNegInt(row.diamonds, 0) + toNonNegInt(row.bonus_diamonds, 0);
      items.push({
        id: String(row.order_id),
        type: 'topup',
        title: String(row.package_name || 'Top-Up Berlian'),
        deltaText: `+${totalDiamonds} Berlian`,
        amountIdr: toNonNegInt(row.amount_idr, 0),
        status: String(row.status || 'pending'),
        createdAt: String(row.created_at),
      });
    }
  }

  if (Array.isArray(donationRes.data)) {
    for (const row of donationRes.data) {
      const bonus = toNonNegInt(row.bonus_diamonds, 0);
      items.push({
        id: String(row.order_id),
        type: 'donation',
        title: 'Donasi Biaya Server',
        deltaText: bonus > 0 ? `+${bonus} Berlian` : 'Apresiasi Server',
        amountIdr: toNonNegInt(row.amount_idr, 0),
        status: String(row.status || 'pending'),
        createdAt: String(row.paid_at || row.created_at),
      });
    }
  }

  for (const ck of checkinRec.history.slice(0, 10)) {
    items.push({
      id: `checkin-${ck.date}`,
      type: 'checkin',
      title: `Absen Harian (${ck.date})`,
      deltaText: `+${ck.rewardCoins} Koin`,
      amountIdr: 0,
      status: 'paid',
      createdAt: ck.claimedAt,
    });
  }

  items.sort((a, b) =>
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  );

  return items.slice(0, 25);
}
