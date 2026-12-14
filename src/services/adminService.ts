import { getSupabaseAdmin } from '../lib/supabase.js';
import { getOrLoadCached, invalidateCache } from '../lib/ttlCache.js';
import { DeveloperHttpError, mapDeveloperApplicationRow } from './developerService.js';
import type { AdminDeveloperApplicationItem } from '../types/developer.js';

async function checkAdminEmailInDb(normalizedEmail: string): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('admin_users')
    .select('email, is_active')
    .eq('email', normalizedEmail)
    .eq('is_active', true)
    .maybeSingle();

  if (error || !data) {
    return false;
  }

  return (
    typeof data.email === 'string' &&
    data.email.trim().toLowerCase() === normalizedEmail &&
    data.is_active === true
  );
}

export async function isAdminUser(
  email?: string | null,
  fallbackUserId?: string | null
): Promise<boolean> {
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';

  if (cleanEmail) {
    return getOrLoadCached<boolean>(`admin:check:email:${cleanEmail}`, 60_000, () =>
      checkAdminEmailInDb(cleanEmail)
    );
  }

  const cleanUserId = typeof fallbackUserId === 'string' ? fallbackUserId.trim() : '';
  if (!cleanUserId) {
    return false;
  }

  // Fallback jika klaim email kosong pada JWT: resolusi email dari profiles / Auth lalu cocokkan ke admin_users
  return getOrLoadCached<boolean>(`admin:check:uid:${cleanUserId}`, 60_000, async () => {
    const supabase = getSupabaseAdmin();
    const { data: prof } = await supabase
      .from('profiles')
      .select('email')
      .eq('id', cleanUserId)
      .maybeSingle();

    let resolvedEmail = typeof prof?.email === 'string' ? prof.email.trim().toLowerCase() : '';

    if (!resolvedEmail) {
      const { data: authData } = await supabase.auth.admin.getUserById(cleanUserId);
      resolvedEmail =
        typeof authData?.user?.email === 'string'
          ? authData.user.email.trim().toLowerCase()
          : '';
    }

    if (!resolvedEmail) {
      return false;
    }

    return checkAdminEmailInDb(resolvedEmail);
  });
}

export async function listDeveloperApplicationsForAdmin(rawStatus?: string): Promise<{
  status: 'pending' | 'approved' | 'rejected' | 'all';
  total: number;
  applications: AdminDeveloperApplicationItem[];
}> {
  const normalized = (rawStatus || 'all').trim().toLowerCase();
  if (
    normalized !== 'pending' &&
    normalized !== 'approved' &&
    normalized !== 'rejected' &&
    normalized !== 'all'
  ) {
    throw new DeveloperHttpError(
      400,
      'Parameter status tidak valid. Gunakan pending, approved, rejected, atau all.'
    );
  }

  const supabase = getSupabaseAdmin();
  let query = supabase
    .from('developer_applications')
    .select('*')
    .order('created_at', { ascending: false });

  if (normalized !== 'all') {
    query = query.eq('status', normalized);
  }

  const { data: rows, error } = await query;
  if (error) {
    throw new DeveloperHttpError(
      500,
      `Gagal mengambil daftar pengajuan developer: ${error.message}`
    );
  }

  const appRows = Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
  const userIds = Array.from(
    new Set(appRows.map((r) => String(r.user_id ?? '')).filter(Boolean))
  );

  const profileMap = new Map<
    string,
    { username: string | null; fullName: string | null; email: string | null }
  >();

  if (userIds.length > 0) {
    const { data: profiles } = await supabase
      .from('profiles')
      .select('*')
      .in('id', userIds);

    if (Array.isArray(profiles)) {
      for (const p of profiles as Array<Record<string, unknown>>) {
        const uid = String(p.id ?? '');
        if (!uid) continue;
        const username = p.username ? String(p.username) : null;
        const fullNameRaw = p.full_name ?? p.display_name ?? p.name ?? null;
        const fullName = fullNameRaw ? String(fullNameRaw) : null;
        const email = p.email ? String(p.email) : null;
        profileMap.set(uid, { username, fullName, email });
      }
    }

    const missingEmailIds = userIds.filter((uid) => !profileMap.get(uid)?.email).slice(0, 50);
    if (missingEmailIds.length > 0) {
      await Promise.all(
        missingEmailIds.map(async (uid) => {
          try {
            const { data: authRes } = await supabase.auth.admin.getUserById(uid);
            const authEmail = authRes?.user?.email ?? null;
            if (authEmail) {
              const existing = profileMap.get(uid) ?? {
                username: null,
                fullName: null,
                email: null,
              };
              profileMap.set(uid, { ...existing, email: authEmail });
            }
          } catch {
            // Abaikan jika auth admin lookup gagal
          }
        })
      );
    }
  }

  const applications: AdminDeveloperApplicationItem[] = appRows.map((row) => {
    const base = mapDeveloperApplicationRow(row);
    const prof = profileMap.get(base.userId) ?? {
      username: null,
      fullName: null,
      email: null,
    };

    return {
      ...base,
      username: prof.username,
      full_name: prof.fullName,
      fullName: prof.fullName,
      email: prof.email,
      applicant: {
        id: base.userId,
        username: prof.username,
        fullName: prof.fullName,
        email: prof.email,
      },
    };
  });

  return {
    status: normalized,
    total: applications.length,
    applications,
  };
}

