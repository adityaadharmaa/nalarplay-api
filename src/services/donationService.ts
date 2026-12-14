import { getSupabaseAdmin } from '../lib/supabase.js';
import { getUserBalances } from './walletService.js';
import type {
  CreateDonationInput,
  DonationConfigData,
  DonationMilestone,
  RecentDonationItem,
} from '../types/donation.js';

const STORAGE_BUCKET = 'game-assets';
const CONFIG_STORAGE_PATH = 'config/server-crowdfunding.json';
const MIN_DONATION_IDR = 2000;
const MAX_DONATION_IDR = 50_000_000;
const DEFAULT_PRESETS = [5000, 10000, 25000, 50000];

const DEFAULT_MILESTONES: Array<{ amount: number; label: string }> = [
  { amount: 250000, label: 'Server Hosting & Domain' },
  { amount: 600000, label: 'Upgrade Database & CDN' },
  { amount: 1000000, label: 'Server Multiplayer Realtime' },
];

function getMidtransRuntimeConfig() {
  const serverKey = (process.env.MIDTRANS_SERVER_KEY || '').trim();
  if (!serverKey) {
    throw new Error('Konfigurasi server error: MIDTRANS_SERVER_KEY belum diset');
  }
  const isProduction = process.env.MIDTRANS_IS_PRODUCTION === 'true';
  return {
    serverKey,
    isProduction,
    snapUrl: isProduction
      ? 'https://app.midtrans.com/snap/v1/transactions'
      : 'https://app.sandbox.midtrans.com/snap/v1/transactions',
    apiBaseUrl: isProduction
      ? 'https://api.midtrans.com/v2'
      : 'https://api.sandbox.midtrans.com/v2',
    authHeader: `Basic ${Buffer.from(`${serverKey}:`).toString('base64')}`,
  };
}

function normalizeMidtransStatus(
  transactionStatus?: string,
  fraudStatus?: string
): 'paid' | 'pending' | 'expired' | 'failed' {
  const status = (transactionStatus || '').toLowerCase();
  const fraud = (fraudStatus || '').toLowerCase();

  if (status === 'settlement') return 'paid';
  if (status === 'capture') {
    return fraud === 'challenge' ? 'pending' : 'paid';
  }
  if (status === 'pending') return 'pending';
  if (status === 'expire') return 'expired';
  if (status === 'cancel' || status === 'deny' || status === 'failure') return 'failed';
  return 'pending';
}

function buildConfigPayload(raw: Record<string, unknown>): DonationConfigData {
  const currentAmount = Math.max(
    0,
    Math.round(Number(raw.current_amount ?? raw.currentAmount ?? 0) || 0)
  );
  const targetAmount = Math.max(
    10000,
    Math.round(Number(raw.target_amount ?? raw.targetAmount ?? 1000000) || 1000000)
  );
  const supporterCount = Math.max(
    0,
    Math.round(Number(raw.supporter_count ?? raw.supporterCount ?? 0) || 0)
  );

  const rawMilestones = Array.isArray(raw.milestones) ? raw.milestones : DEFAULT_MILESTONES;
  const milestones: DonationMilestone[] = rawMilestones.map((item) => {
    const entry = (item ?? {}) as Record<string, unknown>;
    const amount = Math.max(0, Math.round(Number(entry.amount ?? 0) || 0));
    const label = String(entry.label ?? 'Target Infrastruktur').trim();
    return {
      amount,
      label,
      reached: currentAmount >= amount,
    };
  });

  const rawPresets = Array.isArray(raw.presets) ? raw.presets : DEFAULT_PRESETS;
  const presets = rawPresets
    .map((n) => Math.round(Number(n) || 0))
    .filter((n) => n >= MIN_DONATION_IDR);

  return {
    title: String(
      raw.title ?? 'Dukung Biaya Server & Infrastruktur NalarPlay'
    ).trim(),
    description: String(
      raw.description ??
        'Bantu operasional server cloud, database, dan bandwidth agar NalarPlay tetap gratis diakses.'
    ).trim(),
    currentAmount,
    targetAmount,
    supporterCount,
    percentage: Math.min(100, Math.round((currentAmount / targetAmount) * 100)),
    minAmount: MIN_DONATION_IDR,
    bonusRatePer1000: 1,
    presets: presets.length > 0 ? presets : DEFAULT_PRESETS,
    milestones,
  };
}

