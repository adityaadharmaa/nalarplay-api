import type { User } from '@supabase/supabase-js';
import { getSupabaseAdmin } from '../lib/supabase.js';
import { getCached, setCached } from '../lib/ttlCache.js';
import { recordDailyMissionProgress } from './missionService.js';

export class CommunityHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface AuthorProfileLite {
  id: string;
  author_name: string;
  author_avatar_url: string | null;
  is_vip: boolean;
}

type AuthorProfileMap = Record<string, AuthorProfileLite>;

interface LikeToggleResult {
  postId: string;
  liked: boolean;
  likes_count: number;
}

const inFlightLikeLocks: Record<string, Promise<LikeToggleResult>> = {};

function resolveName(row: Record<string, unknown> | undefined, fallbackEmail?: string): string {
  if (row) {
    for (const key of ['display_name', 'full_name', 'username']) {
      const val = row[key];
      if (typeof val === 'string' && val.trim()) {
        return val.trim();
      }
    }
    if (typeof row.email === 'string' && row.email.includes('@')) {
      return row.email.split('@')[0];
    }
  }
  if (fallbackEmail && fallbackEmail.includes('@')) {
    return fallbackEmail.split('@')[0];
  }
  return 'Juragan NalarPlay';
}

async function isUserAdmin(user: User | null | undefined): Promise<boolean> {
  if (!user?.id) return false;
  const email = (user.email || '').trim().toLowerCase();
  const cacheKey = `community:admin:${user.id}:${email}`;
  const cached = getCached<boolean>(cacheKey);
  if (typeof cached === 'boolean') return cached;

  const supabase = getSupabaseAdmin();
  if (email) {
    const { data: adminRow } = await supabase
      .from('admin_users')
      .select('id')
      .ilike('email', email)
      .eq('is_active', true)
      .maybeSingle();

    if (adminRow) {
      return setCached(cacheKey, true, 300_000);
    }
  }

  const { data: prof } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .maybeSingle();

  const isAdmin = prof?.role === 'admin';
  return setCached(cacheKey, isAdmin, 300_000);
}

async function fetchAuthorProfilesMap(userIds: string[]): Promise<AuthorProfileMap> {
  const map: AuthorProfileMap = {};
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  if (uniqueIds.length === 0) return map;

  const supabase = getSupabaseAdmin();
  const { data } = await supabase
    .from('profiles')
    .select('id, username, display_name, full_name, avatar_url, is_vip, email')
    .in('id', uniqueIds);

  if (Array.isArray(data)) {
    for (const row of data as Record<string, unknown>[]) {
      const id = String(row.id);
      map[id] = {
        id,
        author_name: resolveName(row),
        author_avatar_url: typeof row.avatar_url === 'string' ? row.avatar_url : null,
        is_vip: Boolean(row.is_vip),
      };
    }
  }
  return map;
}

export async function listCommunityPosts(params: {
  category?: string;
  sort?: string;
  q?: string;
  viewerUserId?: string | null;
}) {
  const supabase = getSupabaseAdmin();
  const sort = params.sort === 'popular' ? 'popular' : 'latest';
  const category = (params.category || '').trim();
  const rawQ = (params.q || '').trim();

  let query = supabase
    .from('community_posts')
    .select('*')
    .order('is_pinned', { ascending: false });

  if (sort === 'popular') {
    query = query
      .order('likes_count', { ascending: false })
      .order('created_at', { ascending: false });
  } else {
    query = query.order('created_at', { ascending: false });
  }

  if (category && category.toLowerCase() !== 'all' && category.toLowerCase() !== 'semua') {
    query = query.ilike('category', category);
  }

  if (rawQ) {
    const safeQ = rawQ.replace(/[,%()]/g, ' ').trim();
    if (safeQ) {
      query = query.or(`title.ilike.%${safeQ}%,body.ilike.%${safeQ}%`);
    }
  }

  const { data, error } = await query.limit(60);
  if (error) {
    throw new CommunityHttpError(500, `Gagal memuat postingan komunitas: ${error.message}`);
  }

  const rows = Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
  const userIds = rows.map((r) => String(r.user_id ?? ''));
  const postIds = rows.map((r) => String(r.id ?? '')).filter(Boolean);

  const [profilesMap, likedRes] = await Promise.all([
    fetchAuthorProfilesMap(userIds),
    params.viewerUserId && postIds.length > 0
      ? supabase
          .from('community_post_likes')
          .select('post_id')
          .eq('user_id', params.viewerUserId)
          .in('post_id', postIds)
      : Promise.resolve({ data: [] as { post_id: string }[] }),
  ]);

  const likedSet = new Set<string>(
    Array.isArray(likedRes.data)
      ? likedRes.data.map((r) => String((r as Record<string, unknown>).post_id))
      : []
  );

  return rows.map((row) => {
    const uid = String(row.user_id ?? '');
    const pid = String(row.id ?? '');
    const author = profilesMap[uid];
    const fallbackName =
      typeof row.author_name === 'string' && row.author_name.trim()
        ? row.author_name.trim()
        : 'Juragan NalarPlay';

    return {
      id: pid,
      user_id: uid,
      author_name: author?.author_name ?? fallbackName,
      author_avatar_url:
        author?.author_avatar_url ??
        (typeof row.author_avatar_url === 'string' ? row.author_avatar_url : null),
      is_vip: author?.is_vip ?? false,
      title: String(row.title ?? ''),
      category: String(row.category ?? 'Diskusi'),
      body: String(row.body ?? ''),
      is_pinned: Boolean(row.is_pinned),
      likes_count: Math.max(0, Math.round(Number(row.likes_count) || 0)),
      comments_count: Math.max(0, Math.round(Number(row.comments_count) || 0)),
      is_liked: likedSet.has(pid),
      created_at: String(row.created_at ?? ''),
      updated_at: String(row.updated_at ?? row.created_at ?? ''),
    };
  });
}

