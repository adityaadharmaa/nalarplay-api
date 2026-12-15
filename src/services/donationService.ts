import { getSupabaseAdmin } from '../lib/supabase.js';
import { getOrLoadCached, invalidateCache } from '../lib/ttlCache.js';
import * as midtransLib from '../lib/midtrans.js';

export class DonationHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface DonationMilestone {
  amount: number;
  label: string;
  reached: boolean;
}

export interface DonationConfigPayload {
  title: string;
  description: string;
  currentAmount: number;
  targetAmount: number;
  supporterCount: number;
  percentage: number;
  minAmount: number;
  bonusRatePer1000: number;
  presets: number[];
  milestones: DonationMilestone[];
}

export interface RecentDonationItem {
  orderId: string;
  donorName: string;
  amountIdr: number;
  message: string | null;
  paidAt: string;
}

const DEFAULT_TITLE = 'Dukung Biaya Server & Infrastruktur NalarPlay';
const DEFAULT_DESCRIPTION =
  'Bantu operasional server cloud, database, dan bandwidth agar NalarPlay tetap gratis diakses.';
const DEFAULT_PRESETS = [5000, 10000, 25000, 50000];
const DEFAULT_MILESTONES = [
  { amount: 250000, label: 'Server Hosting & Domain' },
  { amount: 600000, label: 'Upgrade Database & CDN' },
  { amount: 1000000, label: 'Server Multiplayer Realtime' },
];

const inFlightDonationSyncLocks = new Map<string, Promise<Record<string, unknown>>>();

function toNonNegInt(val: unknown, fallback = 0): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.round(n));
}

function parseStrictPositiveInt(raw: unknown): number | null {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
  if (typeof raw === 'string' && raw.trim() === '') return null;
  const num = Number(raw);
  if (!Number.isFinite(num)) return null;
  const rounded = Math.round(num);
  if (!Number.isSafeInteger(rounded) || rounded <= 0) return null;
  return rounded;
}

function checkPaidStatus(txStatusRaw: unknown, fraudStatusRaw?: unknown): boolean {
  const tx = String(txStatusRaw ?? '').trim().toLowerCase();
  const fraud = String(fraudStatusRaw ?? '').trim().toLowerCase();
  if (tx === 'settlement' || tx === 'paid' || tx === 'credited') return true;
  if (tx === 'capture') {
    return !fraud || fraud === 'accept';
  }
  return false;
}

function buildMilestonesFromRow(
  row: Record<string, unknown>,
  currentAmount: number
): DonationMilestone[] {
  if (Array.isArray(row.milestones) && row.milestones.length > 0) {
    const parsed = row.milestones
      .map((item) => {
        const obj = (item ?? {}) as Record<string, unknown>;
        const amount = toNonNegInt(obj.amount, 0);
        const label = typeof obj.label === 'string' ? obj.label.trim() : '';
        if (!label) return null;
        return {
          amount,
          label,
          reached: currentAmount >= amount,
        };
      })
      .filter((x): x is DonationMilestone => x !== null);
    if (parsed.length > 0) return parsed;
  }

  const legacy: DonationMilestone[] = [];
  for (const idx of [1, 2, 3] as const) {
    const amt = row[`milestone_${idx}_idr`];
    const lbl = row[`milestone_${idx}_label`];
    if (amt !== undefined && amt !== null && typeof lbl === 'string' && lbl.trim()) {
      const cleanAmt = toNonNegInt(amt, 0);
      legacy.push({
        amount: cleanAmt,
        label: lbl.trim(),
        reached: currentAmount >= cleanAmt,
      });
    }
  }
  if (legacy.length > 0) return legacy;

  return DEFAULT_MILESTONES.map((m) => ({
    amount: m.amount,
    label: m.label,
    reached: currentAmount >= m.amount,
  }));
}

