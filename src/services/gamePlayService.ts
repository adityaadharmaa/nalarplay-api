import crypto from 'node:crypto';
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

const MIN_SESSION_DURATION_SEC = 10;
const MAX_SESSION_AGE_SEC = 7200;
const MAX_COINS_PER_SEC = 3;
const SCORE_PER_COIN = 10;
const MAX_COINS_PER_SESSION = 250;
const DAILY_COIN_CAP = 1500;
const CLAIM_COOLDOWN_SEC = 12;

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

function hashFingerprint(raw: string): string {
  return crypto.createHash('sha256').update(raw || 'unknown').digest('hex').slice(0, 16);
}

export async function startGameSession(
  userId: string,
  params: {
    gameSlug?: unknown;
    ip?: string;
    userAgent?: string;
  }
) {
  const gameSlug = sanitizeSlug(params.gameSlug ?? 'juragan-ojol');
  const supabase = getSupabaseAdmin();

  // Hanguskan sesi menggantung agar user tidak bisa menimbun tiket sesi
  await supabase
    .from('game_sessions')
    .update({ status: 'expired', flag_reason: 'SUPERSEDED_BY_NEW_SESSION' })
    .eq('user_id', userId)
    .eq('status', 'active');

  const nonce = crypto.randomBytes(16).toString('hex');
  const ipHash = hashFingerprint(params.ip || 'unknown');
  const uaHash = hashFingerprint(params.userAgent || 'unknown');

  const { data, error } = await supabase
    .from('game_sessions')
    .insert({
      user_id: userId,
      game_slug: gameSlug,
      nonce,
      ip_hash: ipHash,
      ua_hash: uaHash,
    })
    .select('id, nonce, started_at')
    .single();

  if (error || !data) {
    throw new GamePlayHttpError(500, 'Gagal memulai sesi permainan.');
  }

  return {
    sessionId: data.id,
    session_id: data.id,
    gameSlug,
    nonce: data.nonce,
    startedAt: data.started_at,
    minDurationSec: MIN_SESSION_DURATION_SEC,
  };
}

