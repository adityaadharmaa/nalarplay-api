import crypto from 'node:crypto';
import type { MidtransNotificationPayload, NormalizedPaymentState } from '../types/midtrans.js';

export function getMidtransServerKey(): string {
  const key = process.env.MIDTRANS_SERVER_KEY;
  if (!key) {
    throw new Error('Missing MIDTRANS_SERVER_KEY environment variable');
  }
  return key;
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