function mapCrowdfundingRow(row: Record<string, unknown>): DonationConfigPayload {
  const title =
    typeof row.title === 'string' && row.title.trim()
      ? row.title.trim()
      : DEFAULT_TITLE;
  const description =
    typeof row.description === 'string' && row.description.trim()
      ? row.description.trim()
      : DEFAULT_DESCRIPTION;
  const currentAmount = toNonNegInt(
    row.current_amount ?? row.total_idr ?? row.currentAmount,
    0
  );
  const targetAmount = Math.max(
    1000,
    toNonNegInt(row.target_amount ?? row.target_idr ?? row.targetAmount, 1000000)
  );
  const supporterCount = toNonNegInt(
    row.supporter_count ?? row.supporters_count ?? row.supporterCount,
    0
  );
  const minAmount = Math.max(
    1000,
    toNonNegInt(row.min_amount ?? row.minAmount, 2000)
  );
  const rawRate = Number(row.bonus_rate_per_1000 ?? row.bonusRatePer1000 ?? 1);
  const bonusRatePer1000 = Number.isFinite(rawRate) && rawRate >= 0 ? rawRate : 1;
  const presets =
    Array.isArray(row.presets) && row.presets.length > 0
      ? row.presets.map((x) => toNonNegInt(x, 0)).filter((n) => n >= 1000)
      : [...DEFAULT_PRESETS];
  const milestones = buildMilestonesFromRow(row, currentAmount);
  const percentage =
    targetAmount > 0 ? Math.min(100, Math.round((currentAmount / targetAmount) * 100)) : 0;

  return {
    title,
    description,
    currentAmount,
    targetAmount,
    supporterCount,
    percentage,
    minAmount,
    bonusRatePer1000,
    presets: presets.length > 0 ? presets : [...DEFAULT_PRESETS],
    milestones,
  };
}

async function fetchActiveCrowdfundingRow() {
  const supabase = getSupabaseAdmin();
  const mainRes = await supabase
    .from('server_crowdfunding')
    .select('*')
    .eq('id', 'main')
    .maybeSingle();

  if (mainRes.error) {
    throw new DonationHttpError(
      500,
      `Gagal membaca server_crowdfunding: ${mainRes.error.message}`
    );
  }
  if (mainRes.data) {
    return mainRes.data as Record<string, unknown>;
  }

  const anyRes = await supabase
    .from('server_crowdfunding')
    .select('*')
    .limit(1)
    .maybeSingle();

  if (anyRes.error) {
    throw new DonationHttpError(
      500,
      `Gagal membaca server_crowdfunding: ${anyRes.error.message}`
    );
  }
  return (anyRes.data ?? null) as Record<string, unknown> | null;
}

// ============================================================================
// GET /donation/config
// ============================================================================

export async function getDonationConfigAndRecent() {
  return getOrLoadCached('donation:config', 10_000, async () => {
    const supabase = getSupabaseAdmin();

    const [cfRow, donationsRes] = await Promise.all([
      fetchActiveCrowdfundingRow(),
      supabase
        .from('server_donations')
        .select('*')
        .in('status', ['paid', 'credited'])
        .order('paid_at', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: false })
        .limit(10),
    ]);

    const config = mapCrowdfundingRow(cfRow ?? {});

    const recentRows = Array.isArray(donationsRes.data)
      ? (donationsRes.data as Array<Record<string, unknown>>)
      : [];

    const recentDonations: RecentDonationItem[] = recentRows.map((r) => ({
      orderId: String(r.order_id ?? r.id ?? ''),
      donorName:
        typeof r.donor_name === 'string' && r.donor_name.trim()
          ? r.donor_name.trim()
          : typeof r.name === 'string' && r.name.trim()
            ? r.name.trim()
            : 'Anonim',
      amountIdr: toNonNegInt(r.amount_idr ?? r.amount, 0),
      message: typeof r.message === 'string' && r.message.trim() ? r.message.trim() : null,
      paidAt: String(r.paid_at ?? r.created_at ?? new Date().toISOString()),
    }));

    return {
      source: 'database' as const,
      config,
      recentDonations,
    };
  });
}

export const getDonationConfig = getDonationConfigAndRecent;

// ============================================================================
// POST /donation/create
// ============================================================================

