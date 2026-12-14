import { getSupabaseAdmin } from '../lib/supabase.js';

export interface UserBalances {
  diamonds: number;
  coins: number;
  fallback?: boolean;
}

export interface UserWallet {
  diamonds: number;
  coins: number;
  is_vip: boolean;
  fallback?: boolean;
}

async function computeFallbackDiamonds(userId: string, minimumDiamonds = 0): Promise<number> {
  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('topup_transactions')
      .select('coins_amount, bonus_coins')
      .eq('user_id', userId)
      .in('status', ['paid', 'credited']);

    if (!error && Array.isArray(data)) {
      const total = data.reduce(
        (sum, row) => sum + Number(row.coins_amount ?? 0) + Number(row.bonus_coins ?? 0),
        0
      );
      return Math.max(total, minimumDiamonds);
    }
  } catch {
    // Abaikan jika query fallback gagal
  }

  return minimumDiamonds;
}

export async function getUserBalances(
  userId: string,
  options?: { minimumDiamonds?: number }
): Promise<UserBalances> {
  const minDiamonds = Math.max(0, Number(options?.minimumDiamonds ?? 0));

  try {
    const supabase = getSupabaseAdmin();
    const { data: profile, error } = await supabase
      .from('profiles')
      .select('diamonds, coins')
      .eq('id', userId)
      .maybeSingle();

    if (error) {
      console.warn('[Wallet] Query profiles gagal, mengembalikan fallback saldo:', error.message);
      const fallbackDiamonds = await computeFallbackDiamonds(userId, minDiamonds);
      return {
        diamonds: fallbackDiamonds,
        coins: 0,
        fallback: true,
      };
    }

    return {
      diamonds: Number(profile?.diamonds ?? minDiamonds),
      coins: Number(profile?.coins ?? 0),
    };
  } catch (err) {
    console.warn(
      '[Wallet] Exception saat membaca profiles, mengembalikan fallback saldo:',
      err instanceof Error ? err.message : err
    );
    const fallbackDiamonds = await computeFallbackDiamonds(userId, minDiamonds);
    return {
      diamonds: fallbackDiamonds,
      coins: 0,
      fallback: true,
    };
  }
}

export async function getUserWallet(userId: string): Promise<UserWallet> {
  try {
    const supabase = getSupabaseAdmin();
    const { data: profile, error } = await supabase
      .from('profiles')
      .select('diamonds, coins, is_vip')
      .eq('id', userId)
      .maybeSingle();

    if (error) {
      console.warn('[Wallet] Query GET /wallet profiles gagal, mengembalikan fallback:', error.message);
      const fallbackDiamonds = await computeFallbackDiamonds(userId, 0);
      return {
        diamonds: fallbackDiamonds,
        coins: 0,
        is_vip: false,
        fallback: true,
      };
    }

    return {
      diamonds: Number(profile?.diamonds ?? 0),
      coins: Number(profile?.coins ?? 0),
      is_vip: Boolean(profile?.is_vip ?? false),
    };
  } catch (err) {
    console.warn(
      '[Wallet] Exception GET /wallet, mengembalikan fallback:',
      err instanceof Error ? err.message : err
    );
    const fallbackDiamonds = await computeFallbackDiamonds(userId, 0);
    return {
      diamonds: fallbackDiamonds,
      coins: 0,
      is_vip: false,
      fallback: true,
    };
  }
}
