import { getSupabaseAdmin } from '../lib/supabase.js';
import { invalidateCache } from '../lib/ttlCache.js';

export class ProfileHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface UserMetaStorage {
  bio?: string | null;
  bannerUrl?: string | null;
  favorites?: string[];
}

async function readUserMeta(userId: string): Promise<UserMetaStorage> {
  const supabase = getSupabaseAdmin();
  try {
    const { data, error } = await supabase.storage
      .from('game-assets')
      .download(`user-meta/${userId}.json`);
    if (!error && data) {
      const parsed = JSON.parse(await data.text()) as UserMetaStorage;
      return {
        bio: typeof parsed.bio === 'string' ? parsed.bio : null,
        bannerUrl: typeof parsed.bannerUrl === 'string' ? parsed.bannerUrl : null,
        favorites: Array.isArray(parsed.favorites)
          ? parsed.favorites.filter((x): x is string => typeof x === 'string')
          : [],
      };
    }
  } catch {
    // Belum ada metadata tambahan
  }
  return { bio: null, bannerUrl: null, favorites: [] };
}

async function writeUserMeta(userId: string, meta: UserMetaStorage): Promise<void> {
  const supabase = getSupabaseAdmin();
  await supabase.storage
    .from('game-assets')
    .upload(`user-meta/${userId}.json`, JSON.stringify(meta, null, 2), {
      contentType: 'application/json',
      upsert: true,
      cacheControl: '5',
    });
}

export async function getUserProfileDetails(userId: string, authEmail?: string | null) {
  const supabase = getSupabaseAdmin();
  const [profRes, meta] = await Promise.all([
    supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
    readUserMeta(userId),
  ]);

  if (profRes.error) {
    throw new ProfileHttpError(
      500,
      `Gagal memuat profil pengguna: ${profRes.error.message}`
    );
  }

  const row = (profRes.data ?? {}) as Record<string, unknown>;
  const dbFavorites = Array.isArray(row.favorites)
    ? (row.favorites as unknown[]).filter((x): x is string => typeof x === 'string')
    : null;

  const favorites = dbFavorites ?? meta.favorites ?? [];
  const diamonds = Math.max(0, Math.round(Number(row.diamonds) || 0));
  const coins = Math.max(0, Math.round(Number(row.coins) || 0));
  const isVip = Boolean(row.is_vip);

  return {
    id: userId,
    username: typeof row.username === 'string' ? row.username : null,
    fullName: typeof row.full_name === 'string' ? row.full_name : null,
    email:
      (typeof row.email === 'string' && row.email ? row.email : null) ??
      authEmail ??
      null,
    bio:
      typeof row.bio === 'string' && row.bio.trim()
        ? row.bio.trim()
        : meta.bio ?? null,
    avatarUrl: typeof row.avatar_url === 'string' ? row.avatar_url : null,
    bannerUrl:
      typeof row.banner_url === 'string' && row.banner_url.trim()
        ? row.banner_url.trim()
        : meta.bannerUrl ?? null,
    role: typeof row.role === 'string' ? row.role : 'user',
    diamonds,
    coins,
    isVip,
    favorites,
    achievements: [
      {
        id: 'vip_member',
        title: 'Member VIP NalarPlay',
        unlocked: isVip,
      },
      {
        id: 'coin_tycoon',
        title: 'Juragan 100.000 Koin',
        unlocked: coins >= 100_000,
      },
      {
        id: 'diamond_collector',
        title: 'Kolektor 100 Berlian',
        unlocked: diamonds >= 100,
      },
    ],
  };
}

