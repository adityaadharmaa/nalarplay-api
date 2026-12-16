import { Hono } from 'hono';
import { requireAuth } from '../middleware/auth.js';
import {
  GamePlayHttpError,
  creditGameRewardCoins,
  listPublishedGames,
  loadGameCloudSave,
  saveGameCloudSave,
} from '../services/gamePlayService.js';

function getAuthUserId(c: unknown): string {
  const ctx = c as { get?: (key: string) => { id?: string } | undefined };
  const user = typeof ctx.get === 'function' ? ctx.get('user') : undefined;
  if (!user?.id) {
    throw new GamePlayHttpError(401, 'Sesi tidak valid. Silakan login kembali.');
  }
  return user.id;
}

export const gameRoutes = new Hono();

// GET /games
gameRoutes.get('/', async (c) => {
  try {
    const games = await listPublishedGames();
    return c.json({
      ok: true,
      total: games.length,
      games,
    });
  } catch (err) {
    if (err instanceof GamePlayHttpError) {
      return c.json(
        { ok: false, error: err.message },
        err.status as 400 | 401 | 404 | 429 | 500
      );
    }
    const msg = err instanceof Error ? err.message : 'Gagal memuat daftar game.';
    return c.json({ ok: false, error: msg }, 500);
  }
});

// POST /games/reward
gameRoutes.post('/reward', requireAuth, async (c) => {
  try {
    const userId = getAuthUserId(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const result = await creditGameRewardCoins(userId, {
      gameSlug: body.gameSlug ?? body.game_slug ?? body.slug,
      coins: body.coins ?? body.amount ?? body.rewardCoins,
      score: body.score,
      durationSec: body.durationSec ?? body.duration_sec,
    });
    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err instanceof GamePlayHttpError) {
      return c.json(
        { ok: false, error: err.message },
        err.status as 400 | 401 | 404 | 429 | 500
      );
    }
    const msg = err instanceof Error ? err.message : 'Gagal mengklaim reward game.';
    return c.json({ ok: false, error: msg }, 500);
  }
});

// GET /games/:slug/save
gameRoutes.get('/:slug/save', requireAuth, async (c) => {
  try {
    const userId = getAuthUserId(c);
    const slug = c.req.param('slug');
    const result = await loadGameCloudSave(userId, slug);
    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err instanceof GamePlayHttpError) {
      return c.json(
        { ok: false, error: err.message },
        err.status as 400 | 401 | 404 | 500
      );
    }
    const msg = err instanceof Error ? err.message : 'Gagal memuat Cloud Save.';
    return c.json({ ok: false, error: msg }, 500);
  }
});

// PUT /games/:slug/save
gameRoutes.put('/:slug/save', requireAuth, async (c) => {
  try {
    const userId = getAuthUserId(c);
    const slug = c.req.param('slug');
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const saveData = body.saveData ?? body.save_data ?? body.data;
    const result = await saveGameCloudSave(userId, slug, saveData);
    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err instanceof GamePlayHttpError) {
      return c.json(
        { ok: false, error: err.message },
        err.status as 400 | 401 | 404 | 500
      );
    }
    const msg = err instanceof Error ? err.message : 'Gagal menyimpan Cloud Save.';
    return c.json({ ok: false, error: msg }, 500);
  }
});
