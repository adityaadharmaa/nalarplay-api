import { getSupabaseAdmin } from '../lib/supabase.js';
import { normalizeMidtransStatus } from '../lib/midtrans.js';
import type { MidtransNotificationPayload } from '../types/midtrans.js';

const CROWDFUNDING_BUCKET = 'game-assets';
const CROWDFUNDING_JSON_PATH = 'config/server-crowdfunding.json';

export async function processMidtransNotification(payload: MidtransNotificationPayload) {
  const supabase = getSupabaseAdmin();
  const orderId = payload.order_id.trim();
  const state = normalizeMidtransStatus(payload.transaction_status, payload.fraud_status);
  const grossAmountIdr = Math.round(Number(payload.gross_amount || 0));

  // 1. Routing Donasi Server (Prefix: NP-DON-*)
  if (orderId.startsWith('NP-DON-')) {
    if (state === 'paid') {
      const { data, error } = await supabase.rpc('credit_server_donation_by_order_id', {
        p_order_id: orderId,
        p_transaction_id: payload.transaction_id ?? null,
        p_payment_type: payload.payment_type ?? 'qris',
        p_raw_payload: payload,
      });

      if (!error) {
        return {
          domain: 'server_donation',
          orderId,
          state,
          method: 'rpc',
          result: data,
        };
      }

      // Fallback jika fungsi RPC credit_server_donation_by_order_id belum dibuat di Supabase
      console.warn('[Midtrans Webhook] RPC credit_server_donation_by_order_id fallback:', error.message);
      await fallbackCreditServerDonation(orderId, grossAmountIdr, payload);

      return {
        domain: 'server_donation',
        orderId,
        state,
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

    return { domain: 'server_donation', orderId, state, method: 'status_update' };
  }

  // 2. Routing Top-Up Berlian (Prefix: NP-MID-* atau default topup)
  if (state === 'paid') {
    const { data, error } = await supabase.rpc('credit_topup_by_order_id', {
      p_order_id: orderId,
      p_transaction_id: payload.transaction_id ?? null,
      p_payment_type: payload.payment_type ?? 'qris',
      p_raw_payload: payload,
    });

    if (error) {
      throw new Error(`RPC credit_topup_by_order_id gagal (${orderId}): ${error.message}`);
    }

    return {
      domain: 'topup',
      orderId,
      state,
      method: 'rpc',
      result: data,
    };
  }

  await supabase
    .from('topup_transactions')
    .update({
      status: state === 'pending' ? 'pending' : 'failed',
      payment_type: payload.payment_type ?? null,
      provider_tx_id: payload.transaction_id ?? null,
      updated_at: new Date().toISOString(),
    })
    .eq('order_id', orderId)
    .neq('status', 'paid');

  return { domain: 'topup', orderId, state, method: 'status_update' };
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

    // Sinkronisasi akumulasi dana di Storage fallback JSON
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
