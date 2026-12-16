import { Hono } from 'hono';
import type { AppEnv } from '../types/hono.js';
import { requireAuth } from '../middleware/auth.js';
import {
  GamePlayHttpError,
  creditGameRewardCoins,
  listPublishedGames,
  loadGameCloudSave,
  saveGameCloudSave,
  startGameSession,
} from '../services/gamePlayService.js';

type HttpStatus = 400 | 401 | 403 | 404 | 409 | 410 | 429 | 500;

function getAuthUserId(c: { get: (key: 'user') => { id?: string } | undefined }): string {
  const user = c.get('user');
  if (!user?.id) {
    throw new GamePlayHttpError(401, 'Sesi tidak valid. Silakan login kembali.');
  }
  return user.id;
}

export const gameRoutes = new Hono<AppEnv>();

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
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    const msg = err instanceof Error ? err.message : 'Gagal memuat daftar game.';
    return c.json({ ok: false, error: msg }, 500);
  }
});

// POST /games/start & POST /games/:slug/start
gameRoutes.post('/start', requireAuth, async (c) => {
  try {
    const userId = getAuthUserId(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const result = await startGameSession(userId, {
      gameSlug: body.gameSlug ?? body.game_slug ?? body.slug,
      ip: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || '',
      userAgent: c.req.header('user-agent') || '',
    });
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof GamePlayHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    const msg = err instanceof Error ? err.message : 'Gagal memulai sesi permainan.';
    return c.json({ ok: false, error: msg }, 500);
  }
});

gameRoutes.post('/:slug/start', requireAuth, async (c) => {
  try {
    const userId = getAuthUserId(c);
    const slug = c.req.param('slug');
    const result = await startGameSession(userId, {
      gameSlug: slug,
      ip: c.req.header('cf-connecting-ip') || c.req.header('x-forwarded-for') || '',
      userAgent: c.req.header('user-agent') || '',
    });
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof GamePlayHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    const msg = err instanceof Error ? err.message : 'Gagal memulai sesi permainan.';
    return c.json({ ok: false, error: msg }, 500);
  }
});

// POST /games/reward & POST /games/:slug/claim
gameRoutes.post('/reward', requireAuth, async (c) => {
  try {
    const userId = getAuthUserId(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const result = await creditGameRewardCoins(userId, {
      gameSlug: body.gameSlug ?? body.game_slug ?? body.slug,
      sessionId: body.sessionId ?? body.session_id,
      nonce: body.nonce,
      coins: body.coins ?? body.amount ?? body.rewardCoins,
      score: body.score,
      durationSec: body.durationSec ?? body.duration_sec,
    });
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof GamePlayHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    const msg = err instanceof Error ? err.message : 'Gagal mengklaim reward game.';
    return c.json({ ok: false, error: msg }, 500);
  }
});

gameRoutes.post('/:slug/claim', requireAuth, async (c) => {
  try {
    const userId = getAuthUserId(c);
    const slug = c.req.param('slug');
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const result = await creditGameRewardCoins(userId, {
      gameSlug: slug,
      sessionId: body.sessionId ?? body.session_id,
      nonce: body.nonce,
      coins: body.coins ?? body.amount ?? body.rewardCoins,
      score: body.score,
      durationSec: body.durationSec ?? body.duration_sec,
    });
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof GamePlayHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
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
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof GamePlayHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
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
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof GamePlayHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    const msg = err instanceof Error ? err.message : 'Gagal menyimpan Cloud Save.';
    return c.json({ ok: false, error: msg }, 500);
  }
});
