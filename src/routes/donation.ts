import { Hono } from 'hono';
import { optionalAuth } from '../middleware/auth.js';
import {
  DonationHttpError,
  getDonationConfigAndRecent,
  createDonationOrder,
  syncDonationOrder,
} from '../services/donationService.js';

interface OptionalAuthUser {
  id?: string;
  email?: string | null;
}

function readOptionalUser(c: unknown): OptionalAuthUser | undefined {
  const ctx = c as { get?: (key: string) => OptionalAuthUser | undefined };
  return typeof ctx.get === 'function' ? ctx.get('user') : undefined;
}

export const donationRoutes = new Hono();

donationRoutes.get('/config', async (c) => {
  try {
    const result = await getDonationConfigAndRecent();
    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err instanceof DonationHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as 400 | 404 | 500 | 502);
    }
    const message = err instanceof Error ? err.message : 'Gagal memuat konfigurasi donasi.';
    return c.json({ ok: false, error: message }, 500);
  }
});

donationRoutes.post('/create', optionalAuth, async (c) => {
  try {
    const user = readOptionalUser(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;

    const rawAmount =
      body.amountIdr ??
      body.amount_idr ??
      body.amount ??
      body.gross_amount ??
      body.grossAmount;

    const result = await createDonationOrder({
      userId: user?.id ?? null,
      amountIdr: rawAmount,
      donorName: body.donorName ?? body.donor_name ?? body.name,
      donorEmail: body.donorEmail ?? body.donor_email ?? body.email ?? user?.email ?? null,
      message: body.message ?? body.note,
    });

    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err instanceof DonationHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as 400 | 404 | 500 | 502);
    }
    const message = err instanceof Error ? err.message : 'Gagal membuat order donasi.';
    return c.json({ ok: false, error: message }, 500);
  }
});

donationRoutes.post('/sync', optionalAuth, async (c) => {
  try {
    const user = readOptionalUser(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const orderId = String(body.orderId ?? body.order_id ?? '').trim();

    if (!orderId) {
      return c.json({ ok: false, error: 'Field orderId wajib diisi.' }, 400);
    }

    const result = await syncDonationOrder({
      orderId,
      userId: user?.id ?? null,
    });

    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err instanceof DonationHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as 400 | 404 | 500 | 502);
    }
    const message = err instanceof Error ? err.message : 'Gagal menyinkronkan status donasi.';
    return c.json({ ok: false, error: message }, 500);
  }
});
