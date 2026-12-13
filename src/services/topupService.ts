import type { User } from '@supabase/supabase-js';
import { getSupabaseAdmin } from '../lib/supabase.js';
import {
  createMidtransQrisCheckout,
  fetchMidtransTransactionStatus,
  normalizeMidtransStatus,
} from '../lib/midtrans.js';
import type { CreateTopupInput, TopupOrderResponse, TopupPackage } from '../types/topup.js';

const STORAGE_BUCKET = 'game-assets';
const PACKAGES_JSON_PATH = 'config/topup-packages.json';

const DEFAULT_TOPUP_PACKAGES: TopupPackage[] = [
  {
    id: 'pkg-starter-10',
    name: 'Starter Pouch',
    diamonds: 10,
    bonusDiamonds: 0,
    priceIdr: 2000,
    badge: null,
    popular: false,
    isActive: true,
  },
  {
    id: 'pkg-hemat-30',
    name: 'Kantung Berlian',
    diamonds: 30,
    bonusDiamonds: 3,
    priceIdr: 5000,
    badge: '+10% Bonus',
    popular: false,
    isActive: true,
  },
  {
    id: 'pkg-populer-75',
    name: 'Peti Kristal',
    diamonds: 75,
    bonusDiamonds: 10,
    priceIdr: 12000,
    badge: 'Terlaris',
    popular: true,
    isActive: true,
  },
  {
    id: 'pkg-sultan-200',
    name: 'Brankas Sultan',
    diamonds: 200,
    bonusDiamonds: 35,
    priceIdr: 30000,
    badge: '+17% Bonus',
    popular: false,
    isActive: true,
  },
];

function toCleanInt(val: unknown): number {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? Math.round(val) : 0;
  }
  if (typeof val === 'string') {
    const digits = val.replace(/[^\d]/g, '');
    return digits ? Number.parseInt(digits, 10) : 0;
  }
  return 0;
}

function normalizePackageList(raw: unknown): TopupPackage[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { packages?: unknown }).packages)
      ? (raw as { packages: unknown[] }).packages
      : [];

  return list
    .map((item, idx): TopupPackage | null => {
      if (!item || typeof item !== 'object') return null;
      const obj = item as Record<string, unknown>;
      const diamonds = toCleanInt(obj.diamonds ?? obj.coinsAmount ?? obj.coins_amount ?? obj.coins ?? 0);
      const priceIdr = toCleanInt(
        obj.priceIdr ?? obj.price_idr ?? obj.amountIdr ?? obj.amount_idr ?? obj.amount ?? obj.price ?? 0
      );
      if (!Number.isFinite(diamonds) || diamonds <= 0 || !Number.isFinite(priceIdr) || priceIdr < 1000) {
        return null;
      }

      return {
        id: String(obj.id || `pkg-${idx + 1}`),
        name: String(obj.name || obj.label || obj.package_name || `${diamonds} Berlian`),
        diamonds,
        bonusDiamonds: toCleanInt(
          obj.bonusDiamonds ?? obj.bonus_diamonds ?? obj.bonusCoins ?? obj.bonus_coins ?? obj.bonus ?? 0
        ),
        priceIdr,
        badge: obj.badge ? String(obj.badge) : null,
        popular: Boolean(obj.popular ?? obj.isPopular),
        isActive: obj.isActive === undefined ? obj.is_active !== false : Boolean(obj.isActive),
      };
    })
    .filter((pkg): pkg is TopupPackage => pkg !== null && pkg.isActive !== false)
    .sort((a, b) => a.priceIdr - b.priceIdr);
}