async function requestMidtransSnapDonation(params: {
  orderId: string;
  amountIdr: number;
  donorName: string;
  donorEmail: string;
  finishRedirectUrl: string;
}): Promise<{ token: string; redirectUrl: string }> {
  const grossAmount = Math.round(Number(params.amountIdr));
  if (!Number.isSafeInteger(grossAmount) || grossAmount <= 0) {
    throw new DonationHttpError(400, 'Nominal gross_amount Midtrans tidak valid.');
  }

  const serverKey = (process.env.MIDTRANS_SERVER_KEY || '').trim();
  if (!serverKey) {
    throw new DonationHttpError(500, 'MIDTRANS_SERVER_KEY belum dikonfigurasi.');
  }

  const isProd = String(process.env.MIDTRANS_IS_PRODUCTION || '').toLowerCase() === 'true';
  const snapEndpoint = isProd
    ? 'https://app.midtrans.com/snap/v1/transactions'
    : 'https://app.sandbox.midtrans.com/snap/v1/transactions';

  const authHeader = 'Basic ' + Buffer.from(`${serverKey}:`).toString('base64');
  const snapResp = await fetch(snapEndpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: authHeader,
    },
    body: JSON.stringify({
      transaction_details: {
        order_id: params.orderId,
        gross_amount: grossAmount,
      },
      item_details: [
        {
          id: 'server-donation',
          price: grossAmount,
          quantity: 1,
          name: `Donasi Server NalarPlay (Rp${grossAmount.toLocaleString('id-ID')})`.slice(
            0,
            50
          ),
        },
      ],
      customer_details: {
        first_name: params.donorName,
        email: params.donorEmail,
      },
      callbacks: {
        finish: params.finishRedirectUrl,
      },
    }),
  });

  const snapJson = (await snapResp.json().catch(() => ({}))) as Record<string, unknown>;
  const token = String(snapJson.token ?? '');
  const redirectUrl = String(snapJson.redirect_url ?? '');

  if (!snapResp.ok || !token || !redirectUrl) {
    const errMsgs = Array.isArray(snapJson.error_messages)
      ? snapJson.error_messages.join(', ')
      : '';
    throw new DonationHttpError(
      502,
      `Gagal membuat transaksi Midtrans Snap: ${errMsgs || snapResp.statusText}`
    );
  }

  return { token, redirectUrl };
}

