import { getSupabaseAdmin } from '../lib/supabase.js';
import { getOrLoadCached, invalidateCache } from '../lib/ttlCache.js';
import { DeveloperHttpError, mapDeveloperApplicationRow } from './developerService.js';
import type { AdminDeveloperApplicationItem } from '../types/developer.js';

export interface AdminPlayerItem {
  id: string;
  username: string | null;
  full_name: string | null;
  fullName: string | null;
  email: string | null;
  isGuest: boolean;
  diamonds: number;
  coins: number;
  is_vip: boolean;
  isVip: boolean;
  is_banned: boolean;
  isBanned: boolean;
  role: string;
  created_at: string;
  createdAt: string;
  updated_at: string | null;
  updatedAt: string | null;
}

export interface AdminGameItem {
  id: string;
  title: string;
  slug: string;
  status: 'published' | 'coming_soon' | 'draft' | 'archived';
  category: string;
  sort_order: number;
  sortOrder: number;
  description: string;
  cover_url: string | null;
  coverUrl: string | null;
  created_at: string;
  createdAt: string;
  updated_at: string | null;
  updatedAt: string | null;
}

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

// ============================================================================
// MODERASI PENGAJUAN DEVELOPER
// ============================================================================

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

// ============================================================================
// MANAJEMEN PEMAIN (PROFILES VIA SERVICE_ROLE)
// ============================================================================

function toSafeNonNegInt(val: unknown, fallback = 0): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.floor(num));
}

function mapProfileRowToAdminPlayer(
  row: Record<string, unknown>,
  authInfo?: { email?: string | null; isAnonymous?: boolean }
): AdminPlayerItem {
  const id = String(row.id ?? '');
  const username = row.username ? String(row.username) : null;
  const fullNameRaw = row.full_name ?? row.display_name ?? row.name ?? null;
  const fullName = fullNameRaw ? String(fullNameRaw) : null;
  const emailRaw = row.email ?? authInfo?.email ?? null;
  const email = emailRaw ? String(emailRaw) : null;
  const isGuest =
    typeof authInfo?.isAnonymous === 'boolean'
      ? authInfo.isAnonymous
      : !email || email.trim().length === 0;
  const diamonds = toSafeNonNegInt(row.diamonds, 0);
  const coins = toSafeNonNegInt(row.coins, 0);
  const isVip = Boolean(row.is_vip);
  const isBanned = Boolean(row.is_banned);
  const role =
    typeof row.role === 'string' && row.role.trim().length > 0 ? row.role.trim() : 'user';
  const createdAt = row.created_at ? String(row.created_at) : new Date().toISOString();
  const updatedAt = row.updated_at ? String(row.updated_at) : null;

  return {
    id,
    username,
    full_name: fullName,
    fullName,
    email,
    isGuest,
    diamonds,
    coins,
    is_vip: isVip,
    isVip,
    is_banned: isBanned,
    isBanned,
    role,
    created_at: createdAt,
    createdAt,
    updated_at: updatedAt,
    updatedAt,
  };
}

export async function listPlayersForAdmin(params?: {
  search?: string;
  filter?: string;
}): Promise<{
  total: number;
  summary: {
    total: number;
    google: number;
    guest: number;
    vip: number;
    banned: number;
  };
  players: AdminPlayerItem[];
}> {
  const supabase = getSupabaseAdmin();

  const [profilesRes, authUsersRes] = await Promise.all([
    supabase
      .from('profiles')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(500),
    supabase.auth.admin.listUsers({ page: 1, perPage: 500 }).catch(() => ({
      data: { users: [] },
      error: null,
    })),
  ]);

  if (profilesRes.error) {
    throw new DeveloperHttpError(
      500,
      `Gagal memuat daftar pemain: ${profilesRes.error.message}`
    );
  }

  const authMap = new Map<string, { email: string | null; isAnonymous: boolean }>();
  const authUsers = authUsersRes?.data?.users ?? [];
  for (const u of authUsers) {
    const rawUser = u as unknown as Record<string, unknown>;
    const uid = String(rawUser.id ?? '');
    if (!uid) continue;
    const email = typeof rawUser.email === 'string' && rawUser.email ? rawUser.email : null;
    const isAnonymous =
      typeof rawUser.is_anonymous === 'boolean' ? rawUser.is_anonymous : !email;
    authMap.set(uid, { email, isAnonymous });
  }

  const rawRows = Array.isArray(profilesRes.data)
    ? (profilesRes.data as Array<Record<string, unknown>>)
    : [];

  const allPlayers = rawRows.map((row) => {
    const uid = String(row.id ?? '');
    return mapProfileRowToAdminPlayer(row, authMap.get(uid));
  });

  const summary = {
    total: allPlayers.length,
    google: allPlayers.filter((p) => !p.isGuest).length,
    guest: allPlayers.filter((p) => p.isGuest).length,
    vip: allPlayers.filter((p) => p.isVip).length,
    banned: allPlayers.filter((p) => p.isBanned).length,
  };

  const searchTerm = (params?.search || '').trim().toLowerCase();
  const filterMode = (params?.filter || 'all').trim().toLowerCase();

  const filteredPlayers = allPlayers.filter((p) => {
    if (filterMode === 'google' && p.isGuest) return false;
    if ((filterMode === 'guest' || filterMode === 'tamu') && !p.isGuest) return false;
    if (filterMode === 'vip' && !p.isVip) return false;
    if ((filterMode === 'banned' || filterMode === 'diblokir') && !p.isBanned) return false;

    if (searchTerm) {
      const hay = [p.id, p.username || '', p.fullName || '', p.email || '']
        .join(' ')
        .toLowerCase();
      if (!hay.includes(searchTerm)) return false;
    }

    return true;
  });

  return {
    total: filteredPlayers.length,
    summary,
    players: filteredPlayers,
  };
}

