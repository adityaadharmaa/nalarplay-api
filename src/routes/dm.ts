import { Hono } from 'hono';
import type { AppEnv } from '../types/hono.js';
import { requireAuth } from '../middleware/auth.js';
import {
  DmHttpError,
  getDmMessagesWithPeer,
  listDmConversations,
  sendDmMessage,
} from '../services/dmService.js';

type HttpStatus = 400 | 401 | 403 | 404 | 500;

export const dmRoutes = new Hono<AppEnv>();

// GET /dm/conversations
dmRoutes.get('/conversations', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    const conversations = await listDmConversations(user.id);
    return c.json({
      ok: true,
      total: conversations.length,
      conversations,
    });
  } catch (err) {
    if (err instanceof DmHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    return c.json({ ok: false, error: 'Gagal memuat percakapan.' }, 500);
  }
});

// GET /dm/messages/:peerId
dmRoutes.get('/messages/:peerId', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    const peerId = c.req.param('peerId') ?? '';
    if (!peerId) {
      return c.json({ ok: false, error: 'ID pengguna lawan bicara tidak valid.' }, 400);
    }
    const result = await getDmMessagesWithPeer(user.id, peerId);
    return c.json({
      ok: true,
      peer: result.peer,
      total: result.messages.length,
      messages: result.messages,
    });
  } catch (err) {
    if (err instanceof DmHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    return c.json({ ok: false, error: 'Gagal memuat riwayat pesan.' }, 500);
  }
});

// POST /dm/messages
dmRoutes.post('/messages', requireAuth, async (c) => {
  try {
    const user = c.get('user');
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const message = await sendDmMessage(user.id, body);
    return c.json({ ok: true, message });
  } catch (err) {
    if (err instanceof DmHttpError) {
      return c.json({ ok: false, error: err.message }, err.status as HttpStatus);
    }
    return c.json({ ok: false, error: 'Gagal mengirim pesan.' }, 500);
  }
});
