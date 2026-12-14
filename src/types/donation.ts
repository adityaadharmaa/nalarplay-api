export interface DonationMilestone {
  amount: number;
  label: string;
  reached: boolean;
}

export interface DonationConfigData {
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
  paidAt: string | null;
}

export interface CreateDonationInput {
  userId: string | null;
  amountIdr: number;
  donorName?: string;
  donorEmail?: string;
  message?: string;
}