async function readStorageConfig(): Promise<Record<string, unknown> | null> {
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.storage
      .from(STORAGE_BUCKET)
      .download(CONFIG_STORAGE_PATH);
    if (error || !data) return null;
    const text = await data.text();
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function writeStorageConfig(updated: Record<string, unknown>): Promise<void> {
  try {
    const supabase = getSupabaseAdmin();
    await supabase.storage
      .from(STORAGE_BUCKET)
      .upload(CONFIG_STORAGE_PATH, JSON.stringify(updated, null, 2), {
        contentType: 'application/json',
        upsert: true,
      });
  } catch {
    // Abaikan jika gagal menulis fallback storage
  }
}

export async function getDonationConfigAndRecent(): Promise<{
  source: 'database' | 'storage' | 'default';
  config: DonationConfigData;
  recentDonations: RecentDonationItem[];
}> {
  const supabase = getSupabaseAdmin();
  let source: 'database' | 'storage' | 'default' = 'default';
  let rawConfig: Record<string, unknown> = {};

  const { data: dbRow, error: dbError } = await supabase
    .from('server_crowdfunding')
    .select('*')
    .order('id', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (!dbError && dbRow) {
    source = 'database';
    rawConfig = dbRow as Record<string, unknown>;
  } else {
    const storageConfig = await readStorageConfig();
    if (storageConfig) {
      source = 'storage';
      rawConfig = storageConfig;
    }
  }

  let recentDonations: RecentDonationItem[] = [];
  const { data: recentRows, error: recentError } = await supabase
    .from('server_donations')
    .select('order_id, donor_name, amount_idr, message, paid_at, created_at')
    .in('status', ['paid', 'credited'])
    .order('created_at', { ascending: false })
    .limit(10);

  if (!recentError && Array.isArray(recentRows)) {
    recentDonations = recentRows.map((row) => ({
      orderId: String(row.order_id ?? ''),
      donorName: String(row.donor_name || 'Pendukung NalarPlay').trim(),
      amountIdr: Math.round(Number(row.amount_idr ?? 0) || 0),
      message: row.message ? String(row.message) : null,
      paidAt: row.paid_at ? String(row.paid_at) : row.created_at ? String(row.created_at) : null,
    }));
  }

  return {
    source,
    config: buildConfigPayload(rawConfig),
    recentDonations,
  };
}

export async function createDonationOrder(input: CreateDonationInput) {
  const amountIdr = Math.round(Number(input.amountIdr));
  if (!Number.isFinite(amountIdr) || amountIdr < MIN_DONATION_IDR) {
    throw new Error(`Nominal donasi minimal Rp${MIN_DONATION_IDR.toLocaleString('id-ID')}`);
  }
  if (amountIdr > MAX_DONATION_IDR) {
    throw new Error(`Nominal donasi maksimal Rp${MAX_DONATION_IDR.toLocaleString('id-ID')}`);
  }

  const bonusDiamonds = Math.floor(amountIdr / 1000);
  const donorName = (input.donorName || 'Pendukung NalarPlay').trim().slice(0, 60);
  const donorEmail = (input.donorEmail || '').trim().slice(0, 120) || null;
  const message = (input.message || '').trim().slice(0, 240) || null;

  const orderId = `NP-DON-${Date.now()}-${Math.floor(100 + Math.random() * 899)}`;
  const midtrans = getMidtransRuntimeConfig();

  const snapPayload = {
    transaction_details: {
      order_id: orderId,
      gross_amount: amountIdr,
    },
    item_details: [
      {
        id: 'SERVER-DONATION',
        price: amountIdr,
        quantity: 1,
        name: `Donasi Server NalarPlay (${amountIdr.toLocaleString('id-ID')})`.slice(0, 50),
      },
    ],
    customer_details: {
      first_name: donorName.slice(0, 50),
      ...(donorEmail ? { email: donorEmail } : {}),
    },
    callbacks: {
      finish: `https://nalarplay.tech/?donation=finish&order_id=${encodeURIComponent(orderId)}`,
    },
  };

  const snapRes = await fetch(midtrans.snapUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: midtrans.authHeader,
    },
    body: JSON.stringify(snapPayload),
  });

  const snapJson = (await snapRes.json().catch(() => ({}))) as {
    token?: string;
    redirect_url?: string;
    error_messages?: string[];
  };

  if (!snapRes.ok || !snapJson.token || !snapJson.redirect_url) {
    const detail = Array.isArray(snapJson.error_messages)
      ? snapJson.error_messages.join(', ')
      : 'Gagal membuat sesi pembayaran Midtrans Snap';
    throw new Error(detail);
  }

  const supabase = getSupabaseAdmin();
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

  const { error: insertError } = await supabase.from('server_donations').insert({
    order_id: orderId,
    user_id: input.userId,
    donor_name: donorName,
    donor_email: donorEmail,
    message,
    amount_idr: amountIdr,
    bonus_diamonds: bonusDiamonds,
    status: 'pending',
    gateway_ref_id: snapJson.token,
    payment_url: snapJson.redirect_url,
  });

  if (insertError) {
    // Fallback jika tabel server_donations belum dimigrasi: simpan metadata order ke storage
    await supabase.storage
      .from(STORAGE_BUCKET)
      .upload(
        `donations/pending/${orderId}.json`,
        JSON.stringify(
          {
            order_id: orderId,
            user_id: input.userId,
            donor_name: donorName,
            donor_email: donorEmail,
            message,
            amount_idr: amountIdr,
            bonus_diamonds: bonusDiamonds,
            status: 'pending',
            created_at: new Date().toISOString(),
          },
          null,
          2
        ),
        { contentType: 'application/json', upsert: true }
      );
  }

  const order = {
    orderId,
    amountIdr,
    bonusDiamonds,
    donorName,
    message,
    status: 'pending' as const,
    checkoutMode: 'snap' as const,
    qrString: null,
    qrUrl: null,
    snapToken: snapJson.token,
    redirectUrl: snapJson.redirect_url,
    expiresAt,
  };

  return {
    order,
    orderId,
    amountIdr,
    bonusDiamonds,
    checkoutMode: 'snap' as const,
    snapToken: snapJson.token,
    redirectUrl: snapJson.redirect_url,
    paymentUrl: snapJson.redirect_url,
    qrUrl: null,
    qrString: null,
  };
}