export async function updatePlayerForAdmin(params: {
  playerId: string;
  diamonds?: unknown;
  coins?: unknown;
  is_vip?: unknown;
  isVip?: unknown;
  is_banned?: unknown;
  isBanned?: unknown;
  username?: unknown;
  full_name?: unknown;
  fullName?: unknown;
  role?: unknown;
}): Promise<AdminPlayerItem> {
  const playerId = params.playerId.trim();
  if (!playerId) {
    throw new DeveloperHttpError(400, 'ID pemain wajib diisi.');
  }

  const updatePayload: Record<string, unknown> = {};

  if (params.diamonds !== undefined) {
    const val = Number(params.diamonds);
    if (!Number.isFinite(val) || val < 0) {
      throw new DeveloperHttpError(400, 'Jumlah Berlian tidak boleh negatif.');
    }
    updatePayload.diamonds = Math.floor(val);
  }

  if (params.coins !== undefined) {
    const val = Number(params.coins);
    if (!Number.isFinite(val) || val < 0) {
      throw new DeveloperHttpError(400, 'Jumlah Koin tidak boleh negatif.');
    }
    updatePayload.coins = Math.floor(val);
  }

  const rawVip = params.is_vip !== undefined ? params.is_vip : params.isVip;
  if (rawVip !== undefined) {
    updatePayload.is_vip = Boolean(rawVip);
  }

  const rawBanned = params.is_banned !== undefined ? params.is_banned : params.isBanned;
  if (rawBanned !== undefined) {
    updatePayload.is_banned = Boolean(rawBanned);
  }

  if (params.username !== undefined) {
    const cleanUsername = typeof params.username === 'string' ? params.username.trim() : '';
    updatePayload.username = cleanUsername || null;
  }

  const rawFullName =
    params.full_name !== undefined ? params.full_name : params.fullName;
  if (rawFullName !== undefined) {
    const cleanFullName = typeof rawFullName === 'string' ? rawFullName.trim() : '';
    updatePayload.full_name = cleanFullName || null;
  }

  if (params.role !== undefined) {
    const cleanRole =
      typeof params.role === 'string' ? params.role.trim().toLowerCase() : '';
    if (cleanRole !== 'user' && cleanRole !== 'developer' && cleanRole !== 'admin') {
      throw new DeveloperHttpError(
        400,
        'Role tidak valid. Gunakan user, developer, atau admin.'
      );
    }
    updatePayload.role = cleanRole;
  }

  if (Object.keys(updatePayload).length === 0) {
    throw new DeveloperHttpError(400, 'Tidak ada perubahan data pemain yang dikirim.');
  }

  const supabase = getSupabaseAdmin();
  const { data: updated, error } = await supabase
    .from('profiles')
    .update(updatePayload)
    .eq('id', playerId)
    .select('*')
    .maybeSingle();

  if (error) {
    throw new DeveloperHttpError(
      500,
      `Gagal memperbarui data pemain: ${error.message}`
    );
  }

  if (!updated) {
    throw new DeveloperHttpError(404, 'Data pemain tidak ditemukan.');
  }

  // Invalidasi cache sesi & status ban/admin agar perubahan berlaku instan
  invalidateCache('auth:session:');
  invalidateCache('admin:check:');

  return mapProfileRowToAdminPlayer(updated as Record<string, unknown>);
}

