import { processMidtransDonationWebhook } from '../services/donationService.js';
import { getSupabaseAdmin } from '../lib/supabase.js';
import { normalizeMidtransStatus } from '../lib/midtrans.js';
import { creditTopupIdempotent } from './topupService.js';
import type { MidtransNotificationPayload } from '../types/midtrans.js';

const CROWDFUNDING_BUCKET = 'game-assets';
const CROWDFUNDING_JSON_PATH = 'config/server-crowdfunding.json';

export async function processMidtransNotification(payload: MidtransNotificationPayload) {
  const supabase = getSupabaseAdmin();
  const orderId = payload.order_id.trim();
  const state = normalizeMidtransStatus(payload.transaction_status, payload.fraud_status);
  const grossAmountIdr = Math.round(Number(payload.gross_amount || 0));
  const resolvedChannel = payload.payment_type || 'snap';

  // 1. Routing Donasi Server (Prefix: NP-DON-*)
  if (orderId.startsWith('NP-DON-')) {
    if (state === 'paid') {
      let data: unknown = null;
      let error: { message: string } | null = null;
      try {
        data = await processMidtransDonationWebhook(payload);
      } catch (err) {
        error = {
          message: err instanceof Error ? err.message : 'Gagal memproses webhook donasi',
        };
      }

      if (!error) {
        return {
          domain: 'server_donation',
          orderId,
          state,
          paymentChannel: resolvedChannel,
          method: 'rpc',
          result: data,
        };
      }

      console.warn('[Midtrans Webhook] RPC credit_server_donation_by_order_id fallback:', error.message);
      await fallbackCreditServerDonation(orderId, grossAmountIdr, payload);

      return {
        domain: 'server_donation',
        orderId,
        state,
        paymentChannel: resolvedChannel,
        method: 'fallback',
      };
    }

    await supabase
      .from('server_donations')
      .update({
        status: state === 'pending' ? 'pending' : 'failed',
        midtrans_transaction_id: payload.transaction_id ?? null,
        updated_at: new Date().toISOString(),
      })
      .eq('order_id', orderId)
      .neq('status', 'paid');

    return { domain: 'server_donation', orderId, state, paymentChannel: resolvedChannel, method: 'status_update' };
  }

  // 2. Routing Top-Up Berlian (Prefix: NP-MID-* atau default topup — mendukung VA, E-Wallet, QRIS, Kartu Kredit)
  if (state === 'paid') {
    const res = await creditTopupIdempotent({
      orderId,
      gatewayRefId: payload.transaction_id ?? null,
      paymentChannel: resolvedChannel,
      rawPayload: payload,
    });

    return {
      domain: 'topup',
      orderId,
      state,
      paymentChannel: resolvedChannel,
      method: res.method,
      result: res.data,
    };
  }

  await supabase
    .from('topup_transactions')
    .update({
      status: state === 'pending' ? 'pending' : 'failed',
      payment_channel: resolvedChannel,
      gateway_ref_id: payload.transaction_id ?? null,
      raw_webhook: payload,
      updated_at: new Date().toISOString(),
    })
    .eq('order_id', orderId)
    .not('status', 'in', '("paid","credited")');

  return { domain: 'topup', orderId, state, paymentChannel: resolvedChannel, method: 'status_update' };
}

async function fallbackCreditServerDonation(
  orderId: string,
  grossAmountIdr: number,
  payload: MidtransNotificationPayload
) {
  const supabase = getSupabaseAdmin();

  const { data: donation } = await supabase
    .from('server_donations')
    .select('id, user_id, amount_idr, bonus_diamonds, status')
    .eq('order_id', orderId)
    .maybeSingle();

  if (donation && donation.status !== 'paid') {
    const amount = Number(donation.amount_idr || grossAmountIdr);
    const bonusDiamonds = Number(donation.bonus_diamonds ?? Math.floor(amount / 1000));

    await supabase
      .from('server_donations')
      .update({
        status: 'paid',
        midtrans_transaction_id: payload.transaction_id ?? null,
        paid_at: new Date().toISOString(),
      })
      .eq('id', donation.id);

    if (donation.user_id && bonusDiamonds > 0) {
      const { data: profile } = await supabase
        .from('profiles')
        .select('diamonds')
        .eq('id', donation.user_id)
        .maybeSingle();

      if (profile) {
        await supabase
          .from('profiles')
          .update({ diamonds: Number(profile.diamonds || 0) + bonusDiamonds })
          .eq('id', donation.user_id);
      }
    }

    const { data: fileBlob } = await supabase.storage
      .from(CROWDFUNDING_BUCKET)
      .download(CROWDFUNDING_JSON_PATH);

    if (fileBlob) {
      const text = await fileBlob.text();
      const parsed = JSON.parse(text);
      parsed.currentAmount = Number(parsed.currentAmount || 0) + amount;
      parsed.supporterCount = Number(parsed.supporterCount || 0) + 1;

      await supabase.storage
        .from(CROWDFUNDING_BUCKET)
        .upload(CROWDFUNDING_JSON_PATH, JSON.stringify(parsed, null, 2), {
          contentType: 'application/json',
          upsert: true,
        });
    }
  }
}