async function applyDonationCreditIdempotent(params: {
  orderId: string;
  userId: string | null;
  amountIdr: number;
  bonusDiamonds: number;
  gatewayRefId: string | null;
  paymentChannel: string | null;
  rawPayload: Record<string, unknown>;
}): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  const creditedMarkerPath = `donations/credited/${params.orderId}.json`;

  // Cek marker idempoten di storage terlebih dahulu
  const { data: existingMarker } = await supabase.storage
    .from(STORAGE_BUCKET)
    .download(creditedMarkerPath);
  if (existingMarker) {
    return true;
  }

  // Coba jalankan RPC server-side terlebih dahulu
  const { error: rpcError } = await supabase.rpc('credit_server_donation_by_order_id', {
    p_order_id: params.orderId,
    p_gateway_ref_id: params.gatewayRefId,
    p_payment_channel: params.paymentChannel,
    p_raw_payload: params.rawPayload,
  });

  if (!rpcError) {
    await supabase.storage
      .from(STORAGE_BUCKET)
      .upload(
        creditedMarkerPath,
        JSON.stringify({ orderId: params.orderId, via: 'rpc', creditedAt: new Date().toISOString() }),
        { contentType: 'application/json', upsert: true }
      );
    return false;
  }

  // Atomic fallback jika RPC belum terpasang di database
  const nowIso = new Date().toISOString();
  await supabase
    .from('server_donations')
    .update({
      status: 'paid',
      paid_at: nowIso,
      gateway_ref_id: params.gatewayRefId,
      payment_channel: params.paymentChannel,
    })
    .eq('order_id', params.orderId);

  // Perbarui progres crowdfunding di DB & Storage
  const { data: cfRow } = await supabase
    .from('server_crowdfunding')
    .select('*')
    .order('id', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (cfRow) {
    const nextAmount = Number(cfRow.current_amount ?? 0) + params.amountIdr;
    const nextSupporters = Number(cfRow.supporter_count ?? 0) + 1;
    await supabase
      .from('server_crowdfunding')
      .update({
        current_amount: nextAmount,
        supporter_count: nextSupporters,
        updated_at: nowIso,
      })
      .eq('id', cfRow.id);
  }

  const storageCfg = (await readStorageConfig()) ?? {};
  const nextStorageAmount =
    Number(storageCfg.currentAmount ?? storageCfg.current_amount ?? 0) + params.amountIdr;
  const nextStorageSupporters =
    Number(storageCfg.supporterCount ?? storageCfg.supporter_count ?? 0) + 1;
  await writeStorageConfig({
    ...storageCfg,
    currentAmount: nextStorageAmount,
    supporterCount: nextStorageSupporters,
    updatedAt: nowIso,
  });

  // Kredit bonus Berlian jika donatur login
  if (params.userId && params.bonusDiamonds > 0) {
    const { data: prof } = await supabase
      .from('profiles')
      .select('diamonds')
      .eq('id', params.userId)
      .maybeSingle();
    if (prof) {
      await supabase
        .from('profiles')
        .update({ diamonds: Number(prof.diamonds ?? 0) + params.bonusDiamonds })
        .eq('id', params.userId);
    }
  }

  await supabase.storage
    .from(STORAGE_BUCKET)
    .upload(
      creditedMarkerPath,
      JSON.stringify({ orderId: params.orderId, via: 'fallback', creditedAt: nowIso }),
      { contentType: 'application/json', upsert: true }
    );

  return false;
}

