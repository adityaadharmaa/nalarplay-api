import crypto from 'node:crypto';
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
      const diamonds = Number(obj.diamonds ?? 0);
      const priceIdr = Number(obj.priceIdr ?? obj.price_idr ?? obj.price ?? 0);
      if (!diamonds || priceIdr < 1000) return null;

      return {
        id: String(obj.id || `pkg-${idx + 1}`),
        name: String(obj.name || obj.label || `${diamonds} Berlian`),
        diamonds,
        bonusDiamonds: Number(obj.bonusDiamonds ?? obj.bonus_diamonds ?? obj.bonus ?? 0),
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

export async function createTopupOrder(
  user: User,
  input: CreateTopupInput
): Promise<TopupOrderResponse> {
  const packageId = input.packageId?.trim();
  if (!packageId) {
    throw new Error('packageId wajib diisi');
  }

  const { packages } = await getActiveTopupPackages();
  const selected = packages.find((p) => p.id === packageId);
  if (!selected) {
    throw new Error('Paket Top-Up tidak ditemukan atau sudah tidak aktif');
  }

  const supabase = getSupabaseAdmin();
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  const orderId = `NP-MID-${Date.now()}-${suffix}`;
  const totalDiamonds = selected.diamonds + selected.bonusDiamonds;

  let { error: insertError } = await supabase.from('topup_transactions').insert({
    order_id: orderId,
    user_id: user.id,
    package_id: selected.id,
    diamonds: totalDiamonds,
    amount_idr: selected.priceIdr,
    status: 'pending',
    provider: 'midtrans',
    payment_type: 'qris',
  });

  if (insertError && insertError.message.includes('schema cache')) {
    const retry = await supabase.from('topup_transactions').insert({
      order_id: orderId,
      user_id: user.id,
      package_id: selected.id,
      diamonds: totalDiamonds,
      amount_idr: selected.priceIdr,
      status: 'pending',
    });
    insertError = retry.error;
  }

  if (insertError) {
    throw new Error(`Gagal mencatat order top-up: ${insertError.message}`);
  }

  const checkout = await createMidtransQrisCheckout({
    orderId,
    grossAmountIdr: selected.priceIdr,
    itemId: selected.id,
    itemName: `${selected.name} (${totalDiamonds} Berlian)`,
    customerName:
      input.customerName ||
      (typeof user.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : undefined),
    customerEmail: input.customerEmail || user.email,
  });

  // Simpan metadata QR/Snap ke transaksi (abaikan jika ada kolom opsional yang belum dibuat)
  await supabase
    .from('topup_transactions')
    .update({
      provider_tx_id: checkout.transactionId,
      qr_string: checkout.qrString,
      qr_url: checkout.qrUrl,
      snap_token: checkout.snapToken,
      snap_redirect_url: checkout.redirectUrl,
      expires_at: checkout.expiresAt,
      updated_at: new Date().toISOString(),
    })
    .eq('order_id', orderId);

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

  const getWalletSnapshot = async () => {
    const { data: profile } = await supabase
      .from('profiles')
      .select('diamonds, coins')
      .eq('id', user.id)
      .maybeSingle();

    return {
      diamonds: Number(profile?.diamonds ?? 0),
      coins: Number(profile?.coins ?? 0),
    };
  };

  if (tx.status === 'paid') {
    const wallet = await getWalletSnapshot();
    return {
      orderId,
      status: 'paid' as const,
      alreadyCredited: true,
      creditedDiamonds: Number(tx.diamonds ?? 0),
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
    const { error: rpcError } = await supabase.rpc('credit_topup_by_order_id', {
      p_order_id: orderId,
      p_transaction_id: midtransStatus.transaction_id ?? null,
      p_payment_type: midtransStatus.payment_type ?? 'qris',
      p_raw_payload: midtransStatus,
    });

    if (rpcError) {
      throw new Error(`Gagal mengkreditkan Berlian: ${rpcError.message}`);
    }

    const wallet = await getWalletSnapshot();
    return {
      orderId,
      status: 'paid' as const,
      alreadyCredited: false,
      creditedDiamonds: Number(tx.diamonds ?? 0),
      wallet,
    };
  }

  if (normalized === 'failed' && tx.status !== 'failed') {
    await supabase
      .from('topup_transactions')
      .update({
        status: 'failed',
        provider_tx_id: midtransStatus.transaction_id ?? tx.provider_tx_id ?? null,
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