export async function reviewDeveloperApplication(params: {
  applicationId: string;
  adminUserId: string;
  action: 'approve' | 'reject';
  adminNote?: string;
}) {
  const applicationId = params.applicationId.trim();
  if (!applicationId) {
    throw new DeveloperHttpError(400, 'ID pengajuan developer wajib diisi.');
  }

  if (params.action !== 'approve' && params.action !== 'reject') {
    throw new DeveloperHttpError(
      400,
      'Field action wajib bernilai "approve" atau "reject".'
    );
  }

  const cleanNote = (params.adminNote || '').trim();
  if (params.action === 'reject' && !cleanNote) {
    throw new DeveloperHttpError(
      400,
      'Catatan penolakan (adminNote) wajib diisi saat menolak pengajuan.'
    );
  }

  const supabase = getSupabaseAdmin();
  const { data: existing, error: fetchError } = await supabase
    .from('developer_applications')
    .select('*')
    .eq('id', applicationId)
    .maybeSingle();

  if (fetchError) {
    throw new DeveloperHttpError(
      500,
      `Gagal membaca data pengajuan developer: ${fetchError.message}`
    );
  }

  if (!existing) {
    throw new DeveloperHttpError(404, 'Data pengajuan developer tidak ditemukan.');
  }

  const nextStatus = params.action === 'approve' ? 'approved' : 'rejected';
  const nowIso = new Date().toISOString();

  const { data: updatedRow, error: updateError } = await supabase
    .from('developer_applications')
    .update({
      status: nextStatus,
      reviewed_by: params.adminUserId,
      reviewed_at: nowIso,
      admin_note: cleanNote || null,
    })
    .eq('id', applicationId)
    .select('*')
    .single();

  if (updateError || !updatedRow) {
    throw new DeveloperHttpError(
      500,
      `Gagal memperbarui status pengajuan developer: ${updateError?.message || 'unknown error'}`
    );
  }

  const applicantUserId = String((existing as Record<string, unknown>).user_id ?? '');

  if (params.action === 'approve' && applicantUserId) {
    const { error: roleError } = await supabase
      .from('profiles')
      .update({ role: 'developer' })
      .eq('id', applicantUserId);

    if (roleError) {
      throw new DeveloperHttpError(
        500,
        `Pengajuan disetujui tetapi gagal mengubah profiles.role menjadi developer: ${roleError.message}`
      );
    }
  }

  invalidateCache('admin:check:');
  return {
    action: params.action,
    application: mapDeveloperApplicationRow(updatedRow as Record<string, unknown>),
  };
}
