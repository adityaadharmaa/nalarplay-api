import { Hono } from 'hono';
import { requireAuth } from '../middleware/auth.js';
import {
  applyAsDeveloper,
  createDeveloperSignedUploadUrl,
  DeveloperHttpError,
  getDeveloperApplicationStatus,
} from '../services/developerService.js';
import type { DeveloperAssetType } from '../types/developer.js';
import type { AppEnv } from '../types/hono.js';

export const developerRoutes = new Hono<AppEnv>();

developerRoutes.get('/application', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    const result = await getDeveloperApplicationStatus(user.id, user.email ?? null);
    return c.json({
      ok: true,
      role: result.role,
      isAdmin: result.isAdmin,
      application: result.application,
    });
  } catch (err) {
    if (err instanceof DeveloperHttpError) {
      return c.json({ ok: false, error: err.message }, err.status);
    }
    return c.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Gagal memuat status pengajuan developer',
      },
      500
    );
  }
});

developerRoutes.post('/apply', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    const body = (await c.req.json().catch(() => ({}))) as {
      studioName?: string;
      portfolioUrl?: string;
      gameConcept?: string;
      contactInfo?: string;
    };

    const application = await applyAsDeveloper({
      userId: user.id,
      userEmail: user.email ?? null,
      studioName: typeof body.studioName === 'string' ? body.studioName : '',
      portfolioUrl: typeof body.portfolioUrl === 'string' ? body.portfolioUrl : undefined,
      gameConcept: typeof body.gameConcept === 'string' ? body.gameConcept : '',
      contactInfo: typeof body.contactInfo === 'string' ? body.contactInfo : '',
    });

    return c.json({
      ok: true,
      application,
    });
  } catch (err) {
    if (err instanceof DeveloperHttpError) {
      return c.json({ ok: false, error: err.message }, err.status);
    }
    return c.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Gagal mengirim pengajuan developer',
      },
      500
    );
  }
});

developerRoutes.post('/upload-url', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    const body = (await c.req.json().catch(() => ({}))) as {
      fileName?: string;
      contentType?: string;
      fileSize?: number;
      gameSlug?: string;
      assetType?: DeveloperAssetType;
    };

    if (!body.fileName || typeof body.fileName !== 'string') {
      return c.json({ ok: false, error: 'Field fileName wajib diisi' }, 400);
    }

    const result = await createDeveloperSignedUploadUrl({
      userId: user.id,
      userEmail: user.email ?? null,
      fileName: body.fileName,
      contentType: body.contentType,
      fileSize: typeof body.fileSize === 'number' ? body.fileSize : undefined,
      gameSlug: body.gameSlug,
      assetType: body.assetType,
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
        error: err instanceof Error ? err.message : 'Gagal membuat Signed Upload URL',
      },
      500
    );
  }
});
