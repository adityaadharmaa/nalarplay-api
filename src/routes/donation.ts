import { Hono } from 'hono';
import { optionalAuth } from '../middleware/auth.js';
import {
  createDonationOrder,
  getDonationConfigAndRecent,
  syncDonationOrder,
} from '../services/donationService.js';
import type { AppEnv } from '../types/hono.js';

export const donationRoutes = new Hono<AppEnv>();

donationRoutes.get('/config', async (c) => {
  try {
    const result = await getDonationConfigAndRecent();
    return c.json({
      ok: true,
      source: result.source,
      config: result.config,
      recentDonations: result.recentDonations,
    });
  } catch (err) {
    return c.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Gagal memuat konfigurasi donasi server',
      },
      500
    );
  }
});

donationRoutes.post('/create', optionalAuth, async (c) => {
  try {
    const user = (c.get('user') as { id: string; email?: string | null } | null | undefined) ?? null;
    const body = (await c.req.json().catch(() => ({}))) as {
      amountIdr?: number;
      amount?: number;
      donorName?: string;
      donorEmail?: string;
      message?: string;
    };

    const rawAmount = Number(body.amountIdr ?? body.amount ?? 0);
    const result = await createDonationOrder({
      userId: user?.id ?? null,
      amountIdr: rawAmount,
      donorName: body.donorName,
      donorEmail: body.donorEmail || user?.email || undefined,
      message: body.message,
    });

    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal membuat transaksi donasi';
    const isClientError =
      message.includes('minimal') || message.includes('maksimal') || message.includes('valid');
    return c.json({ ok: false, error: message }, isClientError ? 400 : 500);
  }
});

donationRoutes.post('/sync', optionalAuth, async (c) => {
  try {
    const user = (c.get('user') as { id: string } | null | undefined) ?? null;
    const body = (await c.req.json().catch(() => ({}))) as { orderId?: string };
    const orderId = String(body.orderId ?? c.req.query('orderId') ?? '').trim();

    if (!orderId) {
      return c.json({ ok: false, error: 'Parameter orderId wajib diisi' }, 400);
    }

    const result = await syncDonationOrder(orderId, user?.id ?? null);
    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gagal menyinkronkan status donasi';
    const isClientError = message.includes('tidak valid') || message.includes('wajib');
    return c.json({ ok: false, error: message }, isClientError ? 400 : 500);
  }
});
