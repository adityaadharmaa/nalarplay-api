import { Hono } from 'hono';

export const healthRoutes = new Hono();

healthRoutes.get('/', (c) => {
  return c.json({
    ok: true,
    service: 'nalarplay-api',
    domain: 'api.nalarplay.tech',
    midtransMode: process.env.MIDTRANS_IS_PRODUCTION === 'true' ? 'production' : 'sandbox',
    timestamp: new Date().toISOString(),
  });
});