export async function creditGameRewardCoins(
  userId: string,
  params: {
    gameSlug?: unknown;
    sessionId?: unknown;
    nonce?: unknown;
    coins?: unknown;
    amount?: unknown;
    score?: unknown;
    durationSec?: unknown;
  }
) {
  const gameSlug = sanitizeSlug(params.gameSlug ?? 'juragan-ojol');
  const sessionId = typeof params.sessionId === 'string' ? params.sessionId.trim() : '';
  const nonce = typeof params.nonce === 'string' ? params.nonce.trim() : '';

  if (!sessionId || !nonce) {
    throw new GamePlayHttpError(
      400,
      'Tiket sesi permainan (sessionId & nonce) wajib disertakan.'
    );
  }

  const rawScore = Number(params.score ?? 0);
  const score = Number.isFinite(rawScore) ? Math.max(0, Math.floor(rawScore)) : 0;

  const rawCoins = params.coins !== undefined ? params.coins : params.amount;
  const parsedCoins = rawCoins !== undefined && rawCoins !== null ? Math.floor(Number(rawCoins)) : null;
  const requestedCoins =
    parsedCoins !== null && Number.isSafeInteger(parsedCoins) && parsedCoins > 0
      ? parsedCoins
      : null;

  if (score <= 0 && !requestedCoins) {
    throw new GamePlayHttpError(400, 'Skor atau klaim reward permainan tidak valid.');
  }

  const lockKey = `game-reward:${userId}`;
  if (inFlightGameLocks.has(lockKey)) {
    throw new GamePlayHttpError(429, 'Permintaan klaim reward sedang diproses.');
  }

  const task = (async () => {
    const supabase = getSupabaseAdmin();

    const { data, error } = await supabase.rpc('claim_game_reward_v2', {
      p_session_id: sessionId,
      p_user_id: userId,
      p_game_slug: gameSlug,
      p_nonce: nonce,
      p_score: score,
      p_requested_coins: requestedCoins,
      p_min_duration_sec: MIN_SESSION_DURATION_SEC,
      p_max_session_age_sec: MAX_SESSION_AGE_SEC,
      p_max_coins_per_sec: MAX_COINS_PER_SEC,
      p_score_per_coin: SCORE_PER_COIN,
      p_max_coins_per_session: MAX_COINS_PER_SESSION,
      p_daily_coin_cap: DAILY_COIN_CAP,
      p_cooldown_sec: CLAIM_COOLDOWN_SEC,
    });

    if (error) {
      const msg = error.message || '';
      if (msg.includes('SESSION_NOT_FOUND')) {
        throw new GamePlayHttpError(404, 'Sesi permainan tidak ditemukan.');
      }
      if (msg.includes('SESSION_ALREADY_USED')) {
        throw new GamePlayHttpError(409, 'Reward untuk sesi permainan ini sudah diklaim.');
      }
      if (msg.includes('SESSION_EXPIRED')) {
        throw new GamePlayHttpError(410, 'Sesi permainan telah kedaluwarsa. Mulai ulang game.');
      }
      if (
        msg.includes('DURATION_TOO_SHORT') ||
        msg.includes('IMPOSSIBLE_REWARD_RATE') ||
        msg.includes('INVALID_NONCE') ||
        msg.includes('SLUG_MISMATCH')
      ) {
        throw new GamePlayHttpError(403, 'Aktivitas permainan terdeteksi tidak valid.');
      }
      if (msg.includes('CLAIM_COOLDOWN')) {
        throw new GamePlayHttpError(429, 'Terlalu cepat mengklaim reward. Tunggu beberapa detik.');
      }
      if (msg.includes('DAILY_CAP_REACHED')) {
        throw new GamePlayHttpError(429, 'Batas maksimal Koin bermain harian sudah tercapai.');
      }
      throw new GamePlayHttpError(400, `Klaim reward ditolak: ${msg}`);
    }

    const rpcResult = (data ?? {}) as Record<string, unknown>;
    const creditedCoins = Number(rpcResult.credited_coins ?? 0) || 0;

    // Tandai misi harian "Mainkan Game Simulasi Hari Ini" otomatis selesai
    await recordDailyMissionProgress(userId, 'daily_play_game', 1).catch(() => null);

    invalidateCache(`auth:session:${userId}`);
    const snap = await getWalletSnapshot(userId);

    return {
      gameSlug,
      sessionId,
      creditedCoins,
      elapsedSec: Number(rpcResult.elapsed_sec ?? 0),
      dailyEarned: Number(rpcResult.daily_earned ?? 0),
      dailyCap: Number(rpcResult.daily_cap ?? DAILY_COIN_CAP),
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

type PublishedGameItem = Record<string, unknown>;

let cachedGamesList: { items: PublishedGameItem[]; expiresAt: number } | null = null;
let inFlightGamesFetch: Promise<PublishedGameItem[]> | null = null;

export async function listPublishedGames(): Promise<PublishedGameItem[]> {
  const now = Date.now();
  if (cachedGamesList && cachedGamesList.expiresAt > now) {
    return cachedGamesList.items;
  }
  if (inFlightGamesFetch) {
    return inFlightGamesFetch;
  }

  inFlightGamesFetch = (async () => {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.from('games').select('*');
    if (error) {
      throw new GamePlayHttpError(500, `Gagal memuat katalog game: ${error.message}`);
    }

    const rows = Array.isArray(data) ? (data as Array<Record<string, unknown>>) : [];
    const items: PublishedGameItem[] = rows
      .filter((row) => {
        const st = String(row.status ?? 'published').toLowerCase();
        return st === 'published' || st === 'active' || st === 'live';
      })
      .sort((a, b) => {
        const orderA = Number(a.sort_order ?? a.sortOrder ?? 999);
        const orderB = Number(b.sort_order ?? b.sortOrder ?? 999);
        if (orderA !== orderB) return orderA - orderB;
        return String(b.created_at ?? '').localeCompare(String(a.created_at ?? ''));
      })
      .map((row) => {
        const coverUrl = (row.cover_url ??
          row.coverUrl ??
          row.thumbnail_url ??
          row.thumbnailUrl ??
          null) as string | null;
        const gameUrl = (row.game_url ??
          row.gameUrl ??
          row.play_url ??
          row.build_url ??
          null) as string | null;
        const sortOrder = Number(row.sort_order ?? row.sortOrder ?? 0) || 0;
        const isFeatured = Boolean(row.is_featured ?? row.isFeatured ?? false);
        const playsCount = Number(row.plays_count ?? row.playsCount ?? 0) || 0;

        return {
          ...row,
          id: String(row.id ?? row.slug ?? ''),
          slug: String(row.slug ?? ''),
          title: String(row.title ?? 'Untitled Game'),
          description: String(row.description ?? ''),
          category: String(row.category ?? 'Simulation'),
          status: String(row.status ?? 'published'),
          sortOrder,
          sort_order: sortOrder,
          coverUrl,
          cover_url: coverUrl,
          gameUrl,
          game_url: gameUrl,
          isFeatured,
          is_featured: isFeatured,
          playsCount,
          plays_count: playsCount,
        };
      });

    cachedGamesList = {
      items,
      expiresAt: Date.now() + 60_000,
    };
    return items;
  })().finally(() => {
    inFlightGamesFetch = null;
  });

  return inFlightGamesFetch;
}
