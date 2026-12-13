// src/dev.ts — Local dev server (opsional untuk tes di Termux)
import { serve } from '@hono/node-server';
import { app } from './app.js';

const port = Number(process.env.PORT || 8787);
console.log(`NalarPlay API running locally on http://localhost:${port}`);

serve({
  fetch: app.fetch,
  port,
});

