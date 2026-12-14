import { Hono } from 'hono';
import { requireAuth } from '../middleware/auth.js';
import { getUserWallet } from '../services/walletService.js';
import type { AppEnv } from '../types/hono.js';

export const walletRoutes = new Hono<AppEnv>();

walletRoutes.get('/', requireAuth, async (c) => {
  const user = c.get('user');
  const wallet = await getUserWallet(user.id);

  return c.json({
    ok: true,
    wallet: {
      diamonds: wallet.diamonds,
      coins: wallet.coins,
      is_vip: wallet.is_vip,
    },
    ...(wallet.fallback ? { fallback: true } : {}),
  });
});