export async function deletePlayerForAdmin(params: {
  playerId: string;
  currentAdminUserId: string;
}): Promise<{ deletedId: string }> {
  const playerId = params.playerId.trim();
  if (!playerId) {
    throw new DeveloperHttpError(400, 'ID pemain wajib diisi.');
  }

  if (playerId === params.currentAdminUserId) {
    throw new DeveloperHttpError(
      400,
      'Tidak dapat menghapus akun Admin yang sedang Anda gunakan.'
    );
  }

  const supabase = getSupabaseAdmin();

  // Cek apakah target adalah akun admin aktif
  const targetIsAdmin = await isAdminUser(null, playerId);
  if (targetIsAdmin) {
    throw new DeveloperHttpError(
      400,
      'Akun yang terdaftar sebagai Admin aktif tidak dapat dihapus.'
    );
  }

  const { error: profileDelError } = await supabase
    .from('profiles')
    .delete()
    .eq('id', playerId);

  if (profileDelError) {
    throw new DeveloperHttpError(
      500,
      `Gagal menghapus profil pemain: ${profileDelError.message}`
    );
  }

  // Hapus akun di Supabase Auth (abaikan jika user auth sudah tidak ada)
  await supabase.auth.admin.deleteUser(playerId).catch(() => null);

  invalidateCache('auth:session:');
  invalidateCache('admin:check:');

  return { deletedId: playerId };
}

// ============================================================================
// MANAJEMEN GAME KATALOG (GAMES VIA SERVICE_ROLE)
// ============================================================================

interface GamesColumnSchema {
  sortCol: 'sort_order' | 'order_index' | 'display_order' | null;
  coverCol: 'cover_url' | 'thumbnail_url' | 'image_url' | null;
  hasStatusCol: boolean;
  hasIsPublishedCol: boolean;
  hasCategoryCol: boolean;
  hasDescriptionCol: boolean;
}

async function detectGamesSchema(): Promise<GamesColumnSchema> {
  return getOrLoadCached<GamesColumnSchema>('admin:games:schema', 300_000, async () => {
    const supabase = getSupabaseAdmin();
    const { data } = await supabase.from('games').select('*').limit(1);
    const sample =
      Array.isArray(data) && data.length > 0
        ? (data[0] as Record<string, unknown>)
        : null;

    if (!sample) {
      return {
        sortCol: 'sort_order',
        coverCol: 'cover_url',
        hasStatusCol: true,
        hasIsPublishedCol: false,
        hasCategoryCol: true,
        hasDescriptionCol: true,
      };
    }

    const keys = new Set(Object.keys(sample));
    const sortCol = keys.has('sort_order')
      ? 'sort_order'
      : keys.has('order_index')
        ? 'order_index'
        : keys.has('display_order')
          ? 'display_order'
          : null;

    const coverCol = keys.has('cover_url')
      ? 'cover_url'
      : keys.has('thumbnail_url')
        ? 'thumbnail_url'
        : keys.has('image_url')
          ? 'image_url'
          : null;

    return {
      sortCol,
      coverCol,
      hasStatusCol: keys.has('status'),
      hasIsPublishedCol: keys.has('is_published'),
      hasCategoryCol: keys.has('category'),
      hasDescriptionCol: keys.has('description'),
    };
  });
}

function normalizeGameStatus(
  rawStatus?: unknown,
  rawIsPublished?: unknown
): 'published' | 'coming_soon' | 'draft' | 'archived' {
  const s = typeof rawStatus === 'string' ? rawStatus.trim().toLowerCase() : '';
  if (s === 'published' || s === 'rilis' || s === 'active') return 'published';
  if (s === 'coming_soon' || s === 'segera' || s === 'soon') return 'coming_soon';
  if (s === 'draft') return 'draft';
  if (s === 'archived') return 'archived';
  if (typeof rawIsPublished === 'boolean') {
    return rawIsPublished ? 'published' : 'coming_soon';
  }
  return 'coming_soon';
}

function sanitizeGameSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function mapGameRowToAdminItem(row: Record<string, unknown>): AdminGameItem {
  const id = String(row.id ?? '');
  const title = String(row.title ?? '');
  const slug = String(row.slug ?? '');
  const status = normalizeGameStatus(row.status, row.is_published);
  const category =
    typeof row.category === 'string' && row.category.trim().length > 0
      ? row.category.trim()
      : 'Simulasi Bisnis';
  const rawSort = row.sort_order ?? row.order_index ?? row.display_order ?? 0;
  const sortOrder = Number.isFinite(Number(rawSort)) ? Math.floor(Number(rawSort)) : 0;
  const description = typeof row.description === 'string' ? row.description : '';
  const rawCover = row.cover_url ?? row.thumbnail_url ?? row.image_url ?? null;
  const coverUrl = rawCover ? String(rawCover) : null;
  const createdAt = row.created_at ? String(row.created_at) : new Date().toISOString();
  const updatedAt = row.updated_at ? String(row.updated_at) : null;

  return {
    id,
    title,
    slug,
    status,
    category,
    sort_order: sortOrder,
    sortOrder,
    description,
    cover_url: coverUrl,
    coverUrl,
    created_at: createdAt,
    createdAt,
    updated_at: updatedAt,
    updatedAt,
  };
}

