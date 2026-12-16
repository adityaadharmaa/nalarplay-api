import { getSupabaseAdmin } from '../lib/supabase.js';
import { getCached, setCached } from '../lib/ttlCache.js';

export type LeaderboardMetric = 'coins' | 'diamonds';

export interface LeaderboardPlayer {
  id: string;
  rank: number;
  username: string | null;
  display_name: string;
  full_name: string;
  avatar_url: string | null;
  banner_url: string | null;
  coins: number;
  diamonds: number;
  is_vip: boolean;
}

const inFlightLeaderboard = new Map<string, Promise<LeaderboardPlayer[]>>();

function resolvePlayerDisplayName(row: Record<string, unknown>): string {
  const candidates = [row.display_name, row.full_name, row.username];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      return c.trim();
    }
  }
  const email = typeof row.email === 'string' ? row.email.trim() : '';
  if (email.includes('@')) {
    return email.split('@')[0];
  }
  return 'Juragan NalarPlay';
}

export async function getLeaderboard(params: {
  metric?: string;
  limit?: number;
}): Promise<{ metric: LeaderboardMetric; limit: number; players: LeaderboardPlayer[] }> {
  const metric: LeaderboardMetric = params.metric === 'diamonds' ? 'diamonds' : 'coins';
  const rawLimit = Number(params.limit ?? 20);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(100, Math.max(1, Math.floor(rawLimit)))
    : 20;

  const cacheKey = `leaderboard:${metric}:${limit}`;
  const cached = getCached<LeaderboardPlayer[]>(cacheKey);
  if (cached) {
    return { metric, limit, players: cached };
  }

  const existing = inFlightLeaderboard.get(cacheKey);
  if (existing) {
    const players = await existing;
    return { metric, limit, players };
  }

  const task = (async () => {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('profiles')
      .select(
        'id, username, display_name, full_name, avatar_url, banner_url, coins, diamonds, is_vip, is_banned, email'
      )
      .not('email', 'is', null)
      .neq('email', '')
      .or('is_banned.is.null,is_banned.eq.false')
      .order(metric, { ascending: false, nullsFirst: false })
      .order('updated_at', { ascending: true })
      .limit(limit);

    if (error) {
      throw new Error(`Gagal memuat leaderboard: ${error.message}`);
    }

    const rows = Array.isArray(data) ? (data as Array<Record<string, unknown>>) : [];
    const players: LeaderboardPlayer[] = rows.map((row, index) => {
      const displayName = resolvePlayerDisplayName(row);
      const fullName =
        typeof row.full_name === 'string' && row.full_name.trim()
          ? row.full_name.trim()
          : displayName;

      return {
        id: String(row.id),
        rank: index + 1,
        username: typeof row.username === 'string' ? row.username : null,
        display_name: displayName,
        full_name: fullName,
        avatar_url: typeof row.avatar_url === 'string' ? row.avatar_url : null,
        banner_url: typeof row.banner_url === 'string' ? row.banner_url : null,
        coins: Math.max(0, Math.round(Number(row.coins) || 0)),
        diamonds: Math.max(0, Math.round(Number(row.diamonds) || 0)),
        is_vip: Boolean(row.is_vip),
      };
    });

    return setCached(cacheKey, players, 30_000);
  })().finally(() => {
    inFlightLeaderboard.delete(cacheKey);
  });

  inFlightLeaderboard.set(cacheKey, task);
  const players = await task;
  return { metric, limit, players };
}
