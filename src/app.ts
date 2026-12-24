import { Hono } from 'hono';
import juraganIspRoutes from './routes/juraganIsp.js';
import { logger } from 'hono/logger';
import { corsMiddleware } from './middleware/cors.js';
import { healthRoutes } from './routes/health.js';
import { webhookRoutes } from './routes/webhooks.js';
import { topupRoutes } from './routes/topup.js';
import { walletRoutes } from './routes/wallet.js';
import { missionRoutes } from './routes/missions.js';
import { gameRoutes } from './routes/games.js';
import { profileRoutes } from './routes/profile.js';
import { donationRoutes } from './routes/donation.js';
import { developerRoutes } from './routes/developer.js';
import { adminRoutes } from './routes/admin.js';
import { leaderboardRoutes } from './routes/leaderboard.js';
import { communityRoutes } from './routes/community.js';
import { dmRoutes } from './routes/dm.js';

export const app = new Hono();

app.use('*', logger());
app.use('*', corsMiddleware);

app.get('/', (c) => {
  return c.json({
    ok: true,
    name: 'NalarPlay API',
    version: '1.0.0',
  });
});

app.get('/robots.txt', (c) => {
  c.header('Content-Type', 'text/plain; charset=utf-8');
  c.header('Cache-Control', 'public, max-age=86400, s-maxage=86400');
  return c.text('User-agent: *\nDisallow: /\n');
});

app.get('/favicon.ico', (c) => {
  c.header('Cache-Control', 'public, max-age=86400, s-maxage=86400');
  return c.body(null, 204);
});

app.route('/health', healthRoutes);
app.route('/webhooks', webhookRoutes);
app.route('/topup', topupRoutes);
app.route('/wallet', walletRoutes);
app.route('/missions', missionRoutes);
app.route('/games', gameRoutes);
app.route('/games/juragan-isp', juraganIspRoutes);
app.route('/profile', profileRoutes);
app.route('/donation', donationRoutes);
app.route('/developer', developerRoutes);
app.route('/admin', adminRoutes);
app.route('/leaderboard', leaderboardRoutes);
app.route('/community', communityRoutes);
app.route('/dm', dmRoutes);

app.notFound((c) => {
  return c.json({ ok: false, error: 'Endpoint tidak ditemukan' }, 404);
});

app.onError((err, c) => {
  console.error('[NalarPlay API Error]', err);
  return c.json(
    {
      ok: false,
      error: err instanceof Error ? err.message : 'Internal Server Error',
    },
    500
  );
});