export async function listGamesForAdmin(): Promise<{
  total: number;
  games: AdminGameItem[];
}> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('games')
    .select('*')
    .order('created_at', { ascending: true });

  if (error) {
    throw new DeveloperHttpError(
      500,
      `Gagal memuat daftar katalog game: ${error.message}`
    );
  }

  const rows = Array.isArray(data) ? (data as Array<Record<string, unknown>>) : [];
  const games = rows
    .map(mapGameRowToAdminItem)
    .sort((a, b) => a.sortOrder - b.sortOrder);

  return {
    total: games.length,
    games,
  };
}

export async function createGameForAdmin(input: {
  title?: unknown;
  slug?: unknown;
  status?: unknown;
  category?: unknown;
  sortOrder?: unknown;
  sort_order?: unknown;
  description?: unknown;
  coverUrl?: unknown;
  cover_url?: unknown;
}): Promise<AdminGameItem> {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (title.length < 2 || title.length > 100) {
    throw new DeveloperHttpError(
      400,
      'Judul game wajib diisi antara 2 hingga 100 karakter.'
    );
  }

  const rawSlug = typeof input.slug === 'string' && input.slug.trim() ? input.slug : title;
  const slug = sanitizeGameSlug(rawSlug);
  if (!slug) {
    throw new DeveloperHttpError(400, 'Slug game tidak valid.');
  }

  const status = normalizeGameStatus(input.status);
  const category =
    typeof input.category === 'string' && input.category.trim()
      ? input.category.trim().slice(0, 60)
      : 'Simulasi Bisnis';
  const rawSort = input.sort_order !== undefined ? input.sort_order : input.sortOrder;
  const sortOrder = Number.isFinite(Number(rawSort)) ? Math.floor(Number(rawSort)) : 0;
  const description =
    typeof input.description === 'string' ? input.description.trim().slice(0, 1000) : '';
  const rawCover = input.cover_url !== undefined ? input.cover_url : input.coverUrl;
  const coverUrl =
    typeof rawCover === 'string' && rawCover.trim().length > 0 ? rawCover.trim() : null;

  const schema = await detectGamesSchema();
  const insertPayload: Record<string, unknown> = {
    title,
    slug,
  };

  if (schema.hasStatusCol) {
    insertPayload.status = status;
  }
  if (schema.hasIsPublishedCol) {
    insertPayload.is_published = status === 'published';
  }
  if (schema.hasCategoryCol) {
    insertPayload.category = category;
  }
  if (schema.sortCol) {
    insertPayload[schema.sortCol] = sortOrder;
  }
  if (schema.hasDescriptionCol) {
    insertPayload.description = description;
  }
  if (schema.coverCol && coverUrl !== null) {
    insertPayload[schema.coverCol] = coverUrl;
  }

  const supabase = getSupabaseAdmin();
  const { data: created, error } = await supabase
    .from('games')
    .insert(insertPayload)
    .select('*')
    .single();

  if (error || !created) {
    throw new DeveloperHttpError(
      500,
      `Gagal menyimpan game baru: ${error?.message || 'unknown error'}`
    );
  }

  return mapGameRowToAdminItem(created as Record<string, unknown>);
}

