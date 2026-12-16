import { getSupabaseAdmin } from '../lib/supabase.js';
import { invalidateCache } from '../lib/ttlCache.js';
import { getWitaDateString, getWalletSnapshot } from './economyService.js';

export class MissionHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type DailyMissionId = 'daily_login' | 'daily_community_post' | 'daily_play_game';

interface MissionDefinition {
  id: DailyMissionId;
  title: string;
  reward: number;
  target: number;
}

const DAILY_MISSION_DEFS: MissionDefinition[] = [
  {
    id: 'daily_login',
    title: 'Login & Cek Portal Harian',
    reward: 5,
    target: 1,
  },
  {
    id: 'daily_community_post',
    title: 'Posting 1 Diskusi di Komunitas',
    reward: 10,
    target: 1,
  },
  {
    id: 'daily_play_game',
    title: 'Mainkan Game Simulasi Hari Ini',
    reward: 10,
    target: 1,
  },
];

interface DailyMissionStorageState {
  witaDate: string;
  progress: Record<DailyMissionId, number>;
  claimed: Record<DailyMissionId, boolean>;
  updatedAt: string;
}

const inFlightMissionLocks = new Map<string, Promise<unknown>>();

function createEmptyMissionState(witaDate: string): DailyMissionStorageState {
  return {
    witaDate,
    progress: {
      daily_login: 1,
      daily_community_post: 0,
      daily_play_game: 0,
    },
    claimed: {
      daily_login: false,
      daily_community_post: false,
      daily_play_game: false,
    },
    updatedAt: new Date().toISOString(),
  };
}

async function readDailyMissionState(
  userId: string,
  witaDate: string
): Promise<DailyMissionStorageState> {
  const supabase = getSupabaseAdmin();
  const path = `daily-missions/${userId}/${witaDate}.json`;
  try {
    const { data, error } = await supabase.storage.from('game-assets').download(path);
    if (!error && data) {
      const parsed = JSON.parse(await data.text()) as Partial<DailyMissionStorageState>;
      const base = createEmptyMissionState(witaDate);
      return {
        witaDate,
        progress: {
          daily_login: Math.max(1, Number(parsed.progress?.daily_login ?? 1) || 1),
          daily_community_post: Math.max(
            0,
            Number(parsed.progress?.daily_community_post ?? 0) || 0
          ),
          daily_play_game: Math.max(
            0,
            Number(parsed.progress?.daily_play_game ?? 0) || 0
          ),
        },
        claimed: {
          daily_login: Boolean(parsed.claimed?.daily_login),
          daily_community_post: Boolean(parsed.claimed?.daily_community_post),
          daily_play_game: Boolean(parsed.claimed?.daily_play_game),
        },
        updatedAt:
          typeof parsed.updatedAt === 'string'
            ? parsed.updatedAt
            : base.updatedAt,
      };
    }
  } catch {
    // Belum ada file hari ini
  }
  return createEmptyMissionState(witaDate);
}

async function writeDailyMissionState(
  userId: string,
  state: DailyMissionStorageState
): Promise<void> {
  const supabase = getSupabaseAdmin();
  const path = `daily-missions/${userId}/${state.witaDate}.json`;
  await supabase.storage
    .from('game-assets')
    .upload(path, JSON.stringify(state, null, 2), {
      contentType: 'application/json',
      upsert: true,
      cacheControl: '5',
    });
}

function formatMissionsList(state: DailyMissionStorageState) {
  return DAILY_MISSION_DEFS.map((def) => {
    const current = Math.min(def.target, state.progress[def.id] ?? 0);
    const claimed = Boolean(state.claimed[def.id]);
    return {
      id: def.id,
      title: def.title,
      reward: def.reward,
      current,
      target: def.target,
      completed: current >= def.target,
      claimed,
    };
  });
}

export async function recordDailyMissionProgress(
  userId: string,
  missionId: DailyMissionId,
  increment = 1
): Promise<void> {
  const witaDate = getWitaDateString();
  const lockKey = `mission-prog:${userId}:${witaDate}`;
  const prev = inFlightMissionLocks.get(lockKey);
  if (prev) await prev.catch(() => null);

  const task = (async () => {
    const state = await readDailyMissionState(userId, witaDate);
    state.progress[missionId] = (state.progress[missionId] ?? 0) + Math.max(1, increment);
    state.updatedAt = new Date().toISOString();
    await writeDailyMissionState(userId, state);
  })().finally(() => {
    inFlightMissionLocks.delete(lockKey);
  });

  inFlightMissionLocks.set(lockKey, task);
  await task;
}

export async function getUserDailyMissions(userId: string) {
  const witaDate = getWitaDateString();
  const [state, snap] = await Promise.all([
    readDailyMissionState(userId, witaDate),
    getWalletSnapshot(userId),
  ]);

  return {
    witaDate,
    resetNote: 'Reset 00:00 WITA',
    missions: formatMissionsList(state),
    wallet: snap.wallet,
  };
}

export async function claimUserDailyMission(userId: string, rawMissionId: unknown) {
  const missionId = String(rawMissionId ?? '').trim() as DailyMissionId;
  const def = DAILY_MISSION_DEFS.find((m) => m.id === missionId);
  if (!def) {
    throw new MissionHttpError(400, 'ID misi harian tidak valid.');
  }

  const witaDate = getWitaDateString();
  const lockKey = `mission-claim:${userId}:${witaDate}:${missionId}`;
  const existing = inFlightMissionLocks.get(lockKey);
  if (existing) return existing;

  const task = (async () => {
    const state = await readDailyMissionState(userId, witaDate);
    const current = state.progress[missionId] ?? 0;

    if (current < def.target) {
      throw new MissionHttpError(
        400,
        `Misi "${def.title}" belum selesai dikerjakan hari ini.`
      );
    }

    if (state.claimed[missionId]) {
      const snap = await getWalletSnapshot(userId);
      return {
        witaDate,
        claimedMissionId: missionId,
        alreadyClaimed: true,
        rewardCoins: def.reward,
        missions: formatMissionsList(state),
        wallet: snap.wallet,
      };
    }

    const supabase = getSupabaseAdmin();
    const { data: prof, error: readErr } = await supabase
      .from('profiles')
      .select('coins')
      .eq('id', userId)
      .single();

    if (readErr || !prof) {
      throw new MissionHttpError(404, 'Profil pemain tidak ditemukan.');
    }

    const nowIso = new Date().toISOString();

    let rpcRes = await supabase.rpc('add_game_coins', {
      p_user_id: userId,
      p_coins: def.reward,
      p_game_slug: `mission-${missionId}`,
    });

    if (rpcRes.error) {
      rpcRes = await supabase.rpc('add_game_coins', {
        p_user_id: userId,
        p_coins: def.reward,
        p_game_slug: 'juragan-ojol',
      });
    }

    if (rpcRes.error) {
      throw new MissionHttpError(
        500,
        `Gagal menambahkan Koin hadiah misi: ${rpcRes.error.message}`
      );
    }

    state.claimed[missionId] = true;
    state.updatedAt = nowIso;
    await writeDailyMissionState(userId, state);

    invalidateCache(`auth:session:${userId}`);
    const snap = await getWalletSnapshot(userId);

    return {
      witaDate,
      claimedMissionId: missionId,
      alreadyClaimed: false,
      rewardCoins: def.reward,
      missions: formatMissionsList(state),
      wallet: snap.wallet,
    };
  })().finally(() => {
    inFlightMissionLocks.delete(lockKey);
  });

  inFlightMissionLocks.set(lockKey, task);
  return task;
}
