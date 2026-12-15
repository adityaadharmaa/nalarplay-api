import { Hono } from 'hono';
import { requireAuth } from '../middleware/auth.js';
import {
  EconomyHttpError,
  getWalletSnapshot,
  convertDiamondsToCoins,
  getDailyCheckinStatus,
  claimDailyCheckin,
  spendUserCoins,
  getWalletHistory,
} from '../services/economyService.js';

function getAuthUserId(c: unknown): string {
  const ctx = c as { get?: (key: string) => { id?: string } | undefined };
  const user = typeof ctx.get === 'function' ? ctx.get('user') : undefined;
  if (!user?.id) {
    throw new EconomyHttpError(401, 'Sesi tidak valid. Silakan login kembali.');
  }
  return user.id;
}

export const walletRoutes = new Hono();

// GET /wallet
walletRoutes.get('/', requireAuth, async (c) => {
  try {
    const userId = getAuthUserId(c);
    const result = await getWalletSnapshot(userId);
    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err instanceof EconomyHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as 400 | 401 | 404 | 500);
    }
    const msg = err instanceof Error ? err.message : 'Gagal memuat saldo dompet.';
    return c.json({ ok: false, error: msg }, 500);
  }
});

// POST /wallet/convert
walletRoutes.post('/convert', requireAuth, async (c) => {
  try {
    const userId = getAuthUserId(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const diamonds = body.diamonds ?? body.amount ?? body.diamondAmount;
    const result = await convertDiamondsToCoins(userId, diamonds);
    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err instanceof EconomyHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as 400 | 401 | 404 | 500);
    }
    const msg = err instanceof Error ? err.message : 'Gagal mengonversi Berlian ke Koin.';
    return c.json({ ok: false, error: msg }, 500);
  }
});

// GET /wallet/checkin
walletRoutes.get('/checkin', requireAuth, async (c) => {
  try {
    const userId = getAuthUserId(c);
    const result = await getDailyCheckinStatus(userId);
    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err instanceof EconomyHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as 400 | 401 | 404 | 500);
    }
    const msg = err instanceof Error ? err.message : 'Gagal memuat status absen harian.';
    return c.json({ ok: false, error: msg }, 500);
  }
});

// POST /wallet/checkin
walletRoutes.post('/checkin', requireAuth, async (c) => {
  try {
    const userId = getAuthUserId(c);
    const result = await claimDailyCheckin(userId);
    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err instanceof EconomyHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as 400 | 401 | 404 | 500);
    }
    const msg = err instanceof Error ? err.message : 'Gagal mengklaim absen harian.';
    return c.json({ ok: false, error: msg }, 500);
  }
});

// POST /wallet/spend
walletRoutes.post('/spend', requireAuth, async (c) => {
  try {
    const userId = getAuthUserId(c);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const amount = body.amount ?? body.coins ?? body.cost;
    const result = await spendUserCoins(userId, amount, body.reason);
    return c.json({
      ok: true,
      ...result,
    });
  } catch (err) {
    if (err instanceof EconomyHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as 400 | 401 | 404 | 500);
    }
    const msg = err instanceof Error ? err.message : 'Gagal memotong saldo Koin.';
    return c.json({ ok: false, error: msg }, 500);
  }
});

// GET /wallet/history
walletRoutes.get('/history', requireAuth, async (c) => {
  try {
    const userId = getAuthUserId(c);
    const history = await getWalletHistory(userId);
    return c.json({
      ok: true,
      history,
    });
  } catch (err) {
    if (err instanceof EconomyHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as 400 | 401 | 404 | 500);
    }
    const msg = err instanceof Error ? err.message : 'Gagal memuat riwayat transaksi.';
    return c.json({ ok: false, error: msg }, 500);
  }
});
