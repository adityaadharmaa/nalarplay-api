import crypto from 'node:crypto';
import { getSupabaseAdmin } from '../lib/supabase.js';
import { invalidateCache } from '../lib/ttlCache.js';

export class ProfileHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function resolveDisplayName(row: Record<string, unknown>): string {
  const candidates = [row.display_name, row.full_name, row.username];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      return c.trim();
    }
  }
  const email = typeof row.email === 'string' ? row.email.trim() : '';
  if (email.includes('@')) {
    return email.split('@')[0];
  }
  return 'Juragan NalarPlay';
}

function normalizeFavorites(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .map((item) => String(item ?? '').trim())
        .filter((item) => item.length > 0 && item.length <= 80)
    )
  ).slice(0, 100);
}

function formatProfilePayload(row: Record<string, unknown>) {
  const displayName = resolveDisplayName(row);
  const fullName =
    typeof row.full_name === 'string' && row.full_name.trim()
      ? row.full_name.trim()
      : displayName;
  const avatarUrl = typeof row.avatar_url === 'string' ? row.avatar_url : null;
  const bannerUrl = typeof row.banner_url === 'string' ? row.banner_url : null;
  const isVip = Boolean(row.is_vip);

  return {
    id: String(row.id ?? ''),
    username: typeof row.username === 'string' ? row.username : null,
    displayName,
    display_name: displayName,
    fullName,
    full_name: fullName,
    email: typeof row.email === 'string' ? row.email : null,
    bio: typeof row.bio === 'string' ? row.bio : '',
    avatarUrl,
    avatar_url: avatarUrl,
    bannerUrl,
    banner_url: bannerUrl,
    role: typeof row.role === 'string' ? row.role : 'user',
    diamonds: Math.max(0, Math.round(Number(row.diamonds) || 0)),
    coins: Math.max(0, Math.round(Number(row.coins) || 0)),
    isVip,
    is_vip: isVip,
    favorites: normalizeFavorites(row.favorites),
    achievements: Array.isArray(row.achievements) ? row.achievements : [],
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : null,
  };
}

export async function getUserProfile(userId: string) {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    throw new ProfileHttpError(500, `Gagal memuat profil: ${error.message}`);
  }
  if (!data) {
    throw new ProfileHttpError(404, 'Profil pengguna tidak ditemukan.');
  }

  return formatProfilePayload(data as Record<string, unknown>);
}

export async function updateUserProfile(
  userId: string,
  body: Record<string, unknown>
) {
  const supabase = getSupabaseAdmin();
  const updatePayload: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (body.username !== undefined) {
    const rawUser = String(body.username ?? '').trim().toLowerCase();
    if (rawUser.length > 0) {
      if (!/^[a-z0-9_.-]{3,32}$/.test(rawUser)) {
        throw new ProfileHttpError(
          400,
          'Username harus 3–32 karakter (huruf kecil, angka, titik, garis bawah, atau strip).'
        );
      }
      const { data: existingUser } = await supabase
        .from('profiles')
        .select('id')
        .eq('username', rawUser)
        .neq('id', userId)
        .maybeSingle();

      if (existingUser) {
        throw new ProfileHttpError(409, 'Username sudah digunakan pemain lain.');
      }
      updatePayload.username = rawUser;
    } else {
      updatePayload.username = null;
    }
  }

  const incomingDisplay =
    body.displayName !== undefined
      ? body.displayName
      : body.display_name !== undefined
        ? body.display_name
        : undefined;
  const incomingFull =
    body.fullName !== undefined
      ? body.fullName
      : body.full_name !== undefined
        ? body.full_name
        : undefined;

  if (incomingDisplay !== undefined || incomingFull !== undefined) {
    const cleanName = String(incomingDisplay ?? incomingFull ?? '')
      .trim()
      .slice(0, 60);
    if (cleanName.length < 2) {
      throw new ProfileHttpError(400, 'Nama tampilan minimal 2 karakter.');
    }
    updatePayload.display_name = cleanName;
    updatePayload.full_name = cleanName;
  }

  if (body.bio !== undefined) {
    updatePayload.bio = String(body.bio ?? '').trim().slice(0, 300);
  }

  const incomingAvatar =
    body.avatarUrl !== undefined
      ? body.avatarUrl
      : body.avatar_url !== undefined
        ? body.avatar_url
        : undefined;
  if (incomingAvatar !== undefined) {
    const cleanAvatar = incomingAvatar === null ? '' : String(incomingAvatar).trim();
    if (cleanAvatar.length > 600) {
      throw new ProfileHttpError(400, 'URL avatar terlalu panjang.');
    }
    updatePayload.avatar_url = cleanAvatar || null;
  }

  const incomingBanner =
    body.bannerUrl !== undefined
      ? body.bannerUrl
      : body.banner_url !== undefined
        ? body.banner_url
        : undefined;
  if (incomingBanner !== undefined) {
    const cleanBanner = incomingBanner === null ? '' : String(incomingBanner).trim();
    if (cleanBanner.length > 600) {
      throw new ProfileHttpError(400, 'URL banner terlalu panjang.');
    }
    updatePayload.banner_url = cleanBanner || null;
  }

  if (body.favorites !== undefined) {
    updatePayload.favorites = normalizeFavorites(body.favorites);
  }

  const { data, error } = await supabase
    .from('profiles')
    .update(updatePayload)
    .eq('id', userId)
    .select('*')
    .single();

  if (error || !data) {
    throw new ProfileHttpError(
      500,
      `Gagal memperbarui profil: ${error?.message || 'Unknown error'}`
    );
  }

  // Sinkronkan juga metadata author pada postingan & komentar lama agar konsisten
  const syncedName = resolveDisplayName(data as Record<string, unknown>);
  const syncedAvatar = typeof data.avatar_url === 'string' ? data.avatar_url : null;
  await Promise.allSettled([
    supabase
      .from('community_posts')
      .update({ author_name: syncedName, author_avatar_url: syncedAvatar })
      .eq('user_id', userId),
    supabase
      .from('community_comments')
      .update({ author_name: syncedName, author_avatar_url: syncedAvatar })
      .eq('user_id', userId),
  ]);

  invalidateCache(`auth:session:${userId}`);
  invalidateCache('leaderboard:');

  return formatProfilePayload(data as Record<string, unknown>);
}