export async function createDonationOrder(
  inputOrAmount:
    | {
        userId?: string | null;
        amountIdr?: unknown;
        amount_idr?: unknown;
        amount?: unknown;
        gross_amount?: unknown;
        grossAmount?: unknown;
        donorName?: unknown;
        donorEmail?: unknown;
        message?: unknown;
      }
    | Record<string, unknown>,
  maybeUserId?: string | null
) {
  const params = (inputOrAmount ?? {}) as Record<string, unknown>;
  const userId =
    (typeof params.userId === 'string' && params.userId ? params.userId : null) ??
    maybeUserId ??
    null;

  // Baca nominal dari semua variasi key & pastikan integer positif valid >= minAmount
  const rawCandidate =
    params.amountIdr ??
    params.amount_idr ??
    params.amount ??
    params.gross_amount ??
    params.grossAmount;

  const amountIdr = parseStrictPositiveInt(rawCandidate);
  if (amountIdr === null) {
    throw new DonationHttpError(
      400,
      'Nominal donasi tidak valid. Wajib berupa bilangan bulat positif.'
    );
  }

  const cfRow = await fetchActiveCrowdfundingRow();
  const activeCfg = mapCrowdfundingRow(cfRow ?? {});
  const minAmount = Math.max(1000, activeCfg.minAmount);

  if (amountIdr < minAmount || amountIdr > 50_000_000) {
    throw new DonationHttpError(
      400,
      `Nominal donasi minimal Rp${minAmount.toLocaleString('id-ID')} dan maksimal Rp50.000.000.`
    );
  }

  const donorName =
    typeof params.donorName === 'string' && params.donorName.trim()
      ? params.donorName.trim().slice(0, 60)
      : 'Anonim';
  const donorEmail =
    typeof params.donorEmail === 'string' && params.donorEmail.trim()
      ? params.donorEmail.trim().slice(0, 120)
      : null;
  const message =
    typeof params.message === 'string' && params.message.trim()
      ? params.message.trim().slice(0, 240)
      : null;

  const bonusDiamonds = Math.max(
    0,
    Math.floor((amountIdr / 1000) * activeCfg.bonusRatePer1000)
  );
  const orderId = `NP-DON-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;
  const finishRedirectUrl = `https://nalarplay.tech/?donation=finish&order_id=${encodeURIComponent(orderId)}`;

  const snap = await requestMidtransSnapDonation({
    orderId,
    amountIdr,
    donorName,
    donorEmail: donorEmail || 'donor@nalarplay.tech',
    finishRedirectUrl,
  });

  const supabase = getSupabaseAdmin();
  const nowIso = new Date().toISOString();

  const { data: sampleRow } = await supabase
    .from('server_donations')
    .select('*')
    .limit(1)
    .maybeSingle();

  const candidateRecord: Record<string, unknown> = {
    order_id: orderId,
    user_id: userId,
    donor_name: donorName,
    name: donorName,
    donor_email: donorEmail,
    message,
    amount_idr: amountIdr,
    amount: amountIdr,
    bonus_diamonds: bonusDiamonds,
    status: 'pending',
    snap_token: snap.token,
    redirect_url: snap.redirectUrl,
    created_at: nowIso,
    updated_at: nowIso,
  };

  let payloadToInsert: Record<string, unknown> = candidateRecord;
  if (sampleRow && typeof sampleRow === 'object') {
    const cols = new Set(Object.keys(sampleRow));
    const filtered: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(candidateRecord)) {
      if (cols.has(k)) filtered[k] = v;
    }
    if (Object.keys(filtered).length > 0) {
      payloadToInsert = filtered;
    }
  }

  let { error: insertError } = await supabase
    .from('server_donations')
    .insert(payloadToInsert);

  if (insertError) {
    const minimalRecord: Record<string, unknown> = {
      order_id: orderId,
      user_id: userId,
      donor_name: donorName,
      message,
      amount_idr: amountIdr,
      bonus_diamonds: bonusDiamonds,
      status: 'pending',
      created_at: nowIso,
    };
    const retry = await supabase.from('server_donations').insert(minimalRecord);
    insertError = retry.error;
  }

  if (insertError) {
    throw new DonationHttpError(
      500,
      `Gagal mencatat transaksi donasi ke database: ${insertError.message}`
    );
  }

  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();

  return {
    order: {
      orderId,
      amountIdr,
      bonusDiamonds,
      donorName,
      message,
      status: 'pending',
      checkoutMode: 'snap',
      qrString: null,
      qrUrl: null,
      snapToken: snap.token,
      redirectUrl: snap.redirectUrl,
      expiresAt,
    },
    orderId,
    amountIdr,
    bonusDiamonds,
    checkoutMode: 'snap',
    snapToken: snap.token,
    redirectUrl: snap.redirectUrl,
    paymentUrl: snap.redirectUrl,
    qrUrl: null,
    qrString: null,
  };
}

// ============================================================================
// POST /donation/sync & Webhook Midtrans NP-DON-* (Dual-Column DB Write)
// ============================================================================