export async function createCommunityPost(
  user: User,
  payload: Record<string, unknown>
) {
  const rawBody = String(payload.body ?? payload.content ?? '').trim();
  if (rawBody.length < 3 || rawBody.length > 5000) {
    throw new CommunityHttpError(400, 'Isi postingan wajib 3 hingga 5.000 karakter.');
  }

  const rawTitle = String(payload.title ?? '').trim().slice(0, 150);
  const title = rawTitle || rawBody.slice(0, 64);
  const category =
    String(payload.category ?? 'Diskusi').trim().slice(0, 40) || 'Diskusi';

  const supabase = getSupabaseAdmin();
  const [adminFlag, profRes] = await Promise.all([
    isUserAdmin(user),
    supabase
      .from('profiles')
      .select('id, username, display_name, full_name, avatar_url, is_vip, email')
      .eq('id', user.id)
      .maybeSingle(),
  ]);

  const prof = (profRes.data ?? undefined) as Record<string, unknown> | undefined;
  const authorName = resolveName(prof, user.email);
  const authorAvatarUrl =
    typeof prof?.avatar_url === 'string' ? prof.avatar_url : null;
  const isPinned = adminFlag ? Boolean(payload.is_pinned ?? payload.isPinned) : false;

  const { data, error } = await supabase
    .from('community_posts')
    .insert({
      user_id: user.id,
      author_name: authorName,
      author_avatar_url: authorAvatarUrl,
      title,
      category,
      body: rawBody,
      is_pinned: isPinned,
      likes_count: 0,
      comments_count: 0,
    })
    .select('*')
    .single();

  if (error || !data) {
    throw new CommunityHttpError(
      500,
      `Gagal membuat postingan: ${error?.message || 'Unknown error'}`
    );
  }

  // Otomatis selesaikan misi harian "Posting 1 Diskusi di Komunitas" (1/1)
  await recordDailyMissionProgress(user.id, 'daily_community_post', 1).catch(() => null);

  return {
    id: String(data.id),
    user_id: user.id,
    author_name: authorName,
    author_avatar_url: authorAvatarUrl,
    is_vip: Boolean(prof?.is_vip),
    title: String(data.title ?? title),
    category: String(data.category ?? category),
    body: String(data.body ?? rawBody),
    is_pinned: Boolean(data.is_pinned),
    likes_count: 0,
    comments_count: 0,
    is_liked: false,
    created_at: String(data.created_at),
    updated_at: String(data.updated_at ?? data.created_at),
  };
}

