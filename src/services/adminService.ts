import { getSupabaseAdmin } from '../lib/supabase.js';
import { invalidateCache } from '../lib/ttlCache.js';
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

// ============================================================================
// IN-MEMORY TTL CACHES & IN-FLIGHT DEDUPLICATION
// ============================================================================

const ADMIN_STATUS_TTL_MS = 5 * 60 * 1000; // 5 menit
const PLAYERS_LIST_TTL_MS = 20 * 1000; // 20 detik
const GAMES_LIST_TTL_MS = 25 * 1000; // 25 detik
const DEV_APPS_LIST_TTL_MS = 20 * 1000; // 20 detik
const GAMES_SCHEMA_TTL_MS = 10 * 60 * 1000; // 10 menit

interface TimedEntry<T> {
  value: T;
  expiresAt: number;
}

const adminEmailCache = new Map<string, TimedEntry<boolean>>();
const adminEmailInFlight = new Map<string, Promise<boolean>>();

let playersBaseCache: TimedEntry<{
  summary: {
    total: number;
    google: number;
    guest: number;
    vip: number;
    banned: number;
  };
  players: AdminPlayerItem[];
}> | null = null;
let playersBaseInFlight: Promise<{
  summary: {
    total: number;
    google: number;
    guest: number;
    vip: number;
    banned: number;
  };
  players: AdminPlayerItem[];
}> | null = null;

let gamesListCache: TimedEntry<{
  total: number;
  games: AdminGameItem[];
}> | null = null;
let gamesListInFlight: Promise<{
  total: number;
  games: AdminGameItem[];
}> | null = null;

const devAppsCache = new Map<
  string,
  TimedEntry<{
    status: 'pending' | 'approved' | 'rejected' | 'all';
    total: number;
    applications: AdminDeveloperApplicationItem[];
  }>
>();
const devAppsInFlight = new Map<
  string,
  Promise<{
    status: 'pending' | 'approved' | 'rejected' | 'all';
    total: number;
    applications: AdminDeveloperApplicationItem[];
  }>
>();

interface GamesColumnSchema {
  sortCol: 'sort_order' | 'order_index' | 'display_order' | null;
  coverCol: 'cover_url' | 'thumbnail_url' | 'image_url' | null;
  hasStatusCol: boolean;
  hasIsPublishedCol: boolean;
  hasCategoryCol: boolean;
  hasDescriptionCol: boolean;
}
let gamesSchemaCache: TimedEntry<GamesColumnSchema> | null = null;

export function invalidateAdminPlayersCache(targetPlayerId?: string): void {
  playersBaseCache = null;
  playersBaseInFlight = null;
  if (targetPlayerId) {
    invalidateCache(`auth:session:${targetPlayerId}`);
  }
}

export function invalidateAdminGamesCache(): void {
  gamesListCache = null;
  gamesListInFlight = null;
}

export function invalidateAdminDevAppsCache(): void {
  devAppsCache.clear();
  devAppsInFlight.clear();
}

export function invalidateAdminRoleCache(email?: string): void {
  if (email) {
    adminEmailCache.delete(email.trim().toLowerCase());
  } else {
    adminEmailCache.clear();
  }
}

async function queryAdminEmailActive(normalizedEmail: string): Promise<boolean> {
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
  const now = Date.now();
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';

  if (cleanEmail) {
    const cached = adminEmailCache.get(cleanEmail);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }

    const existingPromise = adminEmailInFlight.get(cleanEmail);
    if (existingPromise) {
      return existingPromise;
    }

    const loader = queryAdminEmailActive(cleanEmail)
      .then((isAdmin) => {
        adminEmailCache.set(cleanEmail, {
          value: isAdmin,
          expiresAt: Date.now() + ADMIN_STATUS_TTL_MS,
        });
        return isAdmin;
      })
      .finally(() => {
        adminEmailInFlight.delete(cleanEmail);
      });

    adminEmailInFlight.set(cleanEmail, loader);
    return loader;
  }

  const cleanUserId = typeof fallbackUserId === 'string' ? fallbackUserId.trim() : '';
  if (!cleanUserId) {
    return false;
  }

  const supabase = getSupabaseAdmin();
  const { data: prof } = await supabase
    .from('profiles')
    .select('email')
    .eq('id', cleanUserId)
    .maybeSingle();

  const resolvedEmail =
    typeof prof?.email === 'string' ? prof.email.trim().toLowerCase() : '';
  if (!resolvedEmail) {
    return false;
  }

  return isAdminUser(resolvedEmail);
}

