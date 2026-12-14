import { getSupabaseAdmin } from '../lib/supabase.js';
import { isAdminUser } from './adminService.js';
import type {
  ApplyDeveloperInput,
  CreateSignedUploadInput,
  DeveloperApplicationItem,
  DeveloperApplicationStatus,
  SignedUploadResult,
} from '../types/developer.js';

const STORAGE_BUCKET = 'game-assets';
const MAX_BUILD_BYTES = 150 * 1024 * 1024; // 150 MB
const MAX_THUMBNAIL_BYTES = 10 * 1024 * 1024; // 10 MB

export class DeveloperHttpError extends Error {
  status: 400 | 403 | 404 | 500;

  constructor(status: 400 | 403 | 404 | 500, message: string) {
    super(message);
    this.status = status;
  }
}

export function mapDeveloperApplicationRow(
  row: Record<string, unknown>
): DeveloperApplicationItem {
  const rawStatus = String(row.status ?? 'pending').toLowerCase();
  const status: DeveloperApplicationStatus =
    rawStatus === 'approved' || rawStatus === 'rejected' ? rawStatus : 'pending';

  return {
    id: String(row.id ?? ''),
    userId: String(row.user_id ?? ''),
    studioName: String(row.studio_name ?? ''),
    portfolioUrl: row.portfolio_url ? String(row.portfolio_url) : null,
    gameConcept: String(row.game_concept ?? ''),
    contactInfo: String(row.contact_info ?? ''),
    status,
    adminNote: row.admin_note ? String(row.admin_note) : null,
    reviewedBy: row.reviewed_by ? String(row.reviewed_by) : null,
    createdAt: row.created_at ? String(row.created_at) : new Date().toISOString(),
    reviewedAt: row.reviewed_at ? String(row.reviewed_at) : null,
  };
}

export async function getUserRoleAndAdminStatus(
  userId: string,
  userEmail?: string | null
): Promise<{ role: string; isAdmin: boolean }> {
  const supabase = getSupabaseAdmin();

  const [profileRes, isAdmin] = await Promise.all([
    supabase.from('profiles').select('role').eq('id', userId).maybeSingle(),
    isAdminUser(userEmail ?? null, userId),
  ]);

  const rawRole = profileRes.data?.role;
  const role =
    typeof rawRole === 'string' && rawRole.trim().length > 0
      ? rawRole.trim()
      : 'user';

  return { role, isAdmin };
}

export async function getDeveloperApplicationStatus(
  userId: string,
  userEmail?: string | null
): Promise<{
  role: string;
  isAdmin: boolean;
  application: DeveloperApplicationItem | null;
}> {
  const supabase = getSupabaseAdmin();

  const [access, appRes] = await Promise.all([
    getUserRoleAndAdminStatus(userId, userEmail),
    supabase
      .from('developer_applications')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  if (appRes.error) {
    throw new DeveloperHttpError(
      500,
      `Gagal memuat status pengajuan developer: ${appRes.error.message}`
    );
  }

  return {
    role: access.role,
    isAdmin: access.isAdmin,
    application: appRes.data
      ? mapDeveloperApplicationRow(appRes.data as Record<string, unknown>)
      : null,
  };
}

export async function applyAsDeveloper(
  input: ApplyDeveloperInput
): Promise<DeveloperApplicationItem> {
  const studioName = (input.studioName || '').trim();
  const gameConcept = (input.gameConcept || '').trim();
  const contactInfo = (input.contactInfo || '').trim();
  const portfolioUrl = (input.portfolioUrl || '').trim();

  if (studioName.length < 3 || studioName.length > 60) {
    throw new DeveloperHttpError(
      400,
      'Nama studio (studioName) wajib diisi antara 3 hingga 60 karakter.'
    );
  }

  if (gameConcept.length < 15 || gameConcept.length > 500) {
    throw new DeveloperHttpError(
      400,
      'Konsep game (gameConcept) wajib diisi antara 15 hingga 500 karakter.'
    );
  }

  if (contactInfo.length < 5 || contactInfo.length > 100) {
    throw new DeveloperHttpError(
      400,
      'Kontak aktif (contactInfo) wajib diisi antara 5 hingga 100 karakter.'
    );
  }

  if (portfolioUrl.length > 0) {
    if (portfolioUrl.length > 255) {
      throw new DeveloperHttpError(400, 'URL portofolio maksimal 255 karakter.');
    }
    try {
      const parsed = new URL(portfolioUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Invalid protocol');
      }
    } catch {
      throw new DeveloperHttpError(
        400,
        'URL portofolio tidak valid (wajib diawali http:// atau https://).'
      );
    }
  }

  const currentStatus = await getDeveloperApplicationStatus(input.userId, input.userEmail);

  if (currentStatus.role === 'developer') {
    throw new DeveloperHttpError(400, 'Akun Anda sudah terverifikasi sebagai Developer.');
  }

  if (currentStatus.isAdmin) {
    throw new DeveloperHttpError(
      400,
      'Akun Admin sudah memiliki akses penuh ke Developer Studio.'
    );
  }

  if (currentStatus.application?.status === 'pending') {
    throw new DeveloperHttpError(
      400,
      'Anda masih memiliki pengajuan Developer yang berstatus pending.'
    );
  }

  const supabase = getSupabaseAdmin();
  const { data: inserted, error } = await supabase
    .from('developer_applications')
    .insert({
      user_id: input.userId,
      studio_name: studioName,
      portfolio_url: portfolioUrl || null,
      game_concept: gameConcept,
      contact_info: contactInfo,
      status: 'pending',
    })
    .select('*')
    .single();

  if (error || !inserted) {
    throw new DeveloperHttpError(
      500,
      `Gagal menyimpan pengajuan developer: ${error?.message || 'unknown error'}`
    );
  }

  return mapDeveloperApplicationRow(inserted as Record<string, unknown>);
}

function sanitizeSlug(raw?: string): string {
  const cleaned = (raw || 'webgl-game')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'webgl-game';
}

function sanitizeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() || '';
  return base
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 96);
}