export async function toggleFavoriteGame(userId: string, rawGameId: string) {
  const gameId = String(rawGameId ?? '').trim();
  if (!gameId || gameId.length > 80) {
    throw new ProfileHttpError(400, 'ID atau slug game tidak valid.');
  }

  const supabase = getSupabaseAdmin();
  const { data: current, error: readErr } = await supabase
    .from('profiles')
    .select('favorites')
    .eq('id', userId)
    .single();

  if (readErr || !current) {
    throw new ProfileHttpError(404, 'Profil pengguna tidak ditemukan.');
  }

  const list = normalizeFavorites(current.favorites);
  const exists = list.includes(gameId);
  const nextFavorites = exists
    ? list.filter((item) => item !== gameId)
    : [...list, gameId];

  const { data: updated, error: upErr } = await supabase
    .from('profiles')
    .update({
      favorites: nextFavorites,
      updated_at: new Date().toISOString(),
    })
    .eq('id', userId)
    .select('*')
    .single();

  if (upErr || !updated) {
    throw new ProfileHttpError(
      500,
      `Gagal memperbarui favorit: ${upErr?.message || 'Unknown error'}`
    );
  }

  return {
    favorited: !exists,
    profile: formatProfilePayload(updated as Record<string, unknown>),
  };
}

export async function createProfileMediaUploadUrl(
  userId: string,
  params: {
    fileName?: unknown;
    contentType?: unknown;
    fileSize?: unknown;
    mediaType?: unknown;
  }
) {
  const mediaType = params.mediaType === 'banner' ? 'banner' : 'avatar';
  const fileSize = Number(params.fileSize ?? 0);
  if (fileSize > 5 * 1024 * 1024) {
    throw new ProfileHttpError(400, 'Ukuran file maksimal 5 MB.');
  }

  const rawName = String(params.fileName ?? `${mediaType}.webp`)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 64);

  const safeName = rawName || `${mediaType}.webp`;
  const path = `profile-media/${userId}/${mediaType}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${safeName}`;

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.storage
    .from('game-assets')
    .createSignedUploadUrl(path);

  if (error || !data) {
    throw new ProfileHttpError(
      500,
      `Gagal membuat Signed Upload URL: ${error?.message || 'Unknown error'}`
    );
  }

  const { data: pub } = supabase.storage.from('game-assets').getPublicUrl(path);

  return {
    bucket: 'game-assets',
    path,
    token: data.token,
    signedUrl: data.signedUrl,
    publicUrl: pub.publicUrl,
    method: 'PUT',
    expiresIn: 3600,
  };
}
