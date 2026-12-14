import { Hono } from 'hono';
import { requireAuth } from '../middleware/auth.js';
import {
  isAdminUser,
  listDeveloperApplicationsForAdmin,
  reviewDeveloperApplication,
} from '../services/adminService.js';
import { DeveloperHttpError } from '../services/developerService.js';
import type { AppEnv } from '../types/hono.js';

export const adminRoutes = new Hono<AppEnv>();

// Middleware wajib autentikasi + email user aktif di public.admin_users
adminRoutes.use('*', requireAuth, async (c, next) => {
  const user = c.get('user');
  const admin = await isAdminUser(user.email ?? null, user.id);
  if (!admin) {
    return c.json(
      {
        ok: false,
        error: 'Akses ditolak. Hanya Admin yang dapat mengakses endpoint ini.',
      },
      403
    );
  }
  await next();
});

adminRoutes.get('/developer-applications', async (c) => {
  try {
    const status = c.req.query('status');
    const result = await listDeveloperApplicationsForAdmin(status);
    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err instanceof DeveloperHttpError) {
      return c.json({ ok: false, error: err.message }, err.status);
    }
    return c.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Gagal memuat daftar pengajuan developer',
      },
      500
    );
  }
});

adminRoutes.post('/developer-applications/:id/review', async (c) => {
  try {
    const user = c.get('user');
    const applicationId = c.req.param('id') || '';
    const body = (await c.req.json().catch(() => ({}))) as {
      action?: 'approve' | 'reject';
      adminNote?: string;
    };

    const result = await reviewDeveloperApplication({
      applicationId,
      adminUserId: user.id,
      action: body.action as 'approve' | 'reject',
      adminNote: typeof body.adminNote === 'string' ? body.adminNote : undefined,
    });

    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err instanceof DeveloperHttpError) {
      return c.json({ ok: false, error: err.message }, err.status);
    }
    return c.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Gagal memproses tinjauan pengajuan developer',
      },
      500
    );
  }
});
