import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let cachedAdminClient: SupabaseClient | null = null;

function decodeJwtRole(token: string): string | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(payloadJson) as { role?: unknown };
    return typeof payload.role === 'string' ? payload.role : null;
  } catch {
    return null;
  }
}

export function getSupabaseAdmin(): SupabaseClient {
  if (cachedAdminClient) {
    return cachedAdminClient;
  }

  const supabaseUrl = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (!supabaseUrl) {
    throw new Error('Konfigurasi server error: SUPABASE_URL belum diset');
  }

  if (!serviceRoleKey) {
    throw new Error(
      'Konfigurasi server error: SUPABASE_SERVICE_ROLE_KEY wajib diset (jangan gunakan ANON_KEY)'
    );
  }

  const jwtRole = decodeJwtRole(serviceRoleKey);
  if (jwtRole && jwtRole !== 'service_role') {
    throw new Error(
      `Konfigurasi server error: SUPABASE_SERVICE_ROLE_KEY memiliki role "${jwtRole}", wajib menggunakan key "service_role"`
    );
  }

  cachedAdminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
    global: {
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
      },
    },
  });

  return cachedAdminClient;
}
