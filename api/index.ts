// api/index.ts — Handler Vercel Serverless
import { handle } from 'hono/vercel';
import { app } from '../src/app.js';

// src/index.ts (Hono)
app.get('/robots.txt', (c) => {
  c.header('Content-Type', 'text/plain; charset=utf-8');
  c.header('Cache-Control', 'public, max-age=86400, s-maxage=86400');
  return c.text('User-agent: *\nDisallow: /\n');
});

app.get('/favicon.ico', (c) => {
  c.header('Cache-Control', 'public, max-age=86400, s-maxage=86400');
  return c.body(null, 204);
});


export const GET = handle(app);
export const POST = handle(app);
export const PUT = handle(app);
export const PATCH = handle(app);
export const DELETE = handle(app);
export const OPTIONS = handle(app);