export async function updateCommunityPost(
  user: User,
  postId: string,
  payload: Record<string, unknown>
) {
  const supabase = getSupabaseAdmin();
  const [{ data: existing, error: findErr }, adminFlag] = await Promise.all([
    supabase.from('community_posts').select('*').eq('id', postId).maybeSingle(),
    isUserAdmin(user),
  ]);

  if (findErr || !existing) {
    throw new CommunityHttpError(404, 'Postingan tidak ditemukan.');
  }

  const isOwner = String(existing.user_id) === user.id;
  if (!isOwner && !adminFlag) {
    throw new CommunityHttpError(403, 'Anda tidak memiliki izin mengedit postingan ini.');
  }

  const updateFields: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (payload.title !== undefined) {
    const t = String(payload.title ?? '').trim().slice(0, 150);
    if (!t) throw new CommunityHttpError(400, 'Judul postingan tidak boleh kosong.');
    updateFields.title = t;
  }

  if (payload.category !== undefined) {
    const cat = String(payload.category ?? '').trim().slice(0, 40);
    if (cat) updateFields.category = cat;
  }

  if (payload.body !== undefined || payload.content !== undefined) {
    const b = String(payload.body ?? payload.content ?? '').trim();
    if (b.length < 3 || b.length > 5000) {
      throw new CommunityHttpError(400, 'Isi postingan wajib 3 hingga 5.000 karakter.');
    }
    updateFields.body = b;
  }

  const incomingPinned =
    payload.is_pinned !== undefined
      ? payload.is_pinned
      : payload.isPinned !== undefined
        ? payload.isPinned
        : undefined;

  if (incomingPinned !== undefined) {
    if (!adminFlag) {
      throw new CommunityHttpError(403, 'Hanya Admin yang dapat menyematkan (pin) postingan.');
    }
    updateFields.is_pinned = Boolean(incomingPinned);
  }

  const { data: updated, error: upErr } = await supabase
    .from('community_posts')
    .update(updateFields)
    .eq('id', postId)
    .select('*')
    .single();

  if (upErr || !updated) {
    throw new CommunityHttpError(
      500,
      `Gagal memperbarui postingan: ${upErr?.message || 'Unknown error'}`
    );
  }

  const [profilesMap, likedRow] = await Promise.all([
    fetchAuthorProfilesMap([String(updated.user_id)]),
    supabase
      .from('community_post_likes')
      .select('id')
      .eq('post_id', postId)
      .eq('user_id', user.id)
      .maybeSingle(),
  ]);

  const author = profilesMap[String(updated.user_id)];

  return {
    id: String(updated.id),
    user_id: String(updated.user_id),
    author_name: author?.author_name ?? String(updated.author_name ?? 'Juragan NalarPlay'),
    author_avatar_url:
      author?.author_avatar_url ??
      (typeof updated.author_avatar_url === 'string' ? updated.author_avatar_url : null),
    is_vip: author?.is_vip ?? false,
    title: String(updated.title ?? ''),
    category: String(updated.category ?? 'Diskusi'),
    body: String(updated.body ?? ''),
    is_pinned: Boolean(updated.is_pinned),
    likes_count: Math.max(0, Math.round(Number(updated.likes_count) || 0)),
    comments_count: Math.max(0, Math.round(Number(updated.comments_count) || 0)),
    is_liked: Boolean(likedRow.data),
    created_at: String(updated.created_at),
    updated_at: String(updated.updated_at ?? updated.created_at),
  };
}

export async function deleteCommunityPost(user: User, postId: string) {
  const supabase = getSupabaseAdmin();
  const [{ data: existing, error: findErr }, adminFlag] = await Promise.all([
    supabase.from('community_posts').select('id, user_id').eq('id', postId).maybeSingle(),
    isUserAdmin(user),
  ]);

  if (findErr || !existing) {
    throw new CommunityHttpError(404, 'Postingan tidak ditemukan.');
  }

  const isOwner = String(existing.user_id) === user.id;
  if (!isOwner && !adminFlag) {
    throw new CommunityHttpError(403, 'Anda tidak memiliki izin menghapus postingan ini.');
  }

  const { error: delErr } = await supabase
    .from('community_posts')
    .delete()
    .eq('id', postId);

  if (delErr) {
    throw new CommunityHttpError(500, `Gagal menghapus postingan: ${delErr.message}`);
  }

  return { deletedId: postId };
}

