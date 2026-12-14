import { cors } from 'hono/cors';

const EXACT_ALLOWED_ORIGINS = new Set<string>([
  'https://nalarplay.tech',
  'https://www.nalarplay.tech',
  'https://admin.nalarplay.tech',
  'https://developer.nalarplay.tech',
  'https://nalarplay.vercel.app',
]);

const NALARPLAY_SUBDOMAIN_REGEX = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.nalarplay\.tech$/i;

function getExtraEnvOrigins(): Set<string> {
  const raw = (process.env.CORS_ALLOWED_ORIGINS || process.env.CORS_ORIGINS || '').trim();
  if (!raw) return new Set<string>();
  return new Set(
    raw
      .split(',')
      .map((item) => item.trim().replace(/\/+$/, ''))
      .filter(Boolean)
  );
}

export function isAllowedOrigin(origin?: string | null): boolean {
  if (!origin) return false;
  const normalized = origin.trim().replace(/\/+$/, '');
  if (!normalized) return false;

  if (EXACT_ALLOWED_ORIGINS.has(normalized)) {
    return true;
  }

  if (NALARPLAY_SUBDOMAIN_REGEX.test(normalized)) {
    return true;
  }

  if (getExtraEnvOrigins().has(normalized)) {
    return true;
  }

  if (
    process.env.NODE_ENV !== 'production' &&
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized)
  ) {
    return true;
  }

  return false;
}

export const corsMiddleware = cors({
  origin: (origin) => {
    if (!origin) return 'https://nalarplay.tech';
    return isAllowedOrigin(origin) ? origin : null;
  },
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Authorization', 'Content-Type', 'X-Requested-With', 'Accept', 'Origin'],
  exposeHeaders: ['Content-Length', 'X-Request-Id'],
  maxAge: 86400,
  credentials: true,
});

export function createAppCors() {
  return corsMiddleware;
}

export default corsMiddleware;
