import crypto from 'node:crypto';
import type { User } from '@supabase/supabase-js';
import type { Context, Next } from 'hono';
import { getSupabaseAdmin } from '../lib/supabase.js';
import { getCached, setCached } from '../lib/ttlCache.js';
import type { AppEnv } from '../types/hono.js';

interface VerifiedSessionCache {
  user: User;
  isBanned: boolean;
}

function verifySupabaseJwtLocally(token: string): User | null {
  const jwtSecret = (process.env.SUPABASE_JWT_SECRET || '').trim();
  if (!jwtSecret) return null;

  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, signatureB64] = parts;

    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg?: string;
    };
    if (header.alg !== 'HS256') return null;

    const expectedSig = crypto
      .createHmac('sha256', jwtSecret)
      .update(`${headerB64}.${payloadB64}`)
      .digest();
    const actualSig = Buffer.from(signatureB64, 'base64url');

    if (
      expectedSig.length !== actualSig.length ||
      !crypto.timingSafeEqual(expectedSig, actualSig)
    ) {
      return null;
    }

    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      sub?: string;
      email?: string;
      role?: string;
      aud?: string;
      exp?: number;
      app_metadata?: Record<string, unknown>;
      user_metadata?: Record<string, unknown>;
    };

    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.sub || (typeof payload.exp === 'number' && payload.exp <= nowSec)) {
      return null;
    }

    return {
      id: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : undefined,
      role: typeof payload.role === 'string' ? payload.role : 'authenticated',
      aud: typeof payload.aud === 'string' ? payload.aud : 'authenticated',
      app_metadata:
        payload.app_metadata && typeof payload.app_metadata === 'object'
          ? payload.app_metadata
          : {},
      user_metadata:
        payload.user_metadata && typeof payload.user_metadata === 'object'
          ? payload.user_metadata
          : {},
      created_at: '',
    };
  } catch {
    return null;
  }
}

function getTokenCacheKey(token: string): string {
  const hash = crypto.createHash('sha256').update(token).digest('hex').slice(0, 24);
  return `auth:session:${hash}`;
}

async function resolveUserAndBanStatus(token: string): Promise<VerifiedSessionCache | null> {
  const cacheKey = getTokenCacheKey(token);
  const cached = getCached<VerifiedSessionCache>(cacheKey);
  if (cached) {
    return cached;
  }

  const supabase = getSupabaseAdmin();
  const localUser = verifySupabaseJwtLocally(token);

  if (localUser) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('is_banned')
      .eq('id', localUser.id)
      .maybeSingle();

    const sessionData: VerifiedSessionCache = {
      user: localUser,
      isBanned: Boolean(profile?.is_banned),
    };
    return setCached(cacheKey, sessionData, 300_000);
  }

  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user?.id) {
    return null;
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('is_banned')
    .eq('id', data.user.id)
    .maybeSingle();

  const sessionData: VerifiedSessionCache = {
    user: data.user,
    isBanned: Boolean(profile?.is_banned),
  };

  return setCached(cacheKey, sessionData, 300_000);
}

function extractBearerToken(c: Context<AppEnv>): string | null {
  const authHeader = c.req.header('Authorization') || c.req.header('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token.length > 10 ? token : null;
}

export async function requireAuth(c: Context<AppEnv>, next: Next) {
  const token = extractBearerToken(c);
  if (!token) {
    return c.json({ ok: false, error: 'Sesi login tidak ditemukan. Silakan login ulang.' }, 401);
  }

  const session = await resolveUserAndBanStatus(token);
  if (!session) {
    return c.json({ ok: false, error: 'Token sesi tidak valid atau telah kedaluwarsa.' }, 401);
  }

  if (session.isBanned) {
    return c.json({ ok: false, error: 'Akun Anda sedang diblokir.' }, 403);
  }

  c.set('user', session.user);
  await next();
}

export async function optionalAuth(c: Context<AppEnv>, next: Next) {
  const token = extractBearerToken(c);
  if (!token) {
    c.set('user', null as unknown as User);
    await next();
    return;
  }

  const session = await resolveUserAndBanStatus(token);
  if (session && !session.isBanned) {
    c.set('user', session.user);
  } else {
    c.set('user', null as unknown as User);
  }
  await next();
}
