import { Hono } from 'hono';
import { requireAuth } from '../middleware/auth.js';
import {
  createTopupOrder,
  getActiveTopupPackages,
  syncTopupOrder,
} from '../services/topupService.js';
import type { AppEnv } from '../types/hono.js';
import type { CreateTopupInput } from '../types/topup.js';

export const topupRoutes = new Hono<AppEnv>();

topupRoutes.get('/packages', async (c) => {
  try {
    const result = await getActiveTopupPackages();
    return c.json({ ok: true, ...result });
  } catch (err) {
    return c.json(
      { ok: false, error: err instanceof Error ? err.message : 'Gagal memuat paket top-up' },
      500
    );
  }
});

topupRoutes.post('/create', requireAuth, async (c) => {
  const user = c.get('user');
  let body: CreateTopupInput;

  try {
    body = await c.req.json<CreateTopupInput>();
  } catch {
    return c.json({ ok: false, error: 'Body JSON tidak valid' }, 400);
  }

  try {
    const order = await createTopupOrder(user, body);
    return c.json({
      ok: true,
      order,
      orderId: order.orderId,
      checkoutMode: order.checkoutMode,
      snapToken: order.snapToken,
      redirectUrl: order.redirectUrl,
      paymentUrl: order.redirectUrl,
      qrUrl: null,
      qrString: null,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal membuat checkout top-up';
    const status = message.includes('tidak ditemukan') || message.includes('wajib') ? 400 : 500;
    return c.json({ ok: false, error: message }, status);
  }
});

topupRoutes.post('/sync', requireAuth, async (c) => {
  const user = c.get('user');
  let orderId = c.req.query('orderId') || '';

  if (!orderId) {
    try {
      const body = await c.req.json<{ orderId?: string }>();
      orderId = body.orderId || '';
    } catch {
      // Abaikan jika body kosong
    }
  }

  if (!orderId.trim()) {
    return c.json({ ok: false, error: 'Parameter orderId wajib diisi' }, 400);
  }

  try {
    const result = await syncTopupOrder(user, orderId);
    return c.json({
      ok: true,
      ...result,
      diamonds: result.wallet.diamonds,
      newDiamonds: result.wallet.diamonds,
      balance: result.wallet.diamonds,
      coins: result.wallet.coins,
      newCoins: result.wallet.coins,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal sinkronisasi top-up';
    const status = message.includes('tidak ditemukan') ? 404 : 500;
    return c.json({ ok: false, error: message }, status);
  }
});
