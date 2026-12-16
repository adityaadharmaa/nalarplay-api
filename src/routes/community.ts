import { Hono } from 'hono';
import type { User } from '@supabase/supabase-js';
import type { AppEnv } from '../types/hono.js';
import { optionalAuth, requireAuth } from '../middleware/auth.js';
import {
  CommunityHttpError,
  createCommunityPost,
  createPostComment,
  deleteCommunityPost,
  listCommunityPosts,
  listPostComments,
  toggleCommunityPostLike,
  updateCommunityPost,
} from '../services/communityService.js';

type HttpStatus = 400 | 401 | 403 | 404 | 409 | 429 | 500;

export const communityRoutes = new Hono<AppEnv>();

// GET /community/posts
communityRoutes.get('/posts', optionalAuth, async (c) => {
  try {
    const viewer = c.get('user') as User | null | undefined;
    const posts = await listCommunityPosts({
      category: c.req.query('category'),
      sort: c.req.query('sort'),
      q: c.req.query('q'),
      viewerUserId: viewer?.id ?? null,
    });
    return c.json({
      ok: true,
      total: posts.length,
      posts,
    });
  } catch (err) {
    if (err instanceof CommunityHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    return c.json({ ok: false, error: 'Gagal memuat postingan komunitas.' }, 500);
  }
});

// POST /community/posts
communityRoutes.post('/posts', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const post = await createCommunityPost(user, body);
    return c.json({ ok: true, post });
  } catch (err) {
    if (err instanceof CommunityHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    return c.json({ ok: false, error: 'Gagal membuat postingan komunitas.' }, 500);
  }
});

// PATCH /community/posts/:id
communityRoutes.patch('/posts/:id', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    const postId = c.req.param('id') ?? '';
    if (!postId) {
      return c.json({ ok: false, error: 'ID postingan tidak valid.' }, 400);
    }
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const post = await updateCommunityPost(user, postId, body);
    return c.json({ ok: true, post });
  } catch (err) {
    if (err instanceof CommunityHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    return c.json({ ok: false, error: 'Gagal memperbarui postingan.' }, 500);
  }
});

// DELETE /community/posts/:id
communityRoutes.delete('/posts/:id', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    const postId = c.req.param('id') ?? '';
    if (!postId) {
      return c.json({ ok: false, error: 'ID postingan tidak valid.' }, 400);
    }
    const result = await deleteCommunityPost(user, postId);
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof CommunityHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    return c.json({ ok: false, error: 'Gagal menghapus postingan.' }, 500);
  }
});

// POST /community/posts/:id/like
communityRoutes.post('/posts/:id/like', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    const postId = c.req.param('id') ?? '';
    if (!postId) {
      return c.json({ ok: false, error: 'ID postingan tidak valid.' }, 400);
    }
    const result = await toggleCommunityPostLike(user.id, postId);
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof CommunityHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    return c.json({ ok: false, error: 'Gagal memproses suka postingan.' }, 500);
  }
});

// GET /community/posts/:id/comments
communityRoutes.get('/posts/:id/comments', async (c) => {
  try {
    const postId = c.req.param('id') ?? '';
    if (!postId) {
      return c.json({ ok: false, error: 'ID postingan tidak valid.' }, 400);
    }
    const comments = await listPostComments(postId);
    return c.json({
      ok: true,
      postId,
      total: comments.length,
      comments,
    });
  } catch (err) {
    if (err instanceof CommunityHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    return c.json({ ok: false, error: 'Gagal memuat komentar.' }, 500);
  }
});

// POST /community/posts/:id/comments
communityRoutes.post('/posts/:id/comments', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    const postId = c.req.param('id') ?? '';
    if (!postId) {
      return c.json({ ok: false, error: 'ID postingan tidak valid.' }, 400);
    }
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const result = await createPostComment(user, postId, body);
    return c.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof CommunityHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    return c.json({ ok: false, error: 'Gagal mengirim komentar.' }, 500);
  }
});