export async function getActiveTopupPackages(): Promise<{
  packages: TopupPackage[];
  source: 'storage' | 'default';
}> {
  const supabase = getSupabaseAdmin();
  const { data: blob, error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .download(PACKAGES_JSON_PATH);

  if (!error && blob) {
    try {
      const text = await blob.text();
      const parsed = JSON.parse(text);
      const normalized = normalizePackageList(parsed);
      if (normalized.length > 0) {
        return { packages: normalized, source: 'storage' };
      }
    } catch (parseErr) {
      console.warn('[Topup] Gagal parse config/topup-packages.json:', parseErr);
    }
  }

  return { packages: DEFAULT_TOPUP_PACKAGES, source: 'default' };
}

export async function creditTopupIdempotent(params: {
  orderId: string;
  gatewayRefId?: string | null;
  paymentChannel?: string | null;
  rawPayload?: unknown;
}) {
  const supabase = getSupabaseAdmin();
  const { orderId, gatewayRefId = null, paymentChannel = 'qris', rawPayload = null } = params;

  // Coba panggil RPC credit_topup_by_order_id dengan variasi parameter yang mungkin terdaftar
  const rpcAttempts: Array<Record<string, unknown>> = [
    {
      p_order_id: orderId,
      p_gateway_ref_id: gatewayRefId,
      p_payment_channel: paymentChannel,
      p_raw_webhook: rawPayload,
    },
    {
      p_order_id: orderId,
      p_transaction_id: gatewayRefId,
      p_payment_type: paymentChannel,
      p_raw_payload: rawPayload,
    },
    {
      p_order_id: orderId,
    },
  ];

  for (const args of rpcAttempts) {
    const { data, error } = await supabase.rpc('credit_topup_by_order_id', args);
    if (!error) {
      return { method: 'rpc' as const, data };
    }
  }

  // Fallback atomik & idempoten langsung ke topup_transactions + profiles.diamonds
  const nowIso = new Date().toISOString();
  const { data: updatedRows, error: updateErr } = await supabase
    .from('topup_transactions')
    .update({
      status: 'paid',
      payment_channel: paymentChannel,
      gateway_ref_id: gatewayRefId,
      raw_webhook: rawPayload,
      credited_by: 'api.nalarplay.tech',
      credited_at: nowIso,
      updated_at: nowIso,
    })
    .eq('order_id', orderId)
    .neq('status', 'paid')
    .select('user_id, coins_amount, bonus_coins');

  if (updateErr) {
    throw new Error(`Gagal memperbarui status top-up: ${updateErr.message}`);
  }

  if (updatedRows && updatedRows.length > 0) {
    const row = updatedRows[0];
    const totalToCredit = Number(row.coins_amount ?? 0) + Number(row.bonus_coins ?? 0);

    if (row.user_id && totalToCredit > 0) {
      const { data: profile } = await supabase
        .from('profiles')
        .select('diamonds')
        .eq('id', row.user_id).maybeSingle();

      if (profile) {
        await supabase
          .from('profiles')
          .update({ diamonds: Number(profile.diamonds ?? 0) + totalToCredit })
          .eq('id', row.user_id);
      }
    }
  }

  return { method: 'atomic_fallback' as const, data: updatedRows };
}

export async function createTopupOrder(
  user: User,
  input: CreateTopupInput
): Promise<TopupOrderResponse> {
  const packageId = (input.packageId || input.package_id || input.id || '').trim();
  if (!packageId) {
    throw new Error('packageId wajib diisi');
  }

  const { packages } = await getActiveTopupPackages();
  const selected = packages.find((p) => p.id === packageId);
  if (!selected) {
    throw new Error('Paket Top-Up tidak ditemukan atau sudah tidak aktif');
  }

  const supabase = getSupabaseAdmin();
  const orderId = `NP-MID-${Date.now()}-${Math.floor(100 + Math.random() * 899)}`;
  const totalDiamonds = selected.diamonds + selected.bonusDiamonds;
  const resolvedEmail = input.customerEmail || user.email || '';
  const resolvedName =
    input.customerName ||
    (typeof user.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : undefined);

  const grossAmountIdr = toCleanInt(selected.priceIdr);
  if (grossAmountIdr < 1000) {
    throw new Error(`Nominal paket "${selected.name}" tidak valid`);
  }

  const checkout = await createMidtransQrisCheckout({
    orderId,
    grossAmountIdr,
    itemId: selected.id,
    itemName: `${selected.name} (${totalDiamonds} Berlian)`,
    customerName: resolvedName,
    customerEmail: resolvedEmail || undefined,
  });

  const paymentChannel = checkout.checkoutMode === 'qris' ? 'qris' : 'snap_hybrid';
  const gatewayRefId = checkout.transactionId || checkout.snapToken || orderId;
  const paymentUrl = checkout.qrUrl || checkout.redirectUrl || '';

  const { error: insertError } = await supabase.from('topup_transactions').insert({
    order_id: orderId,
    user_id: user.id,
    user_email: resolvedEmail,
    provider: 'midtrans',
    payment_channel: paymentChannel,
    package_name: selected.name,
    amount_idr: Math.round(selected.priceIdr),
    coins_amount: Math.round(selected.diamonds),
    bonus_coins: Math.round(selected.bonusDiamonds),
    status: 'pending',
    gateway_ref_id: gatewayRefId,
    payment_url: paymentUrl,
  });

  if (insertError) {
    throw new Error(`Gagal mencatat order top-up: ${insertError.message}`);
  }

  return {
    orderId,
    packageId: selected.id,
    packageName: selected.name,
    diamonds: selected.diamonds,
    bonusDiamonds: selected.bonusDiamonds,
    totalDiamonds,
    amountIdr: selected.priceIdr,
    status: 'pending',
    checkoutMode: checkout.checkoutMode,
    qrString: checkout.qrString,
    qrUrl: checkout.qrUrl,
    snapToken: checkout.snapToken,
    redirectUrl: checkout.redirectUrl,
    expiresAt: checkout.expiresAt,
  };
}

export async function syncTopupOrder(user: User, rawOrderId: string) {
  const orderId = rawOrderId.trim();
  if (!orderId) {
    throw new Error('orderId wajib diisi');
  }

  const supabase = getSupabaseAdmin();
  const { data: tx, error: fetchError } = await supabase
    .from('topup_transactions')
    .select('*')
    .eq('order_id', orderId)
    .eq('user_id', user.id)
    .maybeSingle();

  if (fetchError || !tx) {
    throw new Error('Transaksi top-up tidak ditemukan');
  }

  const totalOrderDiamonds = Number(tx.coins_amount ?? 0) + Number(tx.bonus_coins ?? 0);

  const getWalletSnapshot = async () => {
    let profile: Record<string, unknown> | null = null;

    if (true) {
      const { data } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', user.id)
        .maybeSingle();
      if (data) profile = data as Record<string, unknown>;
    }

    if (!profile && false) {
      const { data } = await supabase
        .from('profiles')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();
      if (data) profile = data as Record<string, unknown>;
    }

    if (!profile && true && user.email) {
      const { data } = await supabase
        .from('profiles')
        .select('*')
        .eq('email', user.email)
        .maybeSingle();
      if (data) profile = data as Record<string, unknown>;
    }

    return {
      diamonds: Number(profile?.diamonds ?? profile?.diamond_balance ?? 0),
      coins: Number(profile?.coins ?? profile?.coin_balance ?? 0),
    };
  };

  if (tx.status === 'paid') {
    const wallet = await getWalletSnapshot();
    return {
      orderId,
      status: 'paid' as const,
      alreadyCredited: true,
      creditedDiamonds: totalOrderDiamonds,
      wallet,
    };
  }

  const midtransStatus = await fetchMidtransTransactionStatus(orderId);
  if (midtransStatus.status_code === '404') {
    const wallet = await getWalletSnapshot();
    return {
      orderId,
      status: 'pending' as const,
      alreadyCredited: false,
      creditedDiamonds: 0,
      wallet,
    };
  }

  const normalized = normalizeMidtransStatus(
    midtransStatus.transaction_status,
    midtransStatus.fraud_status
  );

  if (normalized === 'paid') {
    await creditTopupIdempotent({
      orderId,
      gatewayRefId: midtransStatus.transaction_id ?? tx.gateway_ref_id ?? null,
      paymentChannel: midtransStatus.payment_type ?? tx.payment_channel ?? 'qris',
      rawPayload: midtransStatus,
    });

    const wallet = await getWalletSnapshot();
    return {
      orderId,
      status: 'paid' as const,
      alreadyCredited: false,
      creditedDiamonds: totalOrderDiamonds,
      wallet,
    };
  }

  if (normalized === 'failed' && tx.status !== 'failed') {
    await supabase
      .from('topup_transactions')
      .update({
        status: 'failed',
        gateway_ref_id: midtransStatus.transaction_id ?? tx.gateway_ref_id ?? null,
        raw_webhook: midtransStatus,
        updated_at: new Date().toISOString(),
      })
      .eq('order_id', orderId)
      .neq('status', 'paid');
  }

  const wallet = await getWalletSnapshot();
  return {
    orderId,
    status: normalized,
    alreadyCredited: false,
    creditedDiamonds: 0,
    wallet,
  };
}
