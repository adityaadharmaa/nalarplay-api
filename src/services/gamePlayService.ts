import { getSupabaseAdmin } from '../lib/supabase.js';
import { invalidateCache } from '../lib/ttlCache.js';
import { getWalletSnapshot } from './economyService.js';
import { recordDailyMissionProgress } from './missionService.js';

export class GamePlayHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const inFlightGameLocks = new Map<string, Promise<unknown>>();

function sanitizeSlug(raw: unknown): string {
  const slug = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  if (!slug) {
    throw new GamePlayHttpError(400, 'Slug permainan tidak valid.');
  }
  return slug;
}

export async function creditGameRewardCoins(
  userId: string,
  params: {
    gameSlug?: unknown;
    coins?: unknown;
    amount?: unknown;
    score?: unknown;
    durationSec?: unknown;
  }
) {
  const gameSlug = sanitizeSlug(params.gameSlug ?? 'juragan-ojol');
  const rawCoins = params.coins !== undefined ? params.coins : params.amount;
  const coins = Math.round(Number(rawCoins));

  if (!Number.isSafeInteger(coins) || coins < 1 || coins > 25_000) {
    throw new GamePlayHttpError(
      400,
      'Reward Koin permainan harus berupa bilangan bulat antara 1 hingga 25.000 per klaim.'
    );
  }

  const lockKey = `game-reward:${userId}`;
  const existing = inFlightGameLocks.get(lockKey);
  if (existing) {
    throw new GamePlayHttpError(429, 'Permintaan klaim reward sedang diproses.');
  }

  const task = (async () => {
    const supabase = getSupabaseAdmin();

    const rpcRes = await supabase.rpc('add_game_coins', {
      p_user_id: userId,
      p_coins: coins,
      p_game_slug: gameSlug,
    });

    if (rpcRes.error) {
      const { data: prof, error: readErr } = await supabase
        .from('profiles')
        .select('coins')
        .eq('id', userId)
        .single();

      if (readErr || !prof) {
        throw new GamePlayHttpError(404, 'Profil pemain tidak ditemukan.');
      }

      const nextCoins = Math.max(0, Math.round(Number(prof.coins) || 0)) + coins;
      const { error: upErr } = await supabase
        .from('profiles')
        .update({
          coins: nextCoins,
          updated_at: new Date().toISOString(),
        })
        .eq('id', userId);

      if (upErr) {
        throw new GamePlayHttpError(
          500,
          `Gagal menambahkan Koin permainan: ${upErr.message}`
        );
      }
    }

    // Tandai misi harian "Mainkan Game Simulasi Hari Ini" otomatis selesai
    await recordDailyMissionProgress(userId, 'daily_play_game', 1).catch(() => null);

    invalidateCache(`auth:session:${userId}`);
    const snap = await getWalletSnapshot(userId);

    return {
      gameSlug,
      creditedCoins: coins,
      wallet: snap.wallet,
    };
  })().finally(() => {
    inFlightGameLocks.delete(lockKey);
  });

  inFlightGameLocks.set(lockKey, task);
  return task;
}

export async function loadGameCloudSave(userId: string, rawSlug: unknown) {
  const slug = sanitizeSlug(rawSlug);
  const supabase = getSupabaseAdmin();
  const path = `cloud-saves/${userId}/${slug}.json`;

  try {
    const { data, error } = await supabase.storage.from('game-assets').download(path);
    if (!error && data) {
      const parsed = JSON.parse(await data.text()) as {
        updatedAt?: string;
        saveData?: Record<string, unknown>;
      };
      return {
        slug,
        hasSave: true,
        updatedAt: parsed.updatedAt ?? null,
        saveData: parsed.saveData ?? null,
      };
    }
  } catch {
    // Belum ada cloud save
  }

  return {
    slug,
    hasSave: false,
    updatedAt: null,
    saveData: null,
  };
}

export async function saveGameCloudSave(
  userId: string,
  rawSlug: unknown,
  rawSaveData: unknown
) {
  const slug = sanitizeSlug(rawSlug);
  if (!rawSaveData || typeof rawSaveData !== 'object' || Array.isArray(rawSaveData)) {
    throw new GamePlayHttpError(400, 'Payload saveData wajib berupa objek JSON.');
  }

  const serialized = JSON.stringify(rawSaveData);
  if (serialized.length > 512 * 1024) {
    throw new GamePlayHttpError(400, 'Ukuran Cloud Save melebihi batas 512 KB.');
  }

  const nowIso = new Date().toISOString();
  const documentPayload = {
    userId,
    slug,
    updatedAt: nowIso,
    saveData: rawSaveData,
  };

  const supabase = getSupabaseAdmin();
  const path = `cloud-saves/${userId}/${slug}.json`;

  const { error: uploadErr } = await supabase.storage
    .from('game-assets')
    .upload(path, JSON.stringify(documentPayload, null, 2), {
      contentType: 'application/json',
      upsert: true,
      cacheControl: '5',
    });

  if (uploadErr) {
    throw new GamePlayHttpError(
      500,
      `Gagal menyimpan Cloud Save: ${uploadErr.message}`
    );
  }

  // Tandai aktivitas bermain untuk misi harian
  await recordDailyMissionProgress(userId, 'daily_play_game', 1).catch(() => null);

  return {
    slug,
    updatedAt: nowIso,
    saveData: rawSaveData,
  };
}