export async function updateUserProfileDetails(
  userId: string,
  input: Record<string, unknown>,
  authEmail?: string | null
) {
  const supabase = getSupabaseAdmin();
  const [existingRes, meta] = await Promise.all([
    supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
    readUserMeta(userId),
  ]);

  const existingRow = (existingRes.data ?? {}) as Record<string, unknown>;
  const existingCols = new Set(Object.keys(existingRow));
  const dbPatch: Record<string, unknown> = {};
  const nextMeta: UserMetaStorage = { ...meta };

  if (input.username !== undefined) {
    const cleanUser = String(input.username ?? '')
      .trim()
      .replace(/[^a-zA-Z0-9_.-]/g, '')
      .slice(0, 32);
    if (cleanUser.length < 3) {
      throw new ProfileHttpError(400, 'Username minimal 3 karakter alfanumerik.');
    }
    if (existingCols.has('username')) dbPatch.username = cleanUser;
  }

  const rawFullName = input.fullName !== undefined ? input.fullName : input.full_name;
  if (rawFullName !== undefined) {
    const cleanName = String(rawFullName ?? '').trim().slice(0, 60);
    if (cleanName.length < 2) {
      throw new ProfileHttpError(400, 'Nama tampilan minimal 2 karakter.');
    }
    if (existingCols.has('full_name')) dbPatch.full_name = cleanName;
  }

  if (input.bio !== undefined) {
    const cleanBio = String(input.bio ?? '').trim().slice(0, 200);
    nextMeta.bio = cleanBio || null;
    if (existingCols.has('bio')) dbPatch.bio = cleanBio || null;
  }

  const rawAvatar = input.avatarUrl !== undefined ? input.avatarUrl : input.avatar_url;
  if (rawAvatar !== undefined) {
    const cleanAvatar = String(rawAvatar ?? '').trim().slice(0, 500);
    if (existingCols.has('avatar_url')) dbPatch.avatar_url = cleanAvatar || null;
  }

  const rawBanner = input.bannerUrl !== undefined ? input.bannerUrl : input.banner_url;
  if (rawBanner !== undefined) {
    const cleanBanner = String(rawBanner ?? '').trim().slice(0, 500);
    nextMeta.bannerUrl = cleanBanner || null;
    if (existingCols.has('banner_url')) dbPatch.banner_url = cleanBanner || null;
  }

  if (Array.isArray(input.favorites)) {
    const cleanFavs = input.favorites
      .map((x) => String(x ?? '').trim())
      .filter(Boolean)
      .slice(0, 50);
    nextMeta.favorites = cleanFavs;
    if (existingCols.has('favorites')) dbPatch.favorites = cleanFavs;
  }

  if (Object.keys(dbPatch).length > 0) {
    if (existingCols.has('updated_at')) {
      dbPatch.updated_at = new Date().toISOString();
    }
    const { error: upErr } = await supabase
      .from('profiles')
      .update(dbPatch)
      .eq('id', userId);

    if (upErr) {
      throw new ProfileHttpError(
        500,
        `Gagal memperbarui profil: ${upErr.message}`
      );
    }
  }

  await writeUserMeta(userId, nextMeta);
  invalidateCache(`auth:session:${userId}`);

  return getUserProfileDetails(userId, authEmail);
}

export async function toggleUserFavoriteGame(
  userId: string,
  rawGameId: unknown,
  authEmail?: string | null
) {
  const gameId = String(rawGameId ?? '').trim().slice(0, 80);
  if (!gameId) {
    throw new ProfileHttpError(400, 'ID game favorit wajib diisi.');
  }

  const current = await getUserProfileDetails(userId, authEmail);
  const exists = current.favorites.includes(gameId);
  const nextFavorites = exists
    ? current.favorites.filter((id) => id !== gameId)
    : [...current.favorites, gameId];

  const updated = await updateUserProfileDetails(
    userId,
    { favorites: nextFavorites },
    authEmail
  );

  return {
    gameId,
    favorited: !exists,
    profile: updated,
  };
}

export async function createProfileMediaSignedUploadUrl(
  userId: string,
  params: {
    fileName?: unknown;
    contentType?: unknown;
    fileSize?: unknown;
    mediaType?: unknown;
  }
) {
  const rawName = String(params.fileName ?? 'media.webp').trim();
  const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-64) || 'media.webp';
  const contentType = String(params.contentType ?? 'image/webp').trim();

  if (!contentType.startsWith('image/')) {
    throw new ProfileHttpError(400, 'File harus berupa gambar (image/*).');
  }

  const fileSize = Number(params.fileSize ?? 0);
  if (Number.isFinite(fileSize) && fileSize > 5 * 1024 * 1024) {
    throw new ProfileHttpError(400, 'Ukuran gambar maksimal 5 MB.');
  }

  const mediaType =
    String(params.mediaType ?? 'avatar').toLowerCase() === 'banner'
      ? 'banner'
      : 'avatar';
  const objectPath = `profile-media/${userId}/${mediaType}-${Date.now()}-${safeName}`;

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.storage
    .from('game-assets')
    .createSignedUploadUrl(objectPath);

  if (error || !data) {
    throw new ProfileHttpError(
      500,
      `Gagal membuat Signed Upload URL media profil: ${error?.message || 'unknown'}`
    );
  }

  const { data: pubData } = supabase.storage
    .from('game-assets')
    .getPublicUrl(objectPath);

  return {
    bucket: 'game-assets',
    path: objectPath,
    token: data.token,
    signedUrl: data.signedUrl,
    publicUrl: pubData.publicUrl,
    method: 'PUT',
    expiresIn: 3600,
  };
}
