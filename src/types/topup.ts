export interface TopupPackage {
  id: string;
  name: string;
  diamonds: number;
  bonusDiamonds: number;
  priceIdr: number;
  badge?: string | null;
  popular?: boolean;
  isActive?: boolean;
}

export interface CreateTopupInput {
  packageId?: string;
  package_id?: string;
  id?: string;
  customerName?: string;
  customerEmail?: string;
}

export interface TopupOrderResponse {
  orderId: string;
  packageId: string;
  packageName: string;
  diamonds: number;
  bonusDiamonds: number;
  totalDiamonds: number;
  amountIdr: number;
  status: 'pending' | 'paid' | 'failed';
  checkoutMode: 'qris' | 'snap';
  qrString: string | null;
  qrUrl: string | null;
  snapToken: string | null;
  redirectUrl: string | null;
  expiresAt: string | null;
}