async function executeDonationSettlement(params: {
  orderId: string;
  userId?: string | null;
  paymentType?: string | null;
  transactionId?: string | null;
  verifiedPaidFromWebhook?: boolean;
  webhookGrossAmount?: number;
}): Promise<Record<string, unknown>> {
  const orderId = params.orderId.trim();
  if (!orderId || !orderId.startsWith('NP-DON-')) {
    throw new DonationHttpError(400, 'Format orderId donasi tidak valid.');
  }

  const supabase = getSupabaseAdmin();

  const { data: existingDonationRaw, error: fetchDonErr } = await supabase
    .from('server_donations')
    .select('*')
    .eq('order_id', orderId)
    .maybeSingle();

  if (fetchDonErr) {
    throw new DonationHttpError(
      500,
      `Gagal memeriksa transaksi donasi di database: ${fetchDonErr.message}`
    );
  }

  const existingDonation = (existingDonationRaw ?? null) as Record<string, unknown> | null;
  const currentDbStatus = String(existingDonation?.status ?? '').toLowerCase();

  if (currentDbStatus === 'paid' || currentDbStatus === 'credited') {
    const [cfRow, walletRes] = await Promise.all([
      fetchActiveCrowdfundingRow(),
      existingDonation?.user_id || params.userId
        ? supabase
            .from('profiles')
            .select('diamonds, coins')
            .eq('id', String(existingDonation?.user_id || params.userId))
            .maybeSingle()
        : Promise.resolve({ data: null, error: null }),
    ]);

    const cfg = mapCrowdfundingRow(cfRow ?? {});
    return {
      orderId,
      status: 'paid',
      alreadyCredited: true,
      amountIdr: toNonNegInt(existingDonation?.amount_idr ?? existingDonation?.amount, 0),
      bonusDiamonds: toNonNegInt(existingDonation?.bonus_diamonds, 0),
      config: {
        currentAmount: cfg.currentAmount,
        targetAmount: cfg.targetAmount,
        supporterCount: cfg.supporterCount,
        percentage: cfg.percentage,
      },
      wallet: walletRes.data
        ? {
            diamonds: toNonNegInt(walletRes.data.diamonds, 0),
            coins: toNonNegInt(walletRes.data.coins, 0),
          }
        : undefined,
    };
  }

  let paymentType = params.paymentType ?? null;
  let transactionId = params.transactionId ?? null;
  let midtransGrossAmount = toNonNegInt(params.webhookGrossAmount, 0);

  if (!params.verifiedPaidFromWebhook) {
    const midStatus = (await midtransLib.fetchMidtransTransactionStatus(
      orderId
    )) as unknown as Record<string, unknown>;
    const txStatus = String(midStatus.transaction_status || '').toLowerCase();
    const fraudStatus = String(midStatus.fraud_status || '').toLowerCase();

    if (!checkPaidStatus(txStatus, fraudStatus)) {
      return {
        orderId,
        status: txStatus || 'pending',
        alreadyCredited: false,
      };
    }

    paymentType = midStatus.payment_type ? String(midStatus.payment_type) : paymentType;
    transactionId = midStatus.transaction_id ? String(midStatus.transaction_id) : transactionId;
    midtransGrossAmount = toNonNegInt(midStatus.gross_amount, 0);
  }

  const amountIdr = Math.max(
    1000,
    toNonNegInt(
      existingDonation?.amount_idr ?? existingDonation?.amount ?? midtransGrossAmount,
      midtransGrossAmount || 2000
    )
  );
  const bonusDiamonds = Math.max(
    0,
    toNonNegInt(existingDonation?.bonus_diamonds, Math.floor(amountIdr / 1000))
  );
  const targetUserId =
    (existingDonation?.user_id ? String(existingDonation.user_id) : null) ||
    params.userId ||
    null;
  const nowIso = new Date().toISOString();

  // Pastikan baris order tercatat di public.server_donations
  if (!existingDonation) {
    let donorNameFallback = 'Supporter NalarPlay';
    if (targetUserId) {
      const { data: profName } = await supabase
        .from('profiles')
        .select('full_name, username')
        .eq('id', targetUserId)
        .maybeSingle();
      if (profName?.full_name) donorNameFallback = String(profName.full_name);
      else if (profName?.username) donorNameFallback = String(profName.username);
    }

    const { error: insertMissingErr } = await supabase.from('server_donations').insert({
      order_id: orderId,
      user_id: targetUserId,
      donor_name: donorNameFallback,
      amount_idr: amountIdr,
      bonus_diamonds: bonusDiamonds,
      status: 'pending',
      created_at: nowIso,
      updated_at: nowIso,
    });
    if (insertMissingErr) {
      throw new DonationHttpError(
        500,
        `Gagal menyisipkan baris order donasi ke server_donations: ${insertMissingErr.message}`
      );
    }
  }

  // Klaim atomik status != 'paid'/'credited' di public.server_donations
  const { data: claimedRows, error: claimErr } = await supabase
    .from('server_donations')
    .update({
      status: 'paid',
      payment_type: paymentType,
      midtrans_transaction_id: transactionId,
      paid_at: nowIso,
      updated_at: nowIso,
    })
    .eq('order_id', orderId)
    .not('status', 'in', '("paid","credited")')
    .select('*');

  if (claimErr) {
    throw new DonationHttpError(
      500,
      `Gagal memperbarui status paid di server_donations: ${claimErr.message}`
    );
  }

  if (!Array.isArray(claimedRows) || claimedRows.length === 0) {
    const cfRow = await fetchActiveCrowdfundingRow();
    const cfg = mapCrowdfundingRow(cfRow ?? {});
    return {
      orderId,
      status: 'paid',
      alreadyCredited: true,
      amountIdr,
      bonusDiamonds,
      config: {
        currentAmount: cfg.currentAmount,
        targetAmount: cfg.targetAmount,
        supporterCount: cfg.supporterCount,
        percentage: cfg.percentage,
      },
    };
  }

  // Update KEDUA set kolom (current_amount & total_idr + supporter_count + milestones) di server_crowdfunding
  const cfRow = await fetchActiveCrowdfundingRow();
  const prevCurrent = toNonNegInt(
    cfRow?.current_amount ?? cfRow?.total_idr ?? cfRow?.currentAmount,
    0
  );
  const prevSupporters = toNonNegInt(
    cfRow?.supporter_count ?? cfRow?.supporters_count ?? cfRow?.supporterCount,
    0
  );
  const nextCurrent = prevCurrent + amountIdr;
  const nextSupporters = prevSupporters + 1;
  const nextMilestones = buildMilestonesFromRow(cfRow ?? {}, nextCurrent);
  const m1 = nextMilestones[0] ?? { amount: 250000, label: 'Server Hosting & Domain' };
  const m2 = nextMilestones[1] ?? { amount: 600000, label: 'Upgrade Database & CDN' };
  const m3 = nextMilestones[2] ?? { amount: 1000000, label: 'Server Multiplayer Realtime' };

  let updatedCfRow: Record<string, unknown> | null = null;
  if (cfRow && cfRow.id !== undefined && cfRow.id !== null) {
    const keys = new Set(Object.keys(cfRow));
    const cfPatch: Record<string, unknown> = {};
    if (keys.has('current_amount')) cfPatch.current_amount = nextCurrent;
    if (keys.has('total_idr')) cfPatch.total_idr = nextCurrent;
    if (keys.has('supporter_count')) cfPatch.supporter_count = nextSupporters;
    if (keys.has('supporters_count')) cfPatch.supporters_count = nextSupporters;
    if (keys.has('milestones')) cfPatch.milestones = nextMilestones;
    if (keys.has('milestone_1_idr')) cfPatch.milestone_1_idr = m1.amount;
    if (keys.has('milestone_1_label')) cfPatch.milestone_1_label = m1.label;
    if (keys.has('milestone_2_idr')) cfPatch.milestone_2_idr = m2.amount;
    if (keys.has('milestone_2_label')) cfPatch.milestone_2_label = m2.label;
    if (keys.has('milestone_3_idr')) cfPatch.milestone_3_idr = m3.amount;
    if (keys.has('milestone_3_label')) cfPatch.milestone_3_label = m3.label;
    if (keys.has('updated_at')) cfPatch.updated_at = nowIso;

    const { data: upData, error: upErr } = await supabase
      .from('server_crowdfunding')
      .update(cfPatch)
      .eq('id', cfRow.id)
      .select('*')
      .single();

    if (upErr || !upData) {
      throw new DonationHttpError(
        500,
        `Gagal memperbarui progres server_crowdfunding (id=${cfRow.id}): ${upErr?.message || 'unknown error'}`
      );
    }
    updatedCfRow = upData as Record<string, unknown>;
  } else {
    const { data: insData, error: insErr } = await supabase
      .from('server_crowdfunding')
      .upsert(
        {
          id: 'main',
          current_amount: nextCurrent,
          total_idr: nextCurrent,
          target_amount: 1000000,
          target_idr: 1000000,
          supporter_count: nextSupporters,
          milestones: nextMilestones,
          milestone_1_idr: m1.amount,
          milestone_1_label: m1.label,
          milestone_2_idr: m2.amount,
          milestone_2_label: m2.label,
          milestone_3_idr: m3.amount,
          milestone_3_label: m3.label,
          updated_at: nowIso,
        },
        { onConflict: 'id' }
      )
      .select('*')
      .single();

    if (insErr || !insData) {
      throw new DonationHttpError(
        500,
        `Gagal menyisipkan progres ke server_crowdfunding: ${insErr?.message || 'unknown error'}`
      );
    }
    updatedCfRow = insData as Record<string, unknown>;
  }

  // Kredit bonus Berlian & notifikasi
  let walletResult: { diamonds: number; coins: number } | undefined;
  if (targetUserId && bonusDiamonds > 0) {
    const { data: prof } = await supabase
      .from('profiles')
      .select('diamonds, coins')
      .eq('id', targetUserId)
      .maybeSingle();

    if (prof) {
      const nextDiamonds = toNonNegInt(prof.diamonds, 0) + bonusDiamonds;
      const { data: updatedProf } = await supabase
        .from('profiles')
        .update({ diamonds: nextDiamonds })
        .eq('id', targetUserId)
        .select('diamonds, coins')
        .maybeSingle();

      walletResult = {
        diamonds: toNonNegInt(updatedProf?.diamonds ?? nextDiamonds, nextDiamonds),
        coins: toNonNegInt(updatedProf?.coins ?? prof.coins, 0),
      };
    }

    try {
      await supabase.from('user_notifications').insert({
        user_id: targetUserId,
        title: 'Donasi Biaya Server Diterima',
        message: `Terima kasih atas donasi Rp${amountIdr.toLocaleString('id-ID')}! Bonus +${bonusDiamonds} Berlian telah ditambahkan ke akunmu.`,
        type: 'donation',
        is_read: false,
      });
    } catch {
      // Abaikan jika tabel opsional
    }
  }

  // Invalidasi cache GET /donation/config
  invalidateCache('donation:');
  invalidateCache('donation:config');

  const finalCfg = mapCrowdfundingRow(updatedCfRow);
  return {
    orderId,
    status: 'paid',
    alreadyCredited: false,
    amountIdr,
    bonusDiamonds,
    config: {
      currentAmount: finalCfg.currentAmount,
      targetAmount: finalCfg.targetAmount,
      supporterCount: finalCfg.supporterCount,
      percentage: finalCfg.percentage,
    },
    wallet: walletResult,
  };
}

