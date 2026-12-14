import crypto from 'node:crypto';
import type { MidtransNotificationPayload, NormalizedPaymentState } from '../types/midtrans.js';

export function getMidtransServerKey(): string {
  const key = process.env.MIDTRANS_SERVER_KEY;
  if (!key) {
    throw new Error('Missing MIDTRANS_SERVER_KEY environment variable');
  }
  return key;
}

export function isMidtransProduction(): boolean {
  return process.env.MIDTRANS_IS_PRODUCTION === 'true';
}

export function getMidtransCoreBaseUrl(): string {
  return isMidtransProduction()
    ? 'https://api.midtrans.com'
    : 'https://api.sandbox.midtrans.com';
}

export function getMidtransSnapBaseUrl(): string {
  return isMidtransProduction()
    ? 'https://app.midtrans.com'
    : 'https://app.sandbox.midtrans.com';
}

function getMidtransAuthHeader(): string {
  const serverKey = getMidtransServerKey();
  const encoded = Buffer.from(`${serverKey}:`).toString('base64');
  return `Basic ${encoded}`;
}

export function verifyMidtransSignature(payload: MidtransNotificationPayload): boolean {
  const { order_id, status_code, gross_amount, signature_key } = payload;
  if (!order_id || !status_code || !gross_amount || !signature_key) {
    return false;
  }

  const serverKey = getMidtransServerKey();
  const raw = `${order_id}${status_code}${gross_amount}${serverKey}`;
  const expectedHex = crypto.createHash('sha512').update(raw).digest('hex');

  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  const actualBuf = Buffer.from(signature_key.toLowerCase(), 'utf8');

  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export function normalizeMidtransStatus(
  transactionStatus: string,
  fraudStatus?: string
): NormalizedPaymentState {
  if (transactionStatus === 'settlement') {
    return 'paid';
  }

  if (transactionStatus === 'capture') {
    if (!fraudStatus || fraudStatus === 'accept') {
      return 'paid';
    }
    if (fraudStatus === 'challenge') {
      return 'pending';
    }
    return 'failed';
  }

  if (transactionStatus === 'pending' || transactionStatus === 'authorize') {
    return 'pending';
  }

  return 'failed';
}

export interface MidtransChargeParams {
  orderId: string;
  grossAmountIdr: number;
  itemId: string;
  itemName: string;
  customerName?: string;
  customerEmail?: string;
  finishUrl?: string;
  enabledPayments?: string[];
}

export interface MidtransChargeResult {
  checkoutMode: 'qris' | 'snap';
  transactionId: string | null;
  qrString: string | null;
  qrUrl: string | null;
  snapToken: string | null;
  redirectUrl: string | null;
  expiresAt: string | null;
}

export async function createMidtransSnapCheckout(
  params: MidtransChargeParams
): Promise<MidtransChargeResult> {
  const authHeader = getMidtransAuthHeader();
  const snapBase = getMidtransSnapBaseUrl();

  const payload: Record<string, unknown> = {
    transaction_details: {
      order_id: params.orderId,
      gross_amount: params.grossAmountIdr,
    },
    credit_card: {
      secure: true,
    },
    item_details: [
      {
        id: params.itemId,
        price: params.grossAmountIdr,
        quantity: 1,
        name: params.itemName.slice(0, 50),
      },
    ],
    customer_details: {
      first_name: (params.customerName || 'Player NalarPlay').slice(0, 50),
      email: params.customerEmail || 'player@nalarplay.tech',
    },
    expiry: {
      duration: 15,
      unit: 'minutes',
    },
  };

  // Tidak membatasi enabled_payments secara default agar seluruh channel aktif (VA, E-Wallet, QRIS, Kartu Kredit) tampil
  if (Array.isArray(params.enabledPayments) && params.enabledPayments.length > 0) {
    payload.enabled_payments = params.enabledPayments;
  }

  if (params.finishUrl) {
    payload.callbacks = {
      finish: params.finishUrl,
    };
  }

  const snapResponse = await fetch(`${snapBase}/snap/v1/transactions`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: authHeader,
    },
    body: JSON.stringify(payload),
  });

  const snapData = (await snapResponse.json()) as {
    token?: string;
    redirect_url?: string;
    error_messages?: string[];
    status_message?: string;
  };

  if (!snapResponse.ok || !snapData.token) {
    const errMsg =
      snapData.error_messages?.join(', ') ||
      snapData.status_message ||
      'Gagal membuat transaksi Midtrans Snap';
    throw new Error(errMsg);
  }

  return {
    checkoutMode: 'snap',
    transactionId: null,
    qrString: null,
    qrUrl: null,
    snapToken: snapData.token,
    redirectUrl: snapData.redirect_url ?? null,
    expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
  };
}

// Alias kompatibilitas jika modul lain masih memanggil nama lama
export const createMidtransQrisCheckout = createMidtransSnapCheckout;

export interface MidtransStatusResponse {
  status_code: string;
  status_message?: string;
  transaction_id?: string;
  order_id: string;
  gross_amount?: string;
  payment_type?: string;
  transaction_status: string;
  fraud_status?: string;
}

export async function fetchMidtransTransactionStatus(
  orderId: string
): Promise<MidtransStatusResponse> {
  const authHeader = getMidtransAuthHeader();
  const coreBase = getMidtransCoreBaseUrl();

  const res = await fetch(`${coreBase}/v2/${encodeURIComponent(orderId)}/status`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: authHeader,
    },
  });

  const data = (await res.json()) as MidtransStatusResponse;
  if (!res.ok && data.status_code !== '404') {
    throw new Error(data.status_message || 'Gagal memeriksa status transaksi Midtrans');
  }

  return data;
}