export async function updateGameForAdmin(
  gameId: string,
  input: {
    title?: unknown;
    slug?: unknown;
    status?: unknown;
    category?: unknown;
    sortOrder?: unknown;
    sort_order?: unknown;
    description?: unknown;
    coverUrl?: unknown;
    cover_url?: unknown;
  }
): Promise<AdminGameItem> {
  const cleanId = gameId.trim();
  if (!cleanId) {
    throw new DeveloperHttpError(400, 'ID game wajib diisi.');
  }

  const schema = await detectGamesSchema();
  const updatePayload: Record<string, unknown> = {};

  if (input.title !== undefined) {
    const title = typeof input.title === 'string' ? input.title.trim() : '';
    if (title.length < 2 || title.length > 100) {
      throw new DeveloperHttpError(
        400,
        'Judul game wajib diisi antara 2 hingga 100 karakter.'
      );
    }
    updatePayload.title = title;
  }

  if (input.slug !== undefined) {
    const slug = typeof input.slug === 'string' ? sanitizeGameSlug(input.slug) : '';
    if (!slug) {
      throw new DeveloperHttpError(400, 'Slug game tidak valid.');
    }
    updatePayload.slug = slug;
  }

  if (input.status !== undefined) {
    const status = normalizeGameStatus(input.status);
    if (schema.hasStatusCol) {
      updatePayload.status = status;
    }
    if (schema.hasIsPublishedCol) {
      updatePayload.is_published = status === 'published';
    }
  }

  if (input.category !== undefined && schema.hasCategoryCol) {
    const category = typeof input.category === 'string' ? input.category.trim() : '';
    updatePayload.category = category.slice(0, 60) || 'Simulasi Bisnis';
  }

  const rawSort = input.sort_order !== undefined ? input.sort_order : input.sortOrder;
  if (rawSort !== undefined && schema.sortCol) {
    updatePayload[schema.sortCol] = Number.isFinite(Number(rawSort))
      ? Math.floor(Number(rawSort))
      : 0;
  }

  if (input.description !== undefined && schema.hasDescriptionCol) {
    updatePayload.description =
      typeof input.description === 'string' ? input.description.trim().slice(0, 1000) : '';
  }

  const rawCover = input.cover_url !== undefined ? input.cover_url : input.coverUrl;
  if (rawCover !== undefined && schema.coverCol) {
    updatePayload[schema.coverCol] =
      typeof rawCover === 'string' && rawCover.trim().length > 0 ? rawCover.trim() : null;
  }

  if (Object.keys(updatePayload).length === 0) {
    throw new DeveloperHttpError(400, 'Tidak ada perubahan data game yang dikirim.');
  }

  const supabase = getSupabaseAdmin();
  const { data: updated, error } = await supabase
    .from('games')
    .update(updatePayload)
    .eq('id', cleanId)
    .select('*')
    .maybeSingle();

  if (error) {
    throw new DeveloperHttpError(
      500,
      `Gagal memperbarui data game: ${error.message}`
    );
  }

  if (!updated) {
    throw new DeveloperHttpError(404, 'Data game tidak ditemukan.');
  }

  return mapGameRowToAdminItem(updated as Record<string, unknown>);
}

export async function deleteGameForAdmin(gameId: string): Promise<{ deletedId: string }> {
  const cleanId = gameId.trim();
  if (!cleanId) {
    throw new DeveloperHttpError(400, 'ID game wajib diisi.');
  }

  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from('games').delete().eq('id', cleanId);

  if (error) {
    throw new DeveloperHttpError(
      500,
      `Gagal menghapus game dari katalog: ${error.message}`
    );
  }

  return { deletedId: cleanId };
}

export async function createGameCoverSignedUploadUrl(input: {
  fileName: string;
  contentType?: string;
  fileSize?: number;
  gameSlug?: string;
}) {
  const baseName = (input.fileName || '').split(/[\\/]/).pop() || '';
  const safeFileName = baseName
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);

  if (!safeFileName) {
    throw new DeveloperHttpError(400, 'Nama file cover wajib diisi.');
  }

  const lower = safeFileName.toLowerCase();
  const validExt = ['.png', '.jpg', '.jpeg', '.webp'].some((ext) => lower.endsWith(ext));
  if (!validExt) {
    throw new DeveloperHttpError(
      400,
      'Format cover wajib .png, .jpg, .jpeg, atau .webp'
    );
  }

  if (
    typeof input.fileSize === 'number' &&
    Number.isFinite(input.fileSize) &&
    (input.fileSize <= 0 || input.fileSize > 10 * 1024 * 1024)
  ) {
    throw new DeveloperHttpError(400, 'Ukuran file cover maksimal 10 MB.');
  }

  const slug = sanitizeGameSlug(input.gameSlug || 'catalog') || 'catalog';
  const storagePath = `game-covers/${slug}/${Date.now()}-${safeFileName}`;

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.storage
    .from('game-assets')
    .createSignedUploadUrl(storagePath);

  if (error || !data?.signedUrl || !data?.token) {
    throw new DeveloperHttpError(
      500,
      `Gagal membuat Signed Upload URL cover game: ${error?.message || 'unknown error'}`
    );
  }

  const { data: publicData } = supabase.storage
    .from('game-assets')
    .getPublicUrl(storagePath);

  return {
    bucket: 'game-assets',
    path: storagePath,
    token: data.token,
    signedUrl: data.signedUrl,
    publicUrl: publicData.publicUrl,
    method: 'PUT' as const,
    expiresIn: 3600,
  };
}
