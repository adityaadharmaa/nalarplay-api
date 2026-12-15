import { Hono } from 'hono';
import { requireAuth } from '../middleware/auth.js';
import {
  ProfileHttpError,
  getUserProfileDetails,
  updateUserProfileDetails,
  toggleUserFavoriteGame,
  createProfileMediaSignedUploadUrl,
} from '../services/profileService.js';

function getAuthUser(c: unknown): { id: string; email?: string | null } {
  const ctx = c as {
    get?: (key: string) => { id?: string; email?: string | null } | undefined;
  };
  const user = typeof ctx.get === 'function' ? ctx.get('user') : undefined;
  if (!user?.id) {
    throw new ProfileHttpError(401, 'Sesi tidak valid. Silakan login kembali.');
  }
  return { id: user.id, email: user.email ?? null };
}

export const profileRoutes = new Hono();

// GET /profile/me
profileRoutes.get('/me', requireAuth, async (c) => {
  try {
    const user = getAuthUser(c);
    const profile = await getUserProfileDetails(user.id, user.email);
    return c.json({
      ok: true,
      profile,
    });
  } catch (err) {
    if (err instanceof ProfileHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as 400 | 401 | 404 | 500);
    }
    const msg = err instanceof Error ? err.message : 'Gagal memuat profil.';
    return c.json({ ok: false, error: msg }, 500);
  }
});

// PATCH /profile/me
profileRoutes.patch('/me', requireAuth, async (c) => {
  try {
    const user = getAuthUser(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const profile = await updateUserProfileDetails(user.id, body, user.email);
    return c.json({
      ok: true,
      profile,
    });
  } catch (err) {
    if (err instanceof ProfileHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as 400 | 401 | 404 | 500);
    }
    const msg = err instanceof Error ? err.message : 'Gagal memperbarui profil.';
    return c.json({ ok: false, error: msg }, 500);
  }
});

// POST /profile/favorites/:gameId
profileRoutes.post('/favorites/:gameId', requireAuth, async (c) => {
  try {
    const user = getAuthUser(c);
    const gameId = c.req.param('gameId');
    const result = await toggleUserFavoriteGame(user.id, gameId, user.email);
    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err instanceof ProfileHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as 400 | 401 | 404 | 500);
    }
    const msg = err instanceof Error ? err.message : 'Gagal memperbarui game favorit.';
    return c.json({ ok: false, error: msg }, 500);
  }
});

// POST /profile/media-url
profileRoutes.post('/media-url', requireAuth, async (c) => {
  try {
    const user = getAuthUser(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const result = await createProfileMediaSignedUploadUrl(user.id, body);
    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err instanceof ProfileHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as 400 | 401 | 404 | 500);
    }
    const msg = err instanceof Error ? err.message : 'Gagal membuat URL unggah media.';
    return c.json({ ok: false, error: msg }, 500);
  }
});
