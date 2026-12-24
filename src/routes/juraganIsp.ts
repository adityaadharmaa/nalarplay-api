import { Hono } from 'hono';
import { requireAuth } from '../middleware/auth.js';
import { getSupabaseAdmin } from '../lib/supabase.js';

const juraganIspRoutes = new Hono();

const ISP_PERK_CATALOG: Record<string, { currency: 'coin' | 'diamond'; cost: number }> = {
  express_restock: { currency: 'coin', cost: 150 },
  freelance_tech_24h: { currency: 'coin', cost: 200 },
  viral_campaign: { currency: 'coin', cost: 120 },
  fleet_livery_pack: { currency: 'coin', cost: 300 },
  vip_noc_pass_30d: { currency: 'diamond', cost: 50 },
  instant_hdpe_permit: { currency: 'diamond', cost: 20 },
  olt_100g_upgrade: { currency: 'diamond', cost: 35 },
  bgp_rescue_token: { currency: 'diamond', cost: 15 },
};

juraganIspRoutes.post('/purchase-perk', requireAuth, async (c) => {
  const user = c.get('user');
  if (!user?.id) {
    return c.json({ ok: false, error: 'Sesi tidak valid' }, 401);
  }

  const body: { itemId?: string } = await c.req.json<{ itemId?: string }>().catch(() => ({}));
  const itemId = String(body.itemId ?? '').trim();
  const spec = ISP_PERK_CATALOG[itemId];

  if (!spec) {
    return c.json({ ok: false, error: 'Item tidak tersedia di katalog' }, 400);
  }

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.rpc('purchase_juragan_isp_perk', {
    p_user_id: user.id,
    p_item_id: itemId,
    p_currency: spec.currency,
    p_cost: spec.cost,
  });

  if (error) {
    return c.json({ ok: false, error: error.message || 'Gagal memproses transaksi' }, 400);
  }

  return c.json({
    ok: true,
    itemId,
    wallet: {
      coins: Number((data as { coins?: number })?.coins ?? 0),
      diamonds: Number((data as { diamonds?: number })?.diamonds ?? 0),
    },
  });
});

export default juraganIspRoutes;