export async function syncDonationOrder(
  orderIdOrParams: string | { orderId: string; userId?: string | null },
  maybeUserId?: string | null
) {
  const orderId =
    typeof orderIdOrParams === 'string'
      ? orderIdOrParams.trim()
      : String(orderIdOrParams.orderId || '').trim();
  const userId =
    typeof orderIdOrParams === 'string'
      ? maybeUserId ?? null
      : orderIdOrParams.userId ?? null;

  const existing = inFlightDonationSyncLocks.get(orderId);
  if (existing) return existing;

  const task = executeDonationSettlement({
    orderId,
    userId,
  }).finally(() => {
    inFlightDonationSyncLocks.delete(orderId);
  });

  inFlightDonationSyncLocks.set(orderId, task);
  return task;
}

export async function processMidtransDonationWebhook(payloadOrParams: {
  orderId?: string;
  order_id?: string;
  paymentType?: string | null;
  payment_type?: string | null;
  transactionId?: string | null;
  transaction_id?: string | null;
  grossAmount?: string | number;
  gross_amount?: string | number;
}) {
  const raw = (payloadOrParams ?? {}) as Record<string, unknown>;
  const orderId = String(raw.orderId ?? raw.order_id ?? '').trim();
  const paymentType =
    raw.paymentType !== undefined
      ? (raw.paymentType as string | null)
      : raw.payment_type
        ? String(raw.payment_type)
        : null;
  const transactionId =
    raw.transactionId !== undefined
      ? (raw.transactionId as string | null)
      : raw.transaction_id
        ? String(raw.transaction_id)
        : null;
  const grossAmount = toNonNegInt(raw.grossAmount ?? raw.gross_amount, 0);

  const existing = inFlightDonationSyncLocks.get(orderId);
  if (existing) return existing;

  const task = executeDonationSettlement({
    orderId,
    paymentType,
    transactionId,
    verifiedPaidFromWebhook: true,
    webhookGrossAmount: grossAmount,
  }).finally(() => {
    inFlightDonationSyncLocks.delete(orderId);
  });

  inFlightDonationSyncLocks.set(orderId, task);
  return task;
}

export const handleDonationWebhook = processMidtransDonationWebhook;