export async function createDeveloperSignedUploadUrl(
  input: CreateSignedUploadInput
): Promise<SignedUploadResult> {
  // Perketat akses: hanya profiles.role === 'developer' atau admin aktif (berdasarkan email JWT)
  const access = await getUserRoleAndAdminStatus(input.userId, input.userEmail);
  if (access.role !== 'developer' && !access.isAdmin) {
    throw new DeveloperHttpError(
      403,
      'Akses ditolak. Akun Anda belum terverifikasi sebagai Developer.'
    );
  }

  const assetType = input.assetType === 'thumbnail' ? 'thumbnail' : 'build';
  const safeFileName = sanitizeFileName(input.fileName || '');
  if (!safeFileName) {
    throw new DeveloperHttpError(400, 'Nama file wajib diisi dan tidak valid');
  }

  const lowerName = safeFileName.toLowerCase();

  if (assetType === 'build') {
    if (!lowerName.endsWith('.zip')) {
      throw new DeveloperHttpError(400, 'File build game wajib berformat .zip');
    }
    if (
      typeof input.fileSize === 'number' &&
      Number.isFinite(input.fileSize) &&
      (input.fileSize <= 0 || input.fileSize > MAX_BUILD_BYTES)
    ) {
      throw new DeveloperHttpError(
        400,
        'Ukuran file build .zip harus antara 1 byte hingga 150 MB'
      );
    }
  } else {
    const validImageExt = ['.png', '.jpg', '.jpeg', '.webp'].some((ext) =>
      lowerName.endsWith(ext)
    );
    if (!validImageExt) {
      throw new DeveloperHttpError(
        400,
        'File thumbnail wajib berformat .png, .jpg, .jpeg, atau .webp'
      );
    }
    if (
      typeof input.fileSize === 'number' &&
      Number.isFinite(input.fileSize) &&
      (input.fileSize <= 0 || input.fileSize > MAX_THUMBNAIL_BYTES)
    ) {
      throw new DeveloperHttpError(400, 'Ukuran file thumbnail maksimal 10 MB');
    }
  }

  const safeSlug = sanitizeSlug(input.gameSlug);
  const prefixFolder = assetType === 'thumbnail' ? 'developer-thumbnails' : 'developer-builds';
  const storagePath = `${prefixFolder}/${input.userId}/${safeSlug}/${Date.now()}-${safeFileName}`;

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .createSignedUploadUrl(storagePath);

  if (error || !data?.signedUrl || !data?.token) {
    throw new DeveloperHttpError(
      500,
      `Gagal membuat Signed Upload URL Storage: ${error?.message || 'respons tidak lengkap'}`
    );
  }

  const { data: publicData } = supabase.storage
    .from(STORAGE_BUCKET)
    .getPublicUrl(storagePath);

  return {
    bucket: STORAGE_BUCKET,
    path: storagePath,
    token: data.token,
    signedUrl: data.signedUrl,
    publicUrl: publicData.publicUrl,
    method: 'PUT',
    expiresIn: 7200,
  };
}
