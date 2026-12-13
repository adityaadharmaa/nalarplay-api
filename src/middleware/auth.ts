import { createMiddleware } from 'hono/factory';
import { getSupabaseAdmin } from '../lib/supabase.js';
import type { AppEnv } from '../types/hono.js';

function extractBearerToken(authHeader?: string): string | null {
  if (!authHeader) return null;
  const [scheme, token] = authHeader.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token?.trim()) {
    return null;
  }
  return token.trim();
}

export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const token = extractBearerToken(c.req.header('Authorization'));
  if (!token) {
    return c.json({ ok: false, error: 'Token autentikasi tidak ditemukan' }, 401);
  }

  const supabase = getSupabaseAdmin();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser(token);

  if (error || !user) {
    return c.json({ ok: false, error: 'Sesi tidak valid atau telah kedaluwarsa' }, 401);
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('is_banned')
    .eq('id', user.id)
    .maybeSingle();

  if (profile?.is_banned) {
    return c.json({ ok: false, error: 'Akun Anda sedang diblokir' }, 403);
  }

  c.set('user', user);
  await next();
});

export const optionalAuth = createMiddleware<AppEnv>(async (c, next) => {
  const token = extractBearerToken(c.req.header('Authorization'));
  if (!token) {
    c.set('optionalUser', null);
    await next();
    return;
  }

  const supabase = getSupabaseAdmin();
  const {
    data: { user },
  } = await supabase.auth.getUser(token);

  c.set('optionalUser', user ?? null);
  await next();
});
