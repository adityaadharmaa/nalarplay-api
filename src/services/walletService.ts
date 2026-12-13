import { getSupabaseAdmin } from '../lib/supabase.js';

export interface UserBalances {
  diamonds: number;
  coins: number;
}

export interface UserWallet extends UserBalances {
  is_vip: boolean;
}

export async function getUserBalances(userId: string): Promise<UserBalances> {
  const supabase = getSupabaseAdmin();
  const { data: profile, error } = await supabase
    .from('profiles')
    .select('diamonds, coins')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    throw new Error(`Gagal mengambil saldo profil: ${error.message}`);
  }

  return {
    diamonds: Number(profile?.diamonds ?? 0),
    coins: Number(profile?.coins ?? 0),
  };
}

export async function getUserWallet(userId: string): Promise<UserWallet> {
  const supabase = getSupabaseAdmin();
  const { data: profile, error } = await supabase
    .from('profiles')
    .select('diamonds, coins, is_vip')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    throw new Error(`Gagal mengambil data dompet profil: ${error.message}`);
  }

  return {
    diamonds: Number(profile?.diamonds ?? 0),
    coins: Number(profile?.coins ?? 0),
    is_vip: Boolean(profile?.is_vip ?? false),
  };
}
