import { getSupabaseAdmin } from '../lib/supabase.js';
import type { CreateSignedUploadInput, SignedUploadResult } from '../types/developer.js';

const STORAGE_BUCKET = 'game-assets';
const MAX_BUILD_BYTES = 150 * 1024 * 1024; // 150 MB
const MAX_THUMBNAIL_BYTES = 10 * 1024 * 1024; // 10 MB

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
  const assetType = input.assetType === 'thumbnail' ? 'thumbnail' : 'build';
  const safeFileName = sanitizeFileName(input.fileName || '');
  if (!safeFileName) {
    throw new Error('Nama file wajib diisi dan tidak valid');
  }

  const lowerName = safeFileName.toLowerCase();

  if (assetType === 'build') {
    if (!lowerName.endsWith('.zip')) {
      throw new Error('File build game wajib berformat .zip');
    }
    if (
      typeof input.fileSize === 'number' &&
      Number.isFinite(input.fileSize) &&
      (input.fileSize <= 0 || input.fileSize > MAX_BUILD_BYTES)
    ) {
      throw new Error('Ukuran file build .zip harus antara 1 byte hingga 150 MB');
    }
  } else {
    const validImageExt = ['.png', '.jpg', '.jpeg', '.webp'].some((ext) =>
      lowerName.endsWith(ext)
    );
    if (!validImageExt) {
      throw new Error('File thumbnail wajib berformat .png, .jpg, .jpeg, atau .webp');
    }
    if (
      typeof input.fileSize === 'number' &&
      Number.isFinite(input.fileSize) &&
      (input.fileSize <= 0 || input.fileSize > MAX_THUMBNAIL_BYTES)
    ) {
      throw new Error('Ukuran file thumbnail maksimal 10 MB');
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
    throw new Error(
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