// ============================================================================
// MODERASI PENGAJUAN DEVELOPER
// ============================================================================

async function loadDeveloperApplicationsFromDb(
  normalized: 'pending' | 'approved' | 'rejected' | 'all'
): Promise<{
  status: 'pending' | 'approved' | 'rejected' | 'all';
  total: number;
  applications: AdminDeveloperApplicationItem[];
}> {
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
      .select('id, username, full_name, email')
      .in('id', userIds);

    if (Array.isArray(profiles)) {
      for (const p of profiles as Array<Record<string, unknown>>) {
        const uid = String(p.id ?? '');
        if (!uid) continue;
        profileMap.set(uid, {
          username: p.username ? String(p.username) : null,
          fullName: p.full_name ? String(p.full_name) : null,
          email: p.email ? String(p.email) : null,
        });
      }
    }

    const missingEmailIds = userIds
      .filter((uid) => !profileMap.get(uid)?.email)
      .slice(0, 25);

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
            // Abaikan jika lookup auth gagal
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

  const now = Date.now();
  const cached = devAppsCache.get(normalized);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const existing = devAppsInFlight.get(normalized);
  if (existing) {
    return existing;
  }

  const loader = loadDeveloperApplicationsFromDb(normalized)
    .then((result) => {
      devAppsCache.set(normalized, {
        value: result,
        expiresAt: Date.now() + DEV_APPS_LIST_TTL_MS,
      });
      return result;
    })
    .finally(() => {
      devAppsInFlight.delete(normalized);
    });

  devAppsInFlight.set(normalized, loader);
  return loader;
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
    .select('id, user_id')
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

  const applicantUserId = String((existing as Record<string, unknown>).user_id ?? '');
  const nextStatus = params.action === 'approve' ? 'approved' : 'rejected';
  const nowIso = new Date().toISOString();

  // Jalankan update status aplikasi & update role profil secara paralel
  const [updateAppRes, roleUpdateRes] = await Promise.all([
    supabase
      .from('developer_applications')
      .update({
        status: nextStatus,
        reviewed_by: params.adminUserId,
        reviewed_at: nowIso,
        admin_note: cleanNote || null,
      })
      .eq('id', applicationId)
      .select('*')
      .single(),
    params.action === 'approve' && applicantUserId
      ? supabase
          .from('profiles')
          .update({ role: 'developer' })
          .eq('id', applicantUserId)
      : Promise.resolve({ error: null }),
  ]);

  if (updateAppRes.error || !updateAppRes.data) {
    throw new DeveloperHttpError(
      500,
      `Gagal memperbarui status pengajuan developer: ${updateAppRes.error?.message || 'unknown error'}`
    );
  }

  if (roleUpdateRes.error) {
    throw new DeveloperHttpError(
      500,
      `Pengajuan disetujui tetapi gagal mengubah profiles.role menjadi developer: ${roleUpdateRes.error.message}`
    );
  }

  invalidateAdminDevAppsCache();
  if (params.action === 'approve' && applicantUserId) {
    invalidateAdminPlayersCache(applicantUserId);
  }

  return {
    action: params.action,
    application: mapDeveloperApplicationRow(updateAppRes.data as Record<string, unknown>),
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

async function loadPlayersBaseFromDb() {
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

  return { summary, players: allPlayers };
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
  const now = Date.now();
  let baseData: {
    summary: {
      total: number;
      google: number;
      guest: number;
      vip: number;
      banned: number;
    };
    players: AdminPlayerItem[];
  };

  if (playersBaseCache && playersBaseCache.expiresAt > now) {
    baseData = playersBaseCache.value;
  } else {
    if (!playersBaseInFlight) {
      playersBaseInFlight = loadPlayersBaseFromDb()
        .then((res) => {
          playersBaseCache = {
            value: res,
            expiresAt: Date.now() + PLAYERS_LIST_TTL_MS,
          };
          return res;
        })
        .finally(() => {
          playersBaseInFlight = null;
        });
    }
    baseData = await playersBaseInFlight;
  }

  const searchTerm = (params?.search || '').trim().toLowerCase();
  const filterMode = (params?.filter || 'all').trim().toLowerCase();

  const filteredPlayers = baseData.players.filter((p) => {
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
    summary: baseData.summary,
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

  // Invalidasi cache spesifik pemain target tanpa menghapus cache sesi Admin
  invalidateAdminPlayersCache(playerId);
  if (params.role !== undefined) {
    invalidateAdminRoleCache(
      typeof updated.email === 'string' ? updated.email : undefined
    );
  }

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

  // 1x query minimal profiles (id, email) untuk cek tipe akun & proteksi admin
  const { data: targetProfile, error: lookupError } = await supabase
    .from('profiles')
    .select('id, email')
    .eq('id', playerId)
    .maybeSingle();

  if (lookupError) {
    throw new DeveloperHttpError(
      500,
      `Gagal memeriksa profil pemain: ${lookupError.message}`
    );
  }

  const targetEmail =
    typeof targetProfile?.email === 'string' && targetProfile.email.trim().length > 0
      ? targetProfile.email.trim().toLowerCase()
      : null;

  if (targetEmail) {
    const targetIsAdmin = await isAdminUser(targetEmail);
    if (targetIsAdmin) {
      throw new DeveloperHttpError(
        400,
        'Akun yang terdaftar sebagai Admin aktif tidak dapat dihapus.'
      );
    }
  }

  // Bersihkan seluruh tabel relasi secara paralel tanpa waterfall
  await Promise.allSettled([
    supabase.from('developer_applications').delete().eq('user_id', playerId),
    supabase.from('developer_submissions').delete().eq('user_id', playerId),
    supabase.from('user_notifications').delete().eq('user_id', playerId),
    supabase.from('topup_transactions').delete().eq('user_id', playerId),
    supabase.from('server_donations').delete().eq('user_id', playerId),
  ]);

  // Akun tamu (!targetEmail): lewati auth.admin.deleteUser agar hemat 2 round-trip HTTP.
  // Akun Google/ber-email: jalankan delete(profiles) dan auth.admin.deleteUser secara paralel.
  const [profileDelRes] = await Promise.all([
    supabase.from('profiles').delete().eq('id', playerId),
    targetEmail
      ? supabase.auth.admin.deleteUser(playerId).catch(() => null)
      : Promise.resolve(null),
  ]);

  if (profileDelRes.error) {
    throw new DeveloperHttpError(
      500,
      `Gagal menghapus profil pemain: ${profileDelRes.error.message}`
    );
  }

  invalidateAdminPlayersCache(playerId);
  invalidateAdminDevAppsCache();

  return { deletedId: playerId };
}

// ============================================================================
// MANAJEMEN GAME KATALOG (GAMES VIA SERVICE_ROLE)
// ============================================================================

async function detectGamesSchema(): Promise<GamesColumnSchema> {
  const now = Date.now();
  if (gamesSchemaCache && gamesSchemaCache.expiresAt > now) {
    return gamesSchemaCache.value;
  }

  const supabase = getSupabaseAdmin();
  const { data } = await supabase.from('games').select('*').limit(1);
  const sample =
    Array.isArray(data) && data.length > 0
      ? (data[0] as Record<string, unknown>)
      : null;

  let resolved: GamesColumnSchema;
  if (!sample) {
    resolved = {
      sortCol: 'sort_order',
      coverCol: 'cover_url',
      hasStatusCol: true,
      hasIsPublishedCol: false,
      hasCategoryCol: true,
      hasDescriptionCol: true,
    };
  } else {
    const keys = new Set(Object.keys(sample));
    resolved = {
      sortCol: keys.has('sort_order')
        ? 'sort_order'
        : keys.has('order_index')
          ? 'order_index'
          : keys.has('display_order')
            ? 'display_order'
            : null,
      coverCol: keys.has('cover_url')
        ? 'cover_url'
        : keys.has('thumbnail_url')
          ? 'thumbnail_url'
          : keys.has('image_url')
            ? 'image_url'
            : null,
      hasStatusCol: keys.has('status'),
      hasIsPublishedCol: keys.has('is_published'),
      hasCategoryCol: keys.has('category'),
      hasDescriptionCol: keys.has('description'),
    };
  }

  gamesSchemaCache = {
    value: resolved,
    expiresAt: now + GAMES_SCHEMA_TTL_MS,
  };
  return resolved;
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

async function loadGamesFromDb(): Promise<{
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
  if (rows.length > 0 && !gamesSchemaCache) {
    const keys = new Set(Object.keys(rows[0]));
    gamesSchemaCache = {
      value: {
        sortCol: keys.has('sort_order')
          ? 'sort_order'
          : keys.has('order_index')
            ? 'order_index'
            : keys.has('display_order')
              ? 'display_order'
              : null,
        coverCol: keys.has('cover_url')
          ? 'cover_url'
          : keys.has('thumbnail_url')
            ? 'thumbnail_url'
            : keys.has('image_url')
              ? 'image_url'
              : null,
        hasStatusCol: keys.has('status'),
        hasIsPublishedCol: keys.has('is_published'),
        hasCategoryCol: keys.has('category'),
        hasDescriptionCol: keys.has('description'),
      },
      expiresAt: Date.now() + GAMES_SCHEMA_TTL_MS,
    };
  }

  const games = rows
    .map(mapGameRowToAdminItem)
    .sort((a, b) => a.sortOrder - b.sortOrder);

  return {
    total: games.length,
    games,
  };
}

export async function listGamesForAdmin(): Promise<{
  total: number;
  games: AdminGameItem[];
}> {
  const now = Date.now();
  if (gamesListCache && gamesListCache.expiresAt > now) {
    return gamesListCache.value;
  }

  if (!gamesListInFlight) {
    gamesListInFlight = loadGamesFromDb()
      .then((res) => {
        gamesListCache = {
          value: res,
          expiresAt: Date.now() + GAMES_LIST_TTL_MS,
        };
        return res;
      })
      .finally(() => {
        gamesListInFlight = null;
      });
  }

  return gamesListInFlight;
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

  if (schema.hasStatusCol) insertPayload.status = status;
  if (schema.hasIsPublishedCol) insertPayload.is_published = status === 'published';
  if (schema.hasCategoryCol) insertPayload.category = category;
  if (schema.sortCol) insertPayload[schema.sortCol] = sortOrder;
  if (schema.hasDescriptionCol) insertPayload.description = description;
  if (schema.coverCol && coverUrl !== null) insertPayload[schema.coverCol] = coverUrl;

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

  invalidateAdminGamesCache();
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
    if (schema.hasStatusCol) updatePayload.status = status;
    if (schema.hasIsPublishedCol) updatePayload.is_published = status === 'published';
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

  invalidateAdminGamesCache();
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

  invalidateAdminGamesCache();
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

// ============================================================================
// KONFIGURASI CROWDFUNDING DONASI SERVER (ADMIN VIA SERVICE_ROLE)
// ============================================================================

export interface AdminDonationMilestoneItem {
  amount: number;
  label: string;
  reached: boolean;
}

export interface AdminDonationConfigResult {
  title: string;
  description: string;
  currentAmount: number;
  targetAmount: number;
  supporterCount: number;
  percentage: number;
  minAmount: number;
  bonusRatePer1000: number;
  presets: number[];
  milestones: AdminDonationMilestoneItem[];
}

export interface SaveAdminDonationConfigInput {
  currentAmount?: unknown;
  current_amount?: unknown;
  totalIdr?: unknown;
  total_idr?: unknown;
  supporterCount?: unknown;
  supporter_count?: unknown;
  targetAmount?: unknown;
  target_amount?: unknown;
  targetIdr?: unknown;
  target_idr?: unknown;
  milestones?: unknown;
  title?: unknown;
  description?: unknown;
  minAmount?: unknown;
  min_amount?: unknown;
  bonusRatePer1000?: unknown;
  bonus_rate_per_1000?: unknown;
  presets?: unknown;
}

const DEFAULT_DONATION_TITLE = 'Dukung Biaya Server & Infrastruktur NalarPlay';
const DEFAULT_DONATION_DESCRIPTION =
  'Bantu operasional server cloud, database, dan bandwidth agar NalarPlay tetap gratis diakses.';
const DEFAULT_DONATION_PRESETS = [5000, 10000, 25000, 50000];
const DEFAULT_DONATION_MILESTONES: Array<{ amount: number; label: string }> = [
  { amount: 250000, label: 'Server Hosting & Domain' },
  { amount: 600000, label: 'Upgrade Database & CDN' },
  { amount: 1000000, label: 'Server Multiplayer Realtime' },
];

function parseNonNegIntField(raw: unknown, fieldLabel: string): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0) {
    throw new DeveloperHttpError(
      400,
      `Field ${fieldLabel} wajib berupa angka bulat >= 0.`
    );
  }
  return Math.floor(num);
}

function extractMilestonesFromRow(
  row: Record<string, unknown>,
  currentAmount: number
): AdminDonationMilestoneItem[] {
  if (Array.isArray(row.milestones) && row.milestones.length > 0) {
    const parsed = row.milestones
      .map((item) => {
        const obj = (item ?? {}) as Record<string, unknown>;
        const amount = Number(obj.amount);
        const label = typeof obj.label === 'string' ? obj.label.trim() : '';
        if (!Number.isFinite(amount) || amount < 0 || !label) return null;
        const cleanAmount = Math.floor(amount);
        return {
          amount: cleanAmount,
          label: label.slice(0, 80),
          reached: currentAmount >= cleanAmount,
        };
      })
      .filter((m): m is AdminDonationMilestoneItem => m !== null);

    if (parsed.length > 0) return parsed;
  }

  const legacyList: AdminDonationMilestoneItem[] = [];
  for (const idx of [1, 2, 3] as const) {
    const rawAmt = row[`milestone_${idx}_idr`];
    const rawLbl = row[`milestone_${idx}_label`];
    if (rawAmt !== undefined && rawAmt !== null && typeof rawLbl === 'string' && rawLbl.trim()) {
      const cleanAmt = Math.max(0, Math.floor(Number(rawAmt) || 0));
      legacyList.push({
        amount: cleanAmt,
        label: rawLbl.trim().slice(0, 80),
        reached: currentAmount >= cleanAmt,
      });
    }
  }
  if (legacyList.length > 0) return legacyList;

  return DEFAULT_DONATION_MILESTONES.map((m) => ({
    amount: m.amount,
    label: m.label,
    reached: currentAmount >= m.amount,
  }));
}

export async function saveDonationConfigForAdmin(
  input: SaveAdminDonationConfigInput
): Promise<AdminDonationConfigResult> {
  const supabase = getSupabaseAdmin();

  // Prioritaskan baris id = 'main', fallback ke baris pertama jika id berbeda
  let { data: existingDbRow, error: dbReadError } = await supabase
    .from('server_crowdfunding')
    .select('*')
    .eq('id', 'main')
    .maybeSingle();

  if (dbReadError) {
    throw new DeveloperHttpError(
      500,
      `Gagal membaca tabel public.server_crowdfunding: ${dbReadError.message}`
    );
  }

  if (!existingDbRow) {
    const fallbackRes = await supabase
      .from('server_crowdfunding')
      .select('*')
      .limit(1)
      .maybeSingle();
    if (fallbackRes.error) {
      throw new DeveloperHttpError(
        500,
        `Gagal membaca tabel public.server_crowdfunding: ${fallbackRes.error.message}`
      );
    }
    existingDbRow = fallbackRes.data;
  }

  let existingStorageJson: Record<string, unknown> = {};
  try {
    const { data: blob, error: storageErr } = await supabase.storage
      .from('game-assets')
      .download('config/server-crowdfunding.json');
    if (!storageErr && blob) {
      const parsed = JSON.parse(await blob.text());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        existingStorageJson = parsed as Record<string, unknown>;
      }
    }
  } catch {
    existingStorageJson = {};
  }

  const rowObj = (existingDbRow ?? null) as Record<string, unknown> | null;
  const baseSource = rowObj ?? existingStorageJson;

  const rawCurrent =
    input.currentAmount !== undefined
      ? input.currentAmount
      : input.current_amount !== undefined
        ? input.current_amount
        : input.totalIdr !== undefined
          ? input.totalIdr
          : input.total_idr;

  const currentAmount =
    rawCurrent !== undefined
      ? parseNonNegIntField(rawCurrent, 'currentAmount')
      : toSafeNonNegInt(
          baseSource.current_amount ??
            baseSource.total_idr ??
            baseSource.currentAmount,
          0
        );

  const rawSupporter =
    input.supporterCount !== undefined ? input.supporterCount : input.supporter_count;
  const supporterCount =
    rawSupporter !== undefined
      ? parseNonNegIntField(rawSupporter, 'supporterCount')
      : toSafeNonNegInt(
          baseSource.supporter_count ?? baseSource.supporterCount,
          0
        );

  const rawTarget =
    input.targetAmount !== undefined
      ? input.targetAmount
      : input.target_amount !== undefined
        ? input.target_amount
        : input.targetIdr !== undefined
          ? input.targetIdr
          : input.target_idr;

  let targetAmount: number;
  if (rawTarget !== undefined) {
    const parsedTarget = Number(rawTarget);
    if (!Number.isFinite(parsedTarget) || parsedTarget < 1000) {
      throw new DeveloperHttpError(
        400,
        'Field targetAmount wajib berupa angka bulat >= 1000.'
      );
    }
    targetAmount = Math.floor(parsedTarget);
  } else {
    targetAmount = Math.max(
      1000,
      toSafeNonNegInt(
        baseSource.target_amount ?? baseSource.target_idr ?? baseSource.targetAmount,
        1000000
      )
    );
  }

  let title =
    typeof baseSource.title === 'string' && baseSource.title.trim()
      ? baseSource.title.trim()
      : DEFAULT_DONATION_TITLE;
  if (input.title !== undefined) {
    const cleanTitle = typeof input.title === 'string' ? input.title.trim() : '';
    if (cleanTitle.length < 2 || cleanTitle.length > 120) {
      throw new DeveloperHttpError(
        400,
        'Judul crowdfunding (title) wajib 2 hingga 120 karakter.'
      );
    }
    title = cleanTitle;
  }

  let description =
    typeof baseSource.description === 'string' && baseSource.description.trim()
      ? baseSource.description.trim()
      : DEFAULT_DONATION_DESCRIPTION;
  if (input.description !== undefined) {
    const cleanDesc =
      typeof input.description === 'string' ? input.description.trim() : '';
    if (cleanDesc.length > 500) {
      throw new DeveloperHttpError(
        400,
        'Deskripsi crowdfunding maksimal 500 karakter.'
      );
    }
    description = cleanDesc;
  }

  const rawMin = input.minAmount !== undefined ? input.minAmount : input.min_amount;
  let minAmount = Math.max(
    1000,
    toSafeNonNegInt(baseSource.min_amount ?? baseSource.minAmount, 2000)
  );
  if (rawMin !== undefined) {
    const parsedMin = Number(rawMin);
    if (!Number.isFinite(parsedMin) || parsedMin < 1000) {
      throw new DeveloperHttpError(400, 'Field minAmount wajib >= 1000.');
    }
    minAmount = Math.floor(parsedMin);
  }

  const rawBonusRate =
    input.bonusRatePer1000 !== undefined
      ? input.bonusRatePer1000
      : input.bonus_rate_per_1000;
  let bonusRatePer1000 = Number(
    baseSource.bonus_rate_per_1000 ?? baseSource.bonusRatePer1000 ?? 1
  );
  if (!Number.isFinite(bonusRatePer1000) || bonusRatePer1000 < 0) {
    bonusRatePer1000 = 1;
  }
  if (rawBonusRate !== undefined) {
    const parsedRate = Number(rawBonusRate);
    if (!Number.isFinite(parsedRate) || parsedRate < 0) {
      throw new DeveloperHttpError(400, 'Field bonusRatePer1000 wajib >= 0.');
    }
    bonusRatePer1000 = parsedRate;
  }

  let presets: number[] = Array.isArray(baseSource.presets)
    ? (baseSource.presets as unknown[])
        .map((n) => Math.floor(Number(n)))
        .filter((n) => Number.isFinite(n) && n >= 1000)
    : [...DEFAULT_DONATION_PRESETS];
  if (presets.length === 0) presets = [...DEFAULT_DONATION_PRESETS];

  if (input.presets !== undefined) {
    if (!Array.isArray(input.presets) || input.presets.length === 0) {
      throw new DeveloperHttpError(
        400,
        'Field presets wajib berupa array nominal Rupiah (>= 1000).'
      );
    }
    const parsedPresets = input.presets
      .map((n) => Math.floor(Number(n)))
      .filter((n) => Number.isFinite(n) && n >= 1000);
    if (parsedPresets.length === 0) {
      throw new DeveloperHttpError(
        400,
        'Minimal terdapat 1 nominal preset valid (>= 1000).'
      );
    }
    presets = parsedPresets.slice(0, 8);
  }

  let milestones: AdminDonationMilestoneItem[];
  if (input.milestones !== undefined) {
    if (!Array.isArray(input.milestones) || input.milestones.length === 0) {
      throw new DeveloperHttpError(
        400,
        'Field milestones wajib berupa array berisi objek { amount, label }.'
      );
    }
    const validated: AdminDonationMilestoneItem[] = [];
    for (let i = 0; i < input.milestones.length; i++) {
      const rawItem = input.milestones[i];
      if (!rawItem || typeof rawItem !== 'object') {
        throw new DeveloperHttpError(
          400,
          `Milestone ke-${i + 1} harus berupa objek { amount, label }.`
        );
      }
      const itemObj = rawItem as Record<string, unknown>;
      const mAmount = Number(itemObj.amount);
      const mLabel = typeof itemObj.label === 'string' ? itemObj.label.trim() : '';
      if (!Number.isFinite(mAmount) || mAmount < 0) {
        throw new DeveloperHttpError(
          400,
          `Nominal milestone ke-${i + 1} tidak valid (wajib >= 0).`
        );
      }
      if (!mLabel) {
        throw new DeveloperHttpError(
          400,
          `Label milestone ke-${i + 1} wajib diisi.`
        );
      }
      const cleanAmount = Math.floor(mAmount);
      validated.push({
        amount: cleanAmount,
        label: mLabel.slice(0, 80),
        reached: currentAmount >= cleanAmount,
      });
    }
    milestones = validated;
  } else {
    milestones = extractMilestonesFromRow(baseSource, currentAmount);
  }

  const percentage =
    targetAmount > 0 ? Math.min(100, Math.round((currentAmount / targetAmount) * 100)) : 0;

  const finalConfig: AdminDonationConfigResult = {
    title,
    description,
    currentAmount,
    targetAmount,
    supporterCount,
    percentage,
    minAmount,
    bonusRatePer1000,
    presets,
    milestones,
  };

  const nowIso = new Date().toISOString();
  const m1 = milestones[0] ?? { amount: 250000, label: 'Server Hosting & Domain' };
  const m2 = milestones[1] ?? { amount: 600000, label: 'Upgrade Database & CDN' };
  const m3 = milestones[2] ?? { amount: 1000000, label: 'Server Multiplayer Realtime' };

  // Siapkan payload lengkap untuk KEDUA set kolom (kolom baru + kolom lama)
  const dualColumnPayload: Record<string, unknown> = {
    // Set kolom baru
    current_amount: finalConfig.currentAmount,
    target_amount: finalConfig.targetAmount,
    supporter_count: finalConfig.supporterCount,
    milestones: finalConfig.milestones,
    title: finalConfig.title,
    description: finalConfig.description,
    min_amount: finalConfig.minAmount,
    bonus_rate_per_1000: finalConfig.bonusRatePer1000,
    presets: finalConfig.presets,
    // Set kolom lama
    total_idr: finalConfig.currentAmount,
    target_idr: finalConfig.targetAmount,
    milestone_1_idr: m1.amount,
    milestone_1_label: m1.label,
    milestone_2_idr: m2.amount,
    milestone_2_label: m2.label,
    milestone_3_idr: m3.amount,
    milestone_3_label: m3.label,
    updated_at: nowIso,
  };

  if (rowObj && rowObj.id !== undefined && rowObj.id !== null) {
    const existingKeys = new Set(Object.keys(rowObj));
    const filteredUpdate: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(dualColumnPayload)) {
      if (existingKeys.has(k)) {
        filteredUpdate[k] = v;
      }
    }

    const { data: updatedDbRow, error: dbUpdateError } = await supabase
      .from('server_crowdfunding')
      .update(filteredUpdate)
      .eq('id', rowObj.id)
      .select('*')
      .single();

    if (dbUpdateError || !updatedDbRow) {
      throw new DeveloperHttpError(
        500,
        `Gagal meng-update public.server_crowdfunding (id=${rowObj.id}): ${dbUpdateError?.message || 'baris tidak kembali'}`
      );
    }
  } else {
    const { data: insertedDbRow, error: dbInsertError } = await supabase
      .from('server_crowdfunding')
      .upsert({ id: 'main', ...dualColumnPayload }, { onConflict: 'id' })
      .select('*')
      .single();

    if (dbInsertError || !insertedDbRow) {
      throw new DeveloperHttpError(
        500,
        `Gagal menyisipkan konfigurasi ke public.server_crowdfunding: ${dbInsertError?.message || 'baris tidak kembali'}`
      );
    }
  }

  // Sinkronkan juga cadangan Storage JSON
  const preservedCreditedIds = Array.isArray(existingStorageJson.creditedOrderIds)
    ? existingStorageJson.creditedOrderIds.filter((id): id is string => typeof id === 'string')
    : [];

  const storageDocument: Record<string, unknown> = {
    ...existingStorageJson,
    title: finalConfig.title,
    description: finalConfig.description,
    currentAmount: finalConfig.currentAmount,
    targetAmount: finalConfig.targetAmount,
    supporterCount: finalConfig.supporterCount,
    percentage: finalConfig.percentage,
    minAmount: finalConfig.minAmount,
    bonusRatePer1000: finalConfig.bonusRatePer1000,
    presets: finalConfig.presets,
    milestones: finalConfig.milestones,
    creditedOrderIds: preservedCreditedIds,
    updatedAt: nowIso,
  };

  await supabase.storage
    .from('game-assets')
    .upload(
      'config/server-crowdfunding.json',
      JSON.stringify(storageDocument, null, 2),
      {
        contentType: 'application/json',
        upsert: true,
        cacheControl: '10',
      }
    )
    .catch(() => null);

  // Hapus seluruh TTL cache GET /donation/config
  invalidateCache('donation:');
  invalidateCache('donation:config');

  return finalConfig;
}
