import { Hono, type Context } from 'hono';
import { requireAuth } from '../middleware/auth.js';
import {
  createGameCoverSignedUploadUrl,
  createGameForAdmin,
  deleteGameForAdmin,
  deletePlayerForAdmin,
  isAdminUser,
  listDeveloperApplicationsForAdmin,
  listGamesForAdmin,
  listPlayersForAdmin,
  reviewDeveloperApplication,
  updateGameForAdmin,
  updatePlayerForAdmin,
  saveDonationConfigForAdmin,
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

// ============================================================================
// MODERASI DEVELOPER
// ============================================================================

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

// ============================================================================
// MANAJEMEN PEMAIN (PROFILES VIA SERVICE_ROLE)
// ============================================================================

adminRoutes.get('/players', async (c) => {
  try {
    const search = c.req.query('search');
    const filter = c.req.query('filter');
    const result = await listPlayersForAdmin({ search, filter });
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
        error: err instanceof Error ? err.message : 'Gagal memuat daftar pemain',
      },
      500
    );
  }
});

const handleUpdatePlayer = async (c: Context<AppEnv>) => {
  try {
    const playerId = c.req.param('id') || '';
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const player = await updatePlayerForAdmin({
      playerId,
      diamonds: body.diamonds,
      coins: body.coins,
      is_vip: body.is_vip,
      isVip: body.isVip,
      is_banned: body.is_banned,
      isBanned: body.isBanned,
      username: body.username,
      full_name: body.full_name,
      fullName: body.fullName,
      role: body.role,
    });
    return c.json({
      ok: true,
      message: 'Data pemain berhasil diperbarui',
      player,
    });
  } catch (err) {
    if (err instanceof DeveloperHttpError) {
      return c.json({ ok: false, error: err.message }, err.status);
    }
    return c.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Gagal memperbarui data pemain',
      },
      500
    );
  }
};

adminRoutes.patch('/players/:id', handleUpdatePlayer);
adminRoutes.post('/players/:id', handleUpdatePlayer);

adminRoutes.delete('/players/:id', async (c) => {
  try {
    const user = c.get('user');
    const playerId = c.req.param('id') || '';
    const result = await deletePlayerForAdmin({
      playerId,
      currentAdminUserId: user.id,
    });
    return c.json({
      ok: true,
      message: 'Akun pemain berhasil dihapus dari sistem',
      ...result,
    });
  } catch (err) {
    if (err instanceof DeveloperHttpError) {
      return c.json({ ok: false, error: err.message }, err.status);
    }
    return c.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Gagal menghapus akun pemain',
      },
      500
    );
  }
});

// ============================================================================
// MANAJEMEN GAME KATALOG (GAMES VIA SERVICE_ROLE)
// ============================================================================

adminRoutes.get('/games', async (c) => {
  try {
    const result = await listGamesForAdmin();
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
        error: err instanceof Error ? err.message : 'Gagal memuat daftar game',
      },
      500
    );
  }
});

adminRoutes.post('/games', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const game = await createGameForAdmin({
      title: body.title,
      slug: body.slug,
      status: body.status,
      category: body.category,
      sortOrder: body.sortOrder,
      sort_order: body.sort_order,
      description: body.description,
      coverUrl: body.coverUrl,
      cover_url: body.cover_url,
    });
    return c.json({
      ok: true,
      game,
    });
  } catch (err) {
    if (err instanceof DeveloperHttpError) {
      return c.json({ ok: false, error: err.message }, err.status);
    }
    return c.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Gagal menambahkan game baru',
      },
      500
    );
  }
});

const handleUpdateGame = async (c: Context<AppEnv>) => {
  try {
    const gameId = c.req.param('id') || '';
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const game = await updateGameForAdmin(gameId, {
      title: body.title,
      slug: body.slug,
      status: body.status,
      category: body.category,
      sortOrder: body.sortOrder,
      sort_order: body.sort_order,
      description: body.description,
      coverUrl: body.coverUrl,
      cover_url: body.cover_url,
    });
    return c.json({
      ok: true,
      game,
    });
  } catch (err) {
    if (err instanceof DeveloperHttpError) {
      return c.json({ ok: false, error: err.message }, err.status);
    }
    return c.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Gagal memperbarui game',
      },
      500
    );
  }
};

adminRoutes.patch('/games/:id', handleUpdateGame);
adminRoutes.put('/games/:id', handleUpdateGame);

adminRoutes.delete('/games/:id', async (c) => {
  try {
    const gameId = c.req.param('id') || '';
    const result = await deleteGameForAdmin(gameId);
    return c.json({
      ok: true,
      message: 'Game berhasil dihapus dari katalog',
      ...result,
    });
  } catch (err) {
    if (err instanceof DeveloperHttpError) {
      return c.json({ ok: false, error: err.message }, err.status);
    }
    return c.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Gagal menghapus game',
      },
      500
    );
  }
});

adminRoutes.post('/games/upload-cover-url', async (c) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as {
      fileName?: string;
      contentType?: string;
      fileSize?: number;
      gameSlug?: string;
    };
    if (!body.fileName || typeof body.fileName !== 'string') {
      return c.json({ ok: false, error: 'Field fileName wajib diisi.' }, 400);
    }
    const result = await createGameCoverSignedUploadUrl({
      fileName: body.fileName,
      contentType: body.contentType,
      fileSize: typeof body.fileSize === 'number' ? body.fileSize : undefined,
      gameSlug: body.gameSlug,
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
            : 'Gagal membuat Signed Upload URL cover game',
      },
      500
    );
  }
});

// ============================================================================
// KONFIGURASI DONASI SERVER (ADMIN)
// ============================================================================

const handleSaveDonationConfig = async (c: Context<AppEnv>) => {
  try {
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const config = await saveDonationConfigForAdmin({
      currentAmount: body.currentAmount,
      current_amount: body.current_amount,
      supporterCount: body.supporterCount,
      supporter_count: body.supporter_count,
      targetAmount: body.targetAmount,
      target_amount: body.target_amount,
      milestones: body.milestones,
      title: body.title,
      description: body.description,
      minAmount: body.minAmount,
      min_amount: body.min_amount,
      bonusRatePer1000: body.bonusRatePer1000,
      bonus_rate_per_1000: body.bonus_rate_per_1000,
      presets: body.presets,
    });

    return c.json({
      ok: true,
      config,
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
            : 'Gagal menyimpan konfigurasi donasi server',
      },
      500
    );
  }
};

adminRoutes.post('/donation/config', handleSaveDonationConfig);
adminRoutes.put('/donation/config', handleSaveDonationConfig);
