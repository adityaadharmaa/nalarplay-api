import { Hono } from 'hono';
import type { AppEnv } from '../types/hono.js';
import { requireAuth } from '../middleware/auth.js';
import {
  ProfileHttpError,
  createProfileMediaUploadUrl,
  getUserProfile,
  toggleFavoriteGame,
  updateUserProfile,
} from '../services/profileService.js';

type HttpStatus = 400 | 401 | 403 | 404 | 409 | 500;

export const profileRoutes = new Hono<AppEnv>();

profileRoutes.get('/me', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    const profile = await getUserProfile(user.id);
    return c.json({ ok: true, profile });
  } catch (err) {
    if (err instanceof ProfileHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    return c.json({ ok: false, error: 'Gagal memuat profil.' }, 500);
  }
});

profileRoutes.patch('/me', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const profile = await updateUserProfile(user.id, body);
    return c.json({ ok: true, profile });
  } catch (err) {
    if (err instanceof ProfileHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    return c.json({ ok: false, error: 'Gagal memperbarui profil.' }, 500);
  }
});

profileRoutes.put('/me', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const profile = await updateUserProfile(user.id, body);
    return c.json({ ok: true, profile });
  } catch (err) {
    if (err instanceof ProfileHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    return c.json({ ok: false, error: 'Gagal memperbarui profil.' }, 500);
  }
});

profileRoutes.post('/favorites/:gameId', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    const gameId = c.req.param('gameId') ?? '';
    if (!gameId) {
      return c.json({ ok: false, error: 'ID atau slug game tidak valid.' }, 400);
    }
    const result = await toggleFavoriteGame(user.id, gameId);
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof ProfileHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    return c.json({ ok: false, error: 'Gagal memperbarui favorit.' }, 500);
  }
});

profileRoutes.post('/media-url', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const result = await createProfileMediaUploadUrl(user.id, body);
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof ProfileHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    return c.json({ ok: false, error: 'Gagal membuat URL unggah media.' }, 500);
  }
});
