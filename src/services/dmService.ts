import { getSupabaseAdmin } from '../lib/supabase.js';

export class DmHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function resolveDisplayName(row: Record<string, unknown> | undefined): string {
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
  return 'Juragan NalarPlay';
}

export async function listDmConversations(userId: string) {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('direct_messages')
    .select('*')
    .or(`sender_id.eq.${userId},recipient_id.eq.${userId}`)
    .order('created_at', { ascending: false })
    .limit(400);

  if (error) {
    throw new DmHttpError(500, `Gagal memuat daftar percakapan: ${error.message}`);
  }

  const rows = Array.isArray(data) ? (data as Array<Record<string, unknown>>) : [];
  const convMap = new Map<
    string,
    {
      peerId: string;
      lastMessage: string;
      lastAt: string;
      unreadCount: number;
    }
  >();

  for (const row of rows) {
    const senderId = String(row.sender_id ?? '');
    const recipientId = String(row.recipient_id ?? '');
    const peerId = senderId === userId ? recipientId : senderId;
    if (!peerId) continue;

    const msgBody = String(row.body ?? row.content ?? row.message ?? '');
    const createdAt = String(row.created_at ?? '');
    const isUnreadIncoming = recipientId === userId && !Boolean(row.is_read);

    const existing = convMap.get(peerId);
    if (!existing) {
      convMap.set(peerId, {
        peerId,
        lastMessage: msgBody,
        lastAt: createdAt,
        unreadCount: isUnreadIncoming ? 1 : 0,
      });
    } else if (isUnreadIncoming) {
      existing.unreadCount += 1;
    }
  }

  const peerIds = Array.from(convMap.keys());
  const peerProfileMap = new Map<string, Record<string, unknown>>();

  if (peerIds.length > 0) {
    const { data: profiles } = await supabase
      .from('profiles')
      .select('id, username, display_name, full_name, avatar_url, is_vip, email')
      .in('id', peerIds);

    if (Array.isArray(profiles)) {
      for (const p of profiles as Array<Record<string, unknown>>) {
        peerProfileMap.set(String(p.id), p);
      }
    }
  }

  const conversations = Array.from(convMap.values()).map((item) => {
    const prof = peerProfileMap.get(item.peerId);
    return {
      peer_id: item.peerId,
      peer: {
        id: item.peerId,
        display_name: resolveDisplayName(prof),
        avatar_url: typeof prof?.avatar_url === 'string' ? prof.avatar_url : null,
        is_vip: Boolean(prof?.is_vip),
      },
      last_message: item.lastMessage,
      last_at: item.lastAt,
      unread_count: item.unreadCount,
    };
  });

  conversations.sort((a, b) => b.last_at.localeCompare(a.last_at));
  return conversations;
}

export async function getDmMessagesWithPeer(userId: string, rawPeerId: string) {
  const peerId = String(rawPeerId ?? '').trim();
  if (!UUID_REGEX.test(peerId)) {
    throw new DmHttpError(400, 'ID pengguna lawan bicara tidak valid.');
  }

  const supabase = getSupabaseAdmin();

  // Tandai pesan masuk dari peerId ke userId sebagai sudah dibaca
  await supabase
    .from('direct_messages')
    .update({
      is_read: true,
      read_at: new Date().toISOString(),
    })
    .eq('sender_id', peerId)
    .eq('recipient_id', userId)
    .eq('is_read', false);

  const [msgRes, peerRes] = await Promise.all([
    supabase
      .from('direct_messages')
      .select('*')
      .or(
        `and(sender_id.eq.${userId},recipient_id.eq.${peerId}),and(sender_id.eq.${peerId},recipient_id.eq.${userId})`
      )
      .order('created_at', { ascending: true })
      .limit(150),
    supabase
      .from('profiles')
      .select('id, username, display_name, full_name, avatar_url, is_vip, email')
      .eq('id', peerId)
      .maybeSingle(),
  ]);

  if (msgRes.error) {
    throw new DmHttpError(500, `Gagal memuat riwayat pesan: ${msgRes.error.message}`);
  }

  const peerProf = (peerRes.data ?? undefined) as Record<string, unknown> | undefined;
  const rows = Array.isArray(msgRes.data)
    ? (msgRes.data as Array<Record<string, unknown>>)
    : [];

  const messages = rows.map((row) => ({
    id: String(row.id),
    sender_id: String(row.sender_id),
    recipient_id: String(row.recipient_id),
    body: String(row.body ?? row.content ?? row.message ?? ''),
    is_read: Boolean(row.is_read) || String(row.sender_id) === peerId,
    created_at: String(row.created_at ?? ''),
  }));

  return {
    peer: {
      id: peerId,
      display_name: resolveDisplayName(peerProf),
      avatar_url: typeof peerProf?.avatar_url === 'string' ? peerProf.avatar_url : null,
      is_vip: Boolean(peerProf?.is_vip),
    },
    messages,
  };
}

export async function sendDmMessage(
  senderId: string,
  payload: Record<string, unknown>
) {
  const recipientId = String(
    payload.recipient_id ?? payload.recipientId ?? payload.toUserId ?? ''
  ).trim();

  if (!UUID_REGEX.test(recipientId)) {
    throw new DmHttpError(400, 'recipient_id tidak valid.');
  }
  if (recipientId === senderId) {
    throw new DmHttpError(400, 'Tidak dapat mengirim pesan ke akun sendiri.');
  }

  const body = String(payload.body ?? payload.content ?? payload.message ?? '').trim();
  if (body.length < 1 || body.length > 2000) {
    throw new DmHttpError(400, 'Isi pesan wajib 1 hingga 2.000 karakter.');
  }

  const supabase = getSupabaseAdmin();
  const { data: recipient } = await supabase
    .from('profiles')
    .select('id')
    .eq('id', recipientId)
    .maybeSingle();

  if (!recipient) {
    throw new DmHttpError(404, 'Pengguna penerima pesan tidak ditemukan.');
  }

  const { data: inserted, error } = await supabase
    .from('direct_messages')
    .insert({
      sender_id: senderId,
      recipient_id: recipientId,
      body,
      is_read: false,
    })
    .select('*')
    .single();

  if (error || !inserted) {
    throw new DmHttpError(
      500,
      `Gagal mengirim pesan: ${error?.message || 'Unknown error'}`
    );
  }

  return {
    id: String(inserted.id),
    sender_id: senderId,
    recipient_id: recipientId,
    body: String(inserted.body ?? body),
    is_read: false,
    created_at: String(inserted.created_at),
  };
}
