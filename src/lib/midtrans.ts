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
    return !fraudStatus || fraudStatus === 'accept' ? 'paid' : 'failed';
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

export async function createMidtransQrisCheckout(
  params: MidtransChargeParams
): Promise<MidtransChargeResult> {
  const authHeader = getMidtransAuthHeader();
  const useCoreQris = process.env.MIDTRANS_USE_CORE_QRIS === 'true';

  if (useCoreQris) {
    const coreBase = getMidtransCoreBaseUrl();
    const coreResponse = await fetch(`${coreBase}/v2/charge`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: authHeader,
      },
      body: JSON.stringify({
        payment_type: 'qris',
        transaction_details: {
          order_id: params.orderId,
          gross_amount: params.grossAmountIdr,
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
        custom_expiry: {
          expiry_duration: 15,
          unit: 'minute',
        },
      }),
    });

    const coreData = (await coreResponse.json()) as {
      status_code?: string;
      transaction_id?: string;
      qr_string?: string;
      expiry_time?: string;
      actions?: Array<{ name?: string; url?: string }>;
    };

    if (coreResponse.ok && (coreData.status_code === '201' || coreData.status_code === '200')) {
      const qrAction = coreData.actions?.find((a) => a.name === 'generate-qr-code');
      const expiresAt = coreData.expiry_time
        ? new Date(coreData.expiry_time.replace(' ', 'T') + '+07:00').toISOString()
        : new Date(Date.now() + 15 * 60 * 1000).toISOString();

      return {
        checkoutMode: 'qris',
        transactionId: coreData.transaction_id ?? null,
        qrString: coreData.qr_string ?? null,
        qrUrl: qrAction?.url ?? null,
        snapToken: null,
        redirectUrl: null,
        expiresAt,
      };
    }
  }

  // Default: Midtrans Snap QRIS (aktif bawaan di semua akun Sandbox & Production)
  const snapBase = getMidtransSnapBaseUrl();
  const snapResponse = await fetch(`${snapBase}/snap/v1/transactions`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: authHeader,
    },
    body: JSON.stringify({
      transaction_details: {
        order_id: params.orderId,
        gross_amount: params.grossAmountIdr,
      },
      enabled_payments: ['other_qris', 'gopay', 'shopeepay'],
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
      ...(params.finishUrl
        ? {
            callbacks: {
              finish: params.finishUrl,
            },
          }
        : {}),
    }),
  });

  const snapData = (await snapResponse.json()) as {
    token?: string;
    redirect_url?: string;
    error_messages?: string[];
  };

  if (!snapResponse.ok || !snapData.token) {
    const errMsg = snapData.error_messages?.join(', ') || 'Gagal membuat transaksi Midtrans Snap';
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
