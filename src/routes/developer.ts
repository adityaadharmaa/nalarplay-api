import { Hono } from 'hono';
import { requireAuth } from '../middleware/auth.js';
import { createDeveloperSignedUploadUrl } from '../services/developerService.js';
import type { DeveloperAssetType } from '../types/developer.js';
import type { AppEnv } from '../types/hono.js';

export const developerRoutes = new Hono<AppEnv>();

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
    const message = err instanceof Error ? err.message : 'Gagal membuat Signed Upload URL';
    const isClientError =
      message.includes('wajib') || message.includes('Ukuran') || message.includes('valid');
    return c.json({ ok: false, error: message }, isClientError ? 400 : 500);
  }
});