export async function toggleCommunityPostLike(
  userId: string,
  postId: string
): Promise<LikeToggleResult> {
  const lockKey = `like:${userId}:${postId}`;
  const active = inFlightLikeLocks[lockKey];
  if (active) {
    return active;
  }

  const task = (async () => {
    const supabase = getSupabaseAdmin();
    const { data: post } = await supabase
      .from('community_posts')
      .select('id')
      .eq('id', postId)
      .maybeSingle();

    if (!post) {
      throw new CommunityHttpError(404, 'Postingan tidak ditemukan.');
    }

    const { data: existingLike } = await supabase
      .from('community_post_likes')
      .select('id')
      .eq('post_id', postId)
      .eq('user_id', userId)
      .maybeSingle();

    let liked = false;
    if (existingLike) {
      await supabase
        .from('community_post_likes')
        .delete()
        .eq('post_id', postId)
        .eq('user_id', userId);
      liked = false;
    } else {
      await supabase
        .from('community_post_likes')
        .insert({ post_id: postId, user_id: userId });
      liked = true;
    }

    const { count } = await supabase
      .from('community_post_likes')
      .select('id', { count: 'exact', head: true })
      .eq('post_id', postId);

    const likesCount = Math.max(0, Number(count ?? 0));
    await supabase
      .from('community_posts')
      .update({ likes_count: likesCount })
      .eq('id', postId);

    return {
      postId,
      liked,
      likes_count: likesCount,
    };
  })().finally(() => {
    delete inFlightLikeLocks[lockKey];
  });

  inFlightLikeLocks[lockKey] = task;
  return task;
}

export async function listPostComments(postId: string) {
  const supabase = getSupabaseAdmin();
  const { data: post } = await supabase
    .from('community_posts')
    .select('id')
    .eq('id', postId)
    .maybeSingle();

  if (!post) {
    throw new CommunityHttpError(404, 'Postingan tidak ditemukan.');
  }

  const { data, error } = await supabase
    .from('community_comments')
    .select('*')
    .eq('post_id', postId)
    .order('created_at', { ascending: true })
    .limit(200);

  if (error) {
    throw new CommunityHttpError(500, `Gagal memuat komentar: ${error.message}`);
  }

  const rows = Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
  const profilesMap = await fetchAuthorProfilesMap(
    rows.map((r) => String(r.user_id ?? ''))
  );

  return rows.map((row) => {
    const uid = String(row.user_id ?? '');
    const author = profilesMap[uid];
    return {
      id: String(row.id),
      post_id: postId,
      user_id: uid,
      author_name:
        author?.author_name ??
        (typeof row.author_name === 'string' && row.author_name.trim()
          ? row.author_name.trim()
          : 'Juragan NalarPlay'),
      author_avatar_url:
        author?.author_avatar_url ??
        (typeof row.author_avatar_url === 'string' ? row.author_avatar_url : null),
      is_vip: author?.is_vip ?? false,
      body: String(row.body ?? ''),
      created_at: String(row.created_at ?? ''),
    };
  });
}

export async function createPostComment(
  user: User,
  postId: string,
  payload: Record<string, unknown>
) {
  const rawBody = String(payload.body ?? payload.content ?? '').trim();
  if (rawBody.length < 1 || rawBody.length > 2000) {
    throw new CommunityHttpError(400, 'Komentar wajib 1 hingga 2.000 karakter.');
  }

  const supabase = getSupabaseAdmin();
  const [{ data: post }, profRes] = await Promise.all([
    supabase.from('community_posts').select('id').eq('id', postId).maybeSingle(),
    supabase
      .from('profiles')
      .select('id, username, display_name, full_name, avatar_url, is_vip, email')
      .eq('id', user.id)
      .maybeSingle(),
  ]);

  if (!post) {
    throw new CommunityHttpError(404, 'Postingan tidak ditemukan.');
  }

  const prof = (profRes.data ?? undefined) as Record<string, unknown> | undefined;
  const authorName = resolveName(prof, user.email);
  const authorAvatarUrl =
    typeof prof?.avatar_url === 'string' ? prof.avatar_url : null;

  const { data: inserted, error } = await supabase
    .from('community_comments')
    .insert({
      post_id: postId,
      user_id: user.id,
      author_name: authorName,
      author_avatar_url: authorAvatarUrl,
      body: rawBody,
    })
    .select('*')
    .single();

  if (error || !inserted) {
    throw new CommunityHttpError(
      500,
      `Gagal mengirim komentar: ${error?.message || 'Unknown error'}`
    );
  }

  const { count } = await supabase
    .from('community_comments')
    .select('id', { count: 'exact', head: true })
    .eq('post_id', postId);

  const commentsCount = Math.max(1, Number(count ?? 1));
  await supabase
    .from('community_posts')
    .update({ comments_count: commentsCount })
    .eq('id', postId);

  return {
    comment: {
      id: String(inserted.id),
      post_id: postId,
      user_id: user.id,
      author_name: authorName,
      author_avatar_url: authorAvatarUrl,
      is_vip: Boolean(prof?.is_vip),
      body: String(inserted.body ?? rawBody),
      created_at: String(inserted.created_at),
    },
    comments_count: commentsCount,
  };
}
