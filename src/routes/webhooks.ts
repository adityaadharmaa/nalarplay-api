import { Hono } from 'hono';
import { verifyMidtransSignature } from '../lib/midtrans.js';
import { processMidtransNotification } from '../services/midtransWebhookService.js';
import type { MidtransNotificationPayload } from '../types/midtrans.js';

export const webhookRoutes = new Hono();

webhookRoutes.post('/midtrans', async (c) => {
  let payload: MidtransNotificationPayload;

  try {
    payload = await c.req.json<MidtransNotificationPayload>();
  } catch {
    return c.json({ ok: false, error: 'Payload JSON tidak valid' }, 400);
  }

  // Izinkan test notification bawaan dashboard Midtrans (order_id mengandung payment_notif_test_)
  if (payload.order_id?.startsWith('payment_notif_test_')) {
    return c.json({ ok: true, message: 'Midtrans test notification acknowledged' });
  }

  if (!verifyMidtransSignature(payload)) {
    console.warn('[Midtrans Webhook] Signature tidak valid untuk order:', payload.order_id);
    return c.json({ ok: false, error: 'Invalid Midtrans signature' }, 401);
  }

  try {
    const result = await processMidtransNotification(payload);
    return c.json({ ok: true, ...result });
  } catch (err) {
    console.error('[Midtrans Webhook] Gagal memproses notifikasi:', err);
    // Kembalikan 500 agar Midtrans melakukan retry otomatis jika terjadi error jaringan/DB sementara
    return c.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Gagal memproses webhook',
      },
      500
    );
  }
});
