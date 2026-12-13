import { Hono } from 'hono';
import { requireAuth } from '../middleware/auth.js';
import { getUserWallet } from '../services/walletService.js';
import type { AppEnv } from '../types/hono.js';

export const walletRoutes = new Hono<AppEnv>();

walletRoutes.get('/', requireAuth, async (c) => {
  const user = c.get('user');

  try {
    const wallet = await getUserWallet(user.id);
    return c.json({
      ok: true,
      wallet,
    });
  } catch (err) {
    return c.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Gagal memuat saldo dompet',
      },
      500
    );
  }
});
