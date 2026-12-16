import { Hono } from 'hono';
import type { AppEnv } from '../types/hono.js';
import { getLeaderboard } from '../services/leaderboardService.js';

export const leaderboardRoutes = new Hono<AppEnv>();

leaderboardRoutes.get('/', async (c) => {
  try {
    const metric = c.req.query('metric');
    const limitParam = c.req.query('limit');
    const limit = limitParam ? Number(limitParam) : 20;

    const result = await getLeaderboard({ metric, limit });
    return c.json({
      ok: true,
      metric: result.metric,
      limit: result.limit,
      total: result.players.length,
      players: result.players,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Gagal memuat leaderboard.';
    return c.json({ ok: false, error: msg }, 500);
  }
});
