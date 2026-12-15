import { Hono } from 'hono';
import { requireAuth } from '../middleware/auth.js';
import {
  MissionHttpError,
  getUserDailyMissions,
  claimUserDailyMission,
} from '../services/missionService.js';

function getAuthUserId(c: unknown): string {
  const ctx = c as { get?: (key: string) => { id?: string } | undefined };
  const user = typeof ctx.get === 'function' ? ctx.get('user') : undefined;
  if (!user?.id) {
    throw new MissionHttpError(401, 'Sesi tidak valid. Silakan login kembali.');
  }
  return user.id;
}

export const missionRoutes = new Hono();

// GET /missions
missionRoutes.get('/', requireAuth, async (c) => {
  try {
    const userId = getAuthUserId(c);
    const result = await getUserDailyMissions(userId);
    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err instanceof MissionHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as 400 | 401 | 404 | 500);
    }
    const msg = err instanceof Error ? err.message : 'Gagal memuat misi harian.';
    return c.json({ ok: false, error: msg }, 500);
  }
});

// POST /missions/claim
missionRoutes.post('/claim', requireAuth, async (c) => {
  try {
    const userId = getAuthUserId(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const missionId = body.missionId ?? body.mission_id ?? body.id;
    const result = await claimUserDailyMission(userId, missionId);
    return c.json({
      ok: true,
      ...(result as Record<string, unknown>),
    });
  } catch (err) {
    if (err instanceof MissionHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as 400 | 401 | 404 | 500);
    }
    const msg = err instanceof Error ? err.message : 'Gagal mengklaim hadiah misi.';
    return c.json({ ok: false, error: msg }, 500);
  }
});
