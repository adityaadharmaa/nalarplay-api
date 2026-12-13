import { cors } from 'hono/cors';

const DEFAULT_ORIGINS = [
  'https://nalarplay.tech',
  'https://www.nalarplay.tech',
  'https://nalarplay.vercel.app',
];

export function createAppCors() {
  const envOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  const allowList = new Set<string>([...DEFAULT_ORIGINS, ...envOrigins]);

  if (process.env.NODE_ENV !== 'production') {
    allowList.add('http://localhost:3000');
    allowList.add('http://127.0.0.1:3000');
  }

  return cors({
    origin: (origin) => {
      if (!origin) return 'https://nalarplay.tech';
      return allowList.has(origin) ? origin : '';
    },
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
    exposeHeaders: ['Content-Length'],
    maxAge: 86400,
    credentials: true,
  });
}