export async function syncDonationOrder(orderId: string, authenticatedUserId: string | null) {
  const cleanOrderId = orderId.trim();
  if (!cleanOrderId || !cleanOrderId.startsWith('NP-DON-')) {
    throw new Error('Format orderId donasi tidak valid');
  }

  const supabase = getSupabaseAdmin();

  let txRecord: {
    user_id: string | null;
    amount_idr: number;
    bonus_diamonds: number;
    status: string;
  } | null = null;

  const { data: dbTx } = await supabase
    .from('server_donations')
    .select('user_id, amount_idr, bonus_diamonds, status')
    .eq('order_id', cleanOrderId)
    .maybeSingle();

  if (dbTx) {
    txRecord = {
      user_id: dbTx.user_id ? String(dbTx.user_id) : null,
      amount_idr: Math.round(Number(dbTx.amount_idr ?? 0) || 0),
      bonus_diamonds: Math.round(Number(dbTx.bonus_diamonds ?? 0) || 0),
      status: String(dbTx.status ?? 'pending'),
    };
  } else {
    const { data: pendingBlob } = await supabase.storage
      .from(STORAGE_BUCKET)
      .download(`donations/pending/${cleanOrderId}.json`);
    if (pendingBlob) {
      const parsed = JSON.parse(await pendingBlob.text()) as Record<string, unknown>;
      txRecord = {
        user_id: parsed.user_id ? String(parsed.user_id) : null,
        amount_idr: Math.round(Number(parsed.amount_idr ?? 0) || 0),
        bonus_diamonds: Math.round(Number(parsed.bonus_diamonds ?? 0) || 0),
        status: String(parsed.status ?? 'pending'),
      };
    }
  }

  const targetUserId = txRecord?.user_id || authenticatedUserId || null;

  if (txRecord && (txRecord.status === 'paid' || txRecord.status === 'credited')) {
    const latest = await getDonationConfigAndRecent();
    const wallet = targetUserId ? await getUserBalances(targetUserId) : null;
    return {
      orderId: cleanOrderId,
      status: 'paid' as const,
      alreadyCredited: true,
      amountIdr: txRecord.amount_idr,
      bonusDiamonds: txRecord.bonus_diamonds,
      config: latest.config,
      ...(wallet ? { wallet: { diamonds: wallet.diamonds, coins: wallet.coins } } : {}),
    };
  }

  // Cek status transaksi langsung ke Midtrans
  const midtrans = getMidtransRuntimeConfig();
  const statusRes = await fetch(`${midtrans.apiBaseUrl}/${encodeURIComponent(cleanOrderId)}/status`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: midtrans.authHeader,
    },
  });

  const statusJson = (await statusRes.json().catch(() => ({}))) as Record<string, unknown>;
  if (!statusRes.ok && statusRes.status !== 404) {
    throw new Error('Gagal memeriksa status donasi ke payment gateway');
  }

  const normalized = normalizeMidtransStatus(
    typeof statusJson.transaction_status === 'string' ? statusJson.transaction_status : undefined,
    typeof statusJson.fraud_status === 'string' ? statusJson.fraud_status : undefined
  );

  const amountIdr =
    txRecord?.amount_idr || Math.round(Number(statusJson.gross_amount ?? 0) || 0);
  const bonusDiamonds =
    txRecord?.bonus_diamonds ?? Math.floor(amountIdr / 1000);

  if (normalized === 'paid') {
    const alreadyCredited = await applyDonationCreditIdempotent({
      orderId: cleanOrderId,
      userId: targetUserId,
      amountIdr,
      bonusDiamonds,
      gatewayRefId:
        typeof statusJson.transaction_id === 'string' ? statusJson.transaction_id : null,
      paymentChannel:
        typeof statusJson.payment_type === 'string' ? statusJson.payment_type : 'snap',
      rawPayload: statusJson,
    });

    const latest = await getDonationConfigAndRecent();
    const wallet = targetUserId ? await getUserBalances(targetUserId) : null;

    return {
      orderId: cleanOrderId,
      status: 'paid' as const,
      alreadyCredited,
      amountIdr,
      bonusDiamonds,
      config: latest.config,
      ...(wallet ? { wallet: { diamonds: wallet.diamonds, coins: wallet.coins } } : {}),
    };
  }

  if (normalized === 'expired' || normalized === 'failed') {
    await supabase
      .from('server_donations')
      .update({ status: normalized })
      .eq('order_id', cleanOrderId);
  }

  const latest = await getDonationConfigAndRecent();
  return {
    orderId: cleanOrderId,
    status: normalized,
    alreadyCredited: false,
    amountIdr,
    bonusDiamonds,
    config: latest.config,
  };
}
