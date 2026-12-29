/* ✉️ 簡易 DM — 有料会員どうしの 1 対 1。テキストだけ、30 日で消える（2026-10-27 オーナー「DM だけ 1 か月に」。チャットは 24 時間のまま）。
 *
 *   - 表は dm_messages / dm_read_state（db.ts）。chat_messages は使わない。
 *   - 読めるのは当事者 2 人だけ。送り主は常にサーバの認証（セッション / アプリの鍵）から決める
 *     （クライアントが送ってくる「誰から」は一切信じない）。
 *   - 応答・配信の DTO にメールは入れない（相手は users.user_id。lib/agent-chat.ts と同じ決まり）。
 *   - 送信は 1 人あたり 1 時間 60 件まで（Web とアプリで共通のカウンタ）、本文はチャットと同じ上限。
 *   - 届いたら相手に通知（push-notify.ts の pushDm）、両者の配信（personal-live.ts）に流す。
 *   - DM_ENABLED（feature-flag.ts と同じ書き方）で出す人を決める。相手も対象でないと送れない。
 * ブロックと通報（オーナー 2026-12-28。10-24 の「持たない」を変えた）: どちらかがブロックしていれば送信・編集・
 * リアクションは両方向とも止まり、ブロックした側では会話ごと隠れる（外せば 30 日以内のものは戻る）。lib/blocks.ts・reports.ts。 */

/** 送れないとき（会員でなくなった・ブロック中）の文。どちらかは分けて伝えない。 */
export const DM_CANNOT_SEND = "この人にはいま DM を送れません";
import { pool } from "./db";
import { gravatarUrl, SYSTEM_EMAIL } from "./posts";
import { resolveDisplayNames } from "./display-name";
import { emailToUserIds, ensureUserId, userIdToEmail } from "./user";
import { CHAT_BODY_LIMIT } from "./chat-optimistic";
import { featureEnabledFor } from "./feature-flag";
import { emitPersonal } from "./personal-live";
import { pushDm, syncRead } from "./push-notify";
import { allUploadedBy, parseDmImages, purgeDmMedia, DM_MAX_IMAGES } from "./dm-media";
import { blockersByAuthor, hasBlocked, notBlockedSql, pairBlocked } from "./blocks";
import { getReactions, toggleReaction, type ReactionSummary } from "./reactions";

export const DM_FLAG = "DM_ENABLED";
export function dmEnabledFor(email: string | null | undefined): boolean {
  return featureEnabledFor(DM_FLAG, email);
}

/** DM は送ってからこの時間で消える。 */
export const DM_TTL = "30 days";
export const DM_TTL_HOURS = 30 * 24;
/** 本文の上限（チャットと同じ）。 */
export const DM_MAX_BODY = CHAT_BODY_LIMIT;
/** 送信の上限（1 人あたり）。 */
export const DM_RATE_LIMIT = 60;
export const DM_RATE_WINDOW = "1 hour";
/** 1 回に返す会話の件数の上限。 */
export const DM_PAGE_LIMIT = 200;
/** 会話の一覧の上限。 */
export const DM_CONVERSATIONS_LIMIT = 100;

export class DmError extends Error {
  constructor(
    public status: number,
    public code: "invalid_request" | "not_found" | "forbidden" | "rate_limited",
    message: string,
    public retryAfter?: number
  ) {
    super(message);
  }
}

/** 認証済みの本人（Web: セッション、アプリ: 鍵）。 */
export type DmActor = { email: string; userId: string };

export type DmPeer = { user_id: string; name: string | null; avatar: string | null };

export type DmMessageDto = {
  id: number;
  /** 送った人・受け取った人（users.user_id）。 */
  from_id: string;
  to_id: string;
  /** この DTO を見る人から見た相手（会話の鍵）。 */
  peer_id: string;
  body: string;
  /** 付けた写真（/api/media/dm-…、最大 4 枚。写真だけなら body は ""）。見られるのは当事者だけ。 */
  images: string[];
  created_at: string;
  /** 見る人が送ったものか。 */
  is_author: boolean;
  /** 送った本人が直した（チャットと同じ「タイポを修正」、「編集済み」と出す）。 */
  edited: boolean;
  edited_at: string | null;
  /** リアクション（チャットと同じ形。mine は見る人から見て）。一覧の last_message などでは空。 */
  reactions: ReactionSummary[];
  /** 送った本人の端末にだけ返す（楽観的に出した吹き出しと突き合わせる）。 */
  client_id?: string;
};

export type DmConversationDto = {
  peer: DmPeer;
  last_message: DmMessageDto;
  unread_count: number;
};

type DmRow = {
  id: number;
  sender_email: string;
  recipient_email: string;
  body: string;
  images?: string[] | null;
  created_at: Date | string;
  edited_at?: Date | string | null;
};

export function normEmail(e: string): string {
  return (e || "").trim().toLowerCase();
}

/** 本文の正規化と検証（チャットと同じ: 改行をそろえ、前後の空白を落とし、空・長すぎは不可）。 */
export function normalizeDmBody(raw: unknown): { ok: true; body: string } | { ok: false; error: "empty" | "too long" } {
  const body = (typeof raw === "string" ? raw : "").replace(/\r\n/g, "\n").trim();
  if (!body) return { ok: false, error: "empty" };
  if (body.length > DM_MAX_BODY) return { ok: false, error: "too long" };
  return { ok: true, body };
}

/** users.user_id の形（12 文字の英数字。少し広めに受ける）。 */
const USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export function validPeerId(v: unknown): v is string {
  return typeof v === "string" && USER_ID_RE.test(v);
}

const CLIENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export function normalizeDmClientId(v: unknown): string | null {
  return typeof v === "string" && CLIENT_ID_RE.test(v) ? v : null;
}

/** 行 → 見る人ごとの DTO（純粋関数）。ids: email → user_id。 */
export function toDmDto(
  r: DmRow,
  viewerEmail: string,
  ids: Map<string, string>,
  clientId?: string | null,
  reactions: ReactionSummary[] = []
): DmMessageDto {
  const from = normEmail(r.sender_email);
  const to = normEmail(r.recipient_email);
  const mine = from === normEmail(viewerEmail);
  const fromId = ids.get(from) ?? "";
  const toId = ids.get(to) ?? "";
  const dto: DmMessageDto = {
    id: r.id,
    from_id: fromId,
    to_id: toId,
    peer_id: mine ? toId : fromId,
    body: r.body,
    images: r.images ?? [],
    created_at: new Date(r.created_at).toISOString(),
    is_author: mine,
    edited: !!r.edited_at,
    edited_at: r.edited_at ? new Date(r.edited_at).toISOString() : null,
    reactions,
  };
  if (mine && clientId) dto.client_id = clientId;
  return dto;
}

export function peerDto(email: string, userId: string, names: Map<string, string | null>): DmPeer {
  // ビーグルからの DM（リマインド。lib/beagle-reminders.ts）は「ビーグル」と出す。
  if (normEmail(email) === SYSTEM_EMAIL) return { user_id: userId, name: "ビーグル", avatar: gravatarUrl(email) };
  return { user_id: userId, name: names.get(email) ?? null, avatar: gravatarUrl(email) };
}

/** 相手の user_id → 相手（自分・B-guru・知らない人は不可）。`readOnly`: 読む・既読にするだけなら、ビーグル（B-guru の
 *  システム、🐶 リマインドの DM）との会話も開ける（送ることはできない）。 */
async function resolvePeer(actor: DmActor, peerId: unknown, readOnly = false): Promise<{ email: string; userId: string }> {
  if (!validPeerId(peerId)) throw new DmError(400, "invalid_request", "相手が不正です");
  const email = await userIdToEmail(peerId);
  if (!email || (normEmail(email) === SYSTEM_EMAIL && !readOnly)) throw new DmError(404, "not_found", "相手が見つかりません");
  if (normEmail(email) === normEmail(actor.email) || peerId === actor.userId) {
    throw new DmError(400, "invalid_request", "自分には送れません");
  }
  return { email: normEmail(email), userId: peerId };
}

/** 相手がいま会員としてログインしているか（有効なセッションか、失効していないアプリの鍵がある）。
 *  会員が終わると鍵は失効し（agent-auth.ts）、セッションも切れるので、これを会員の目印にする。 */
export async function isActiveMember(email: string): Promise<boolean> {
  const r = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM sessions WHERE lower(email) = $1 AND expires_at > now())
         OR EXISTS (SELECT 1 FROM agent_tokens WHERE lower(email) = $1 AND revoked_at IS NULL AND expires_at > now()) AS ok`,
    [normEmail(email)]
  );
  return !!r.rows[0]?.ok;
}

/** 送信の回数制限（1 人あたり・固定窓。rate_limits を共用、鍵は dm:<email>）。 */
export async function checkDmRate(email: string): Promise<{ allowed: boolean; retryAfter: number }> {
  const res = await pool.query(
    `INSERT INTO rate_limits (key, window_start, count)
     VALUES ($1, now(), 1)
     ON CONFLICT (key) DO UPDATE SET
       window_start = CASE WHEN rate_limits.window_start < now() - ($2::text)::interval
                           THEN now() ELSE rate_limits.window_start END,
       count = CASE WHEN rate_limits.window_start < now() - ($2::text)::interval
                    THEN 1 ELSE rate_limits.count + 1 END
     RETURNING count, window_start`,
    [`dm:${normEmail(email)}`, DM_RATE_WINDOW]
  );
  const count = Number(res.rows[0].count);
  if (count <= DM_RATE_LIMIT) return { allowed: true, retryAfter: 0 };
  const started = new Date(res.rows[0].window_start).getTime();
  return { allowed: false, retryAfter: Math.max(1, Math.ceil((started + 3600_000 - Date.now()) / 1000)) };
}

/** 未読の合計（自分宛てで、相手ごとの既読より新しく、30 日以内）。 */
export async function getDmUnreadTotal(email: string): Promise<number> {
  const me = normEmail(email);
  const r = await pool.query(
    `SELECT count(*)::int AS c
       FROM dm_messages m
       LEFT JOIN dm_read_state s ON s.email = $1 AND s.peer_email = m.sender_email
      WHERE m.recipient_email = $1
        AND m.created_at >= now() - ($2::text)::interval
        AND m.id > COALESCE(s.last_read_id, 0)
        AND ${notBlockedSql("$1", "m.sender_email")}`,
    [me, DM_TTL]
  );
  return r.rows[0]?.c ?? 0;
}

/** 会話の一覧（新しい順）と未読の合計。 */
export async function listDmConversations(actor: DmActor): Promise<{ conversations: DmConversationDto[]; unread_count: number }> {
  const me = normEmail(actor.email);
  const r = await pool.query(
    `WITH mine AS (
       SELECT id, sender_email, recipient_email, body, images, created_at, edited_at,
              CASE WHEN sender_email = $1 THEN recipient_email ELSE sender_email END AS peer
         FROM dm_messages
        WHERE (sender_email = $1 OR recipient_email = $1)
          AND created_at >= now() - ($2::text)::interval
     ), last AS (
       SELECT DISTINCT ON (peer) * FROM mine WHERE ${notBlockedSql("$1", "mine.peer")} ORDER BY peer, id DESC
     ), unread AS (
       SELECT m.peer, count(*)::int AS c
         FROM mine m
         LEFT JOIN dm_read_state s ON s.email = $1 AND s.peer_email = m.peer
        WHERE m.recipient_email = $1 AND m.id > COALESCE(s.last_read_id, 0)
        GROUP BY m.peer
     )
     SELECT last.*, COALESCE(unread.c, 0)::int AS unread
       FROM last LEFT JOIN unread ON unread.peer = last.peer
      ORDER BY last.id DESC
      LIMIT $3`,
    [me, DM_TTL, DM_CONVERSATIONS_LIMIT]
  );
  const rows = r.rows as (DmRow & { peer: string; unread: number })[];
  const emails = [me, ...rows.map((x) => x.peer)];
  const [ids, names] = await Promise.all([emailToUserIds(emails), resolveDisplayNames(rows.map((x) => x.peer))]);
  const conversations: DmConversationDto[] = [];
  let total = 0;
  for (const row of rows) {
    const peerId = ids.get(row.peer);
    if (!peerId) continue; // user_id の無い相手（ありえないが、出さない）
    total += row.unread;
    conversations.push({
      peer: peerDto(row.peer, peerId, names),
      last_message: toDmDto(row, me, ids),
      unread_count: row.unread,
    });
  }
  return { conversations, unread_count: total };
}

/** 1 つの会話（古い→新しい、30 日以内）。読むのは当事者だけ（自分が入っている行しか引かない）。 */
export async function listDmMessages(
  actor: DmActor,
  peerId: unknown,
  opts: { before?: number; limit?: number } = {}
): Promise<{ peer: DmPeer; messages: DmMessageDto[]; unread_count: number; last_read_id: number; can_send: boolean; blocked?: true }> {
  const peer = await resolvePeer(actor, peerId, true);
  const me = normEmail(actor.email);
  if (await hasBlocked(me, peer.email)) {
    // ⃠ 自分がブロック中: 会話は出さない（外すと戻る）。
    const names = await resolveDisplayNames([peer.email]);
    return { peer: peerDto(peer.email, peer.userId, names), messages: [], unread_count: 0, last_read_id: 0, can_send: false, blocked: true };
  }
  const limit = Math.min(Math.max(opts.limit ?? DM_PAGE_LIMIT, 1), DM_PAGE_LIMIT);
  const [res, read, names, canSend] = await Promise.all([
    pool.query(
      `SELECT id, sender_email, recipient_email, body, images, created_at, edited_at
         FROM dm_messages
        WHERE ((sender_email = $1 AND recipient_email = $2) OR (sender_email = $2 AND recipient_email = $1))
          AND created_at >= now() - ($3::text)::interval
          AND ($4::int IS NULL OR id < $4)
        ORDER BY id DESC
        LIMIT $5`,
      [me, peer.email, DM_TTL, opts.before ?? null, limit]
    ),
    pool.query(`SELECT last_read_id FROM dm_read_state WHERE email = $1 AND peer_email = $2`, [me, peer.email]),
    resolveDisplayNames([peer.email]),
    peer.email === SYSTEM_EMAIL ? false : canReach(me, peer.email), // ビーグルへは送れない
  ]);
  const ids = new Map<string, string>([
    [me, actor.userId],
    [peer.email, peer.userId],
  ]);
  const rows = (res.rows as DmRow[]).reverse();
  const lastRead = Number(read.rows[0]?.last_read_id ?? 0);
  const reacts = await getReactions("dm", rows.map((r) => r.id), me);
  const messages = rows.map((r) => toDmDto(r, me, ids, null, reacts.get(r.id) ?? []));
  const unread = messages.filter((m) => !m.is_author && m.id > lastRead).length;
  return { peer: peerDto(peer.email, peer.userId, names), messages, unread_count: unread, last_read_id: lastRead, can_send: canSend };
}

/** 1 対 1 で送れる相手か（会員としてログイン中で、どちらもブロックしていない）。 */
async function canReach(me: string, peer: string): Promise<boolean> {
  const [ok, blocked] = await Promise.all([peerCanReceive(peer), pairBlocked(me, peer)]);
  return ok && !blocked;
}

async function peerCanReceive(email: string): Promise<boolean> {
  if (!dmEnabledFor(email)) return false;
  return isActiveMember(email);
}

/** 1 件（通知の本文を端末が読むとき）。当事者でなければ null。 */
export async function getDmMessage(actor: DmActor, id: number): Promise<{ message: DmMessageDto; peer: DmPeer } | null> {
  const me = normEmail(actor.email);
  const r = await pool.query(
    `SELECT id, sender_email, recipient_email, body, images, created_at, edited_at
       FROM dm_messages
      WHERE id = $1 AND (sender_email = $2 OR recipient_email = $2)
        AND created_at >= now() - ($3::text)::interval`,
    [id, me, DM_TTL]
  );
  const row = r.rows[0] as DmRow | undefined;
  if (!row) return null;
  const peerEmail = normEmail(row.sender_email) === me ? normEmail(row.recipient_email) : normEmail(row.sender_email);
  if (await hasBlocked(me, peerEmail)) return null;
  const [ids, names] = await Promise.all([emailToUserIds([me, peerEmail]), resolveDisplayNames([peerEmail])]);
  ids.set(me, actor.userId);
  const peerId = ids.get(peerEmail);
  if (!peerId) return null;
  const reacts = await getReactions("dm", [row.id], me);
  return { message: toDmDto(row, me, ids, null, reacts.get(row.id) ?? []), peer: peerDto(peerEmail, peerId, names) };
}

/** 既読を進める（単調）。自分のほかの端末にも知らせる。返り値は未読の合計。 */
export async function markDmRead(actor: DmActor, peerId: unknown, lastReadId: unknown): Promise<{ unread_count: number }> {
  const peer = await resolvePeer(actor, peerId, true);
  const n = Number(lastReadId);
  if (!Number.isInteger(n) || n < 0 || n > 2147483647) throw new DmError(400, "invalid_request", "last_read_id が不正です");
  const me = normEmail(actor.email);
  const r = await pool.query(
    `INSERT INTO dm_read_state (email, peer_email, last_read_id, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (email, peer_email) DO UPDATE SET
       last_read_id = GREATEST(dm_read_state.last_read_id, EXCLUDED.last_read_id),
       updated_at = now()
     RETURNING last_read_id`,
    [me, peer.email, n]
  );
  const unread = await getDmUnreadTotal(me);
  emitPersonal(me, { type: "dm", data: { action: "read", peer_id: peer.userId, last_read_id: n, unread_count: unread } });
  // ほかの端末に残っているこの人の DM の知らせを消す（read_sync）。
  const upTo = Number(r.rows[0]?.last_read_id ?? n);
  void syncRead(me, { scope: "dm", peer_id: peer.userId, up_to: upTo }).catch((e) => console.error("[sync] dm:", (e as Error)?.message));
  return { unread_count: unread };
}

/** 同じ client_id の再送（応答が届かなかった）を 2 重に入れない（chat.ts の sendChatMessage と同じ考え方）。 */
const SEND_DEDUP_TTL_MS = 10 * 60_000;
const SEND_DEDUP_MAX = 2000;
const recentSends = new Map<string, { at: number; p: Promise<DmMessageDto> }>();

/** 送る。返り値は送り主から見た DTO。 */
export async function sendDm(
  actor: DmActor,
  peerId: unknown,
  rawBody: unknown,
  rawClientId: unknown = null,
  rawImages: unknown = null
): Promise<DmMessageDto> {
  const images = await checkDmImages(actor.email, rawImages);
  const checked = normalizeDmBody(rawBody);
  // 写真だけ（本文なし）も送れる。
  const body = checked.ok ? checked.body : checked.error === "empty" && images.length > 0 ? "" : null;
  if (body == null) {
    throw new DmError(400, "invalid_request", !checked.ok && checked.error === "empty" ? "本文が空です" : `本文が長すぎます（${DM_MAX_BODY} 文字まで）`);
  }
  const clientId = normalizeDmClientId(rawClientId);
  if (!clientId) return insertDm(actor, peerId, body, null, images);
  const now = Date.now();
  for (const [k, v] of recentSends) {
    if (recentSends.size <= SEND_DEDUP_MAX && now - v.at < SEND_DEDUP_TTL_MS) break;
    recentSends.delete(k);
  }
  const key = `${normEmail(actor.email)}\u0000${clientId}`;
  const hit = recentSends.get(key);
  if (hit && now - hit.at < SEND_DEDUP_TTL_MS) return { ...(await hit.p) };
  const p = insertDm(actor, peerId, body, clientId, images);
  recentSends.set(key, { at: now, p });
  try {
    return await p;
  } catch (e) {
    recentSends.delete(key);
    throw e;
  }
}

/** 付ける写真を確かめる（形・枚数、送り主が上げたものか）。✉️ と 👥 で共通。 */
export async function checkDmImages(email: string, raw: unknown): Promise<string[]> {
  const images = parseDmImages(raw);
  if (!images) throw new DmError(400, "invalid_request", `写真が不正です（${DM_MAX_IMAGES} 枚まで）`);
  if (!(await allUploadedBy(email, images))) throw new DmError(400, "invalid_request", "写真が不正です");
  return images;
}

async function insertDm(actor: DmActor, peerId: unknown, body: string, clientId: string | null, images: string[] = []): Promise<DmMessageDto> {
  const me = normEmail(actor.email);
  if (!dmEnabledFor(me)) throw new DmError(403, "forbidden", "DM はまだ使えません");
  const peer = await resolvePeer(actor, peerId);
  if (!(await canReach(me, peer.email))) throw new DmError(403, "forbidden", DM_CANNOT_SEND);
  const rate = await checkDmRate(me);
  if (!rate.allowed) throw new DmError(429, "rate_limited", "DM を送りすぎです。しばらく待ってください", rate.retryAfter);

  const ins = await pool.query(
    `INSERT INTO dm_messages (sender_email, recipient_email, body, images) VALUES ($1, $2, $3, $4::text[])
     RETURNING id, sender_email, recipient_email, body, images, created_at, edited_at`,
    [me, peer.email, body, images]
  );
  const row = ins.rows[0] as DmRow;
  const ids = new Map<string, string>([
    [me, actor.userId],
    [peer.email, peer.userId],
  ]);
  // 送ったら、その会話はそこまで見たことにする。
  await pool
    .query(
      `INSERT INTO dm_read_state (email, peer_email, last_read_id, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (email, peer_email) DO UPDATE SET last_read_id = GREATEST(dm_read_state.last_read_id, EXCLUDED.last_read_id), updated_at = now()`,
      [me, peer.email, row.id]
    )
    .catch((e) => console.error("dm read after send:", (e as Error)?.message));

  const mine = toDmDto(row, me, ids, clientId);
  const names = await resolveDisplayNames([me, peer.email]).catch(() => new Map<string, string | null>());
  // 送り主のほかの端末（client_id つき）と、相手（未読の合計つき）へ。
  emitPersonal(me, { type: "dm", data: { action: "create", message: mine, peer: peerDto(peer.email, peer.userId, names) } });
  void (async () => {
    const unread = await getDmUnreadTotal(peer.email).catch(() => null);
    emitPersonal(peer.email, {
      type: "dm",
      data: {
        action: "create",
        message: toDmDto(row, peer.email, ids),
        peer: peerDto(me, actor.userId, names),
        ...(unread != null ? { unread_count: unread } : {}),
      },
    });
  })();
  void pushDm(peer.email, row.id, actor.userId).catch((e) => console.error("dm push:", (e as Error)?.message));
  return mine;
}

/** ビーグルから 1 人へ（🐶 リマインド、docs/beagle-reminders-spec.md）。送り主は B-guru のシステム。相手の端末へ即時の知らせと push。
 *  ビーグルへは返信できない（resolvePeer がシステムを断る）。 */
export async function sendSystemDm(recipientEmail: string, rawBody: string): Promise<number | null> {
  const to = normEmail(recipientEmail);
  if (!dmEnabledFor(to)) return null;
  const body = rawBody.slice(0, DM_MAX_BODY);
  const ins = await pool.query(
    `INSERT INTO dm_messages (sender_email, recipient_email, body) VALUES ($1, $2, $3)
     RETURNING id, sender_email, recipient_email, body, images, created_at, edited_at`,
    [SYSTEM_EMAIL, to, body]
  );
  const row = ins.rows[0] as DmRow;
  await ensureUserId(SYSTEM_EMAIL); // 端末が送り主を「ビーグル」として出すのに要る
  const ids = await emailToUserIds([SYSTEM_EMAIL, to]);
  const sysId = ids.get(SYSTEM_EMAIL) ?? "";
  const unread = await getDmUnreadTotal(to).catch(() => null);
  emitPersonal(to, {
    type: "dm",
    data: { action: "create", message: toDmDto(row, to, ids), peer: peerDto(SYSTEM_EMAIL, sysId, new Map()), ...(unread != null ? { unread_count: unread } : {}) },
  });
  void pushDm(to, row.id, sysId).catch((e) => console.error("dm push (beagle):", (e as Error)?.message));
  return row.id;
}

/** 編集・リアクションの対象の 1 件（当事者で、30 日以内）。無ければ 404。 */
async function loadOwnPairMessage(actor: DmActor, rawId: unknown): Promise<DmRow> {
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) throw new DmError(400, "invalid_request", "不正な ID です");
  const me = normEmail(actor.email);
  const r = await pool.query(
    `SELECT id, sender_email, recipient_email, body, images, created_at, edited_at
       FROM dm_messages
      WHERE id = $1 AND (sender_email = $2 OR recipient_email = $2)
        AND created_at >= now() - ($3::text)::interval`,
    [id, me, DM_TTL]
  );
  const row = r.rows[0] as DmRow | undefined;
  if (!row) throw new DmError(404, "not_found", "DM が見つかりません");
  // ⃠ 編集もリアクションも相手に届くので、ブロック中は止める（古い DM を書き換えて新しい文を送れないように）。
  if (await pairBlocked(row.sender_email, row.recipient_email)) throw new DmError(403, "forbidden", DM_CANNOT_SEND);
  return row;
}

/** 当事者 2 人の email → user_id。 */
async function pairIds(row: DmRow): Promise<Map<string, string>> {
  const a = normEmail(row.sender_email);
  const b = normEmail(row.recipient_email);
  if (a === SYSTEM_EMAIL || b === SYSTEM_EMAIL) await ensureUserId(SYSTEM_EMAIL);
  return emailToUserIds([a, b]);
}

/** ✏️ 自分の発言を直す（チャットの「タイポを修正」と同じ）。本文だけ、写真はそのまま。写真があれば本文を空にもできる。
 *  当事者 2 人の画面に `action: "edit"` で知らせる（push はしない）。 */
export async function editDm(actor: DmActor, rawId: unknown, rawBody: unknown): Promise<DmMessageDto> {
  const me = normEmail(actor.email);
  if (!dmEnabledFor(me)) throw new DmError(403, "forbidden", "DM はまだ使えません");
  const row = await loadOwnPairMessage(actor, rawId);
  if (normEmail(row.sender_email) !== me) throw new DmError(403, "forbidden", "自分の DM だけ直せます");
  const rate = await checkEditRate(me);
  if (!rate.allowed) throw new DmError(429, "rate_limited", "編集が多すぎます。しばらく待ってください", rate.retryAfter);
  const checked = normalizeDmBody(rawBody);
  const body = checked.ok ? checked.body : checked.error === "empty" && (row.images?.length ?? 0) > 0 ? "" : null;
  if (body == null) {
    throw new DmError(400, "invalid_request", !checked.ok && checked.error === "empty" ? "本文が空です" : `本文が長すぎます（${DM_MAX_BODY} 文字まで）`);
  }
  const up = await pool.query(
    `UPDATE dm_messages SET body = $2, edited_at = now()
      WHERE id = $1 AND sender_email = $3 AND created_at >= now() - ($4::text)::interval
      RETURNING id, sender_email, recipient_email, body, images, created_at, edited_at`,
    [row.id, body, me, DM_TTL]
  );
  const next = up.rows[0] as DmRow | undefined;
  if (!next) throw new DmError(404, "not_found", "DM が見つかりません");
  const ids = await pairIds(next);
  ids.set(me, actor.userId);
  const peer = normEmail(next.recipient_email);
  const reacts = await Promise.all([getReactions("dm", [next.id], me), getReactions("dm", [next.id], peer)]);
  const mine = toDmDto(next, me, ids, null, reacts[0].get(next.id) ?? []);
  emitPersonal(me, { type: "dm", data: { action: "edit", message: mine } });
  emitPersonal(peer, { type: "dm", data: { action: "edit", message: toDmDto(next, peer, ids, null, reacts[1].get(next.id) ?? []) } });
  return mine;
}

/** 管理者が消した発言の代わりに、開いている画面へ流す文。 */
export const REMOVED_BY_ADMIN = "（管理者が消しました）";

/** 通報された DM を消す（lib/reports.ts）。開いている画面には「編集」の形で流す（消す合図を知らない前からのアプリにも効く）。 */
export async function removeDmByAdmin(id: number, author: string): Promise<void> {
  const r = await pool.query(
    `DELETE FROM dm_messages WHERE id = $1 AND sender_email = $2 RETURNING id, sender_email, recipient_email, body, images, created_at, edited_at`,
    [id, normEmail(author)]
  );
  const row = r.rows[0] as DmRow | undefined;
  if (!row) return;
  const gone: DmRow = { ...row, body: REMOVED_BY_ADMIN, images: [] };
  const ids = await pairIds(row);
  for (const v of [normEmail(row.sender_email), normEmail(row.recipient_email)]) {
    if (v === normEmail(row.recipient_email) && (await hasBlocked(v, row.sender_email))) continue;
    emitPersonal(v, { type: "dm", data: { action: "edit", message: toDmDto(gone, v, ids) } });
  }
}

/** 😀 リアクションを付ける・外す（チャットと同じ絵文字・カスタム絵文字。ビーグルからの DM にも付けられる）。
 *  当事者 2 人の画面に `action: "reaction"` で知らせる（mine は見る人ごと）。 */
export async function reactDm(
  actor: DmActor,
  rawId: unknown,
  rawEmoji: unknown
): Promise<{ added: boolean; reactions: ReactionSummary[] }> {
  const me = normEmail(actor.email);
  if (!dmEnabledFor(me)) throw new DmError(403, "forbidden", "DM はまだ使えません");
  const emoji = typeof rawEmoji === "string" ? rawEmoji : "";
  if (!emoji) throw new DmError(400, "invalid_request", "emoji が必要です");
  const row = await loadOwnPairMessage(actor, rawId);
  const rate = await checkReactRate(me);
  if (!rate.allowed) throw new DmError(429, "rate_limited", "リアクションが多すぎます。しばらく待ってください", rate.retryAfter);
  const r = await toggleReactionOr400("dm", row.id, me, emoji);
  const ids = await pairIds(row);
  ids.set(me, actor.userId);
  const sender = normEmail(row.sender_email);
  const recipient = normEmail(row.recipient_email);
  for (const viewer of [sender, recipient]) {
    if (viewer === SYSTEM_EMAIL) continue;
    const list = viewer === me ? r.reactions : ((await getReactions("dm", [row.id], viewer)).get(row.id) ?? []);
    const peerEmail = viewer === sender ? recipient : sender;
    emitPersonal(viewer, {
      type: "dm",
      data: { action: "reaction", peer_id: ids.get(peerEmail) ?? "", message_id: row.id, reactions: list },
    });
  }
  return r;
}

/** toggleReaction の失敗（絵文字が不正・登録されていない）を 400 / 404 に。✉️ と 👥 で共通。 */
export async function toggleReactionOr400(
  target: "dm" | "gdm",
  id: number,
  email: string,
  emoji: string
): Promise<{ added: boolean; reactions: ReactionSummary[] }> {
  try {
    return await toggleReaction(target, id, email, emoji);
  } catch (e) {
    const msg = (e as Error)?.message;
    if (msg === "invalid_emoji") throw new DmError(400, "invalid_request", "不正な絵文字です");
    if (msg === "unknown_emoji") throw new DmError(404, "not_found", "その絵文字は登録されていません");
    throw e;
  }
}

/** 見る人ごとのリアクション（名前の集計は 1 回、mine だけ見る人ごとに）。グループの全員への配信で人数分の問い合わせにしない。 */
export async function reactionsForViewers(
  target: "dm" | "gdm",
  id: number,
  viewers: string[]
): Promise<Map<string, ReactionSummary[]>> {
  const [base, mineRows] = await Promise.all([
    getReactions(target, [id], null),
    pool.query(`SELECT emoji, lower(user_email) AS e FROM reactions WHERE target_type = $1 AND target_id = $2`, [target, id]),
  ]);
  const list = base.get(id) ?? [];
  // ⃠ リアクションした人をブロックしているメンバーには、その名前を出さない（その人の分だけ引き直す）。
  const blockers = await blockersByAuthor((mineRows.rows as { e: string }[]).map((r) => r.e));
  const special = new Set([...blockers.values()].flatMap((s) => [...s]));
  const by = new Map<string, Set<string>>();
  for (const r of mineRows.rows as { emoji: string; e: string }[]) {
    if (!by.has(r.e)) by.set(r.e, new Set());
    by.get(r.e)!.add(r.emoji);
  }
  const out = new Map<string, ReactionSummary[]>();
  for (const v of viewers) {
    if (special.has(normEmail(v))) {
      out.set(v, (await getReactions(target, [id], normEmail(v))).get(id) ?? []);
      continue;
    }
    const mine = by.get(normEmail(v));
    out.set(v, list.map((x) => ({ ...x, mine: !!mine?.has(x.emoji) })));
  }
  return out;
}

/** 編集の回数制限（1 人あたり 1 時間 600 回。普段は届かない、グループで人数分の配信を連打されないための安全弁）。 */
export const DM_EDIT_RATE_LIMIT = 600;
export async function checkEditRate(email: string): Promise<{ allowed: boolean; retryAfter: number }> {
  return checkHourly(`dm-edit:${normEmail(email)}`, DM_EDIT_RATE_LIMIT);
}

async function checkHourly(key: string, limit: number): Promise<{ allowed: boolean; retryAfter: number }> {
  const res = await pool.query(
    `INSERT INTO rate_limits (key, window_start, count)
     VALUES ($1, now(), 1)
     ON CONFLICT (key) DO UPDATE SET
       window_start = CASE WHEN rate_limits.window_start < now() - interval '1 hour' THEN now() ELSE rate_limits.window_start END,
       count = CASE WHEN rate_limits.window_start < now() - interval '1 hour' THEN 1 ELSE rate_limits.count + 1 END
     RETURNING count, window_start`,
    [key]
  );
  const count = Number(res.rows[0].count);
  if (count <= limit) return { allowed: true, retryAfter: 0 };
  const started = new Date(res.rows[0].window_start).getTime();
  return { allowed: false, retryAfter: Math.max(1, Math.ceil((started + 3600_000 - Date.now()) / 1000)) };
}

/** リアクションの回数制限（1 人あたり 1 時間 300 回。送信の 60 件とは別のカウンタ、鍵は dm-react:<email>）。✉️ と 👥 で共通。 */
export const DM_REACT_RATE_LIMIT = 300;
export async function checkReactRate(email: string): Promise<{ allowed: boolean; retryAfter: number }> {
  return checkHourly(`dm-react:${normEmail(email)}`, DM_REACT_RATE_LIMIT);
}

/** 30 日を過ぎた DM と、それより古い既読の記録を消す。消した DM の件数を返す。 */
export async function purgeExpiredDm(): Promise<number> {
  const r = await pool.query(`DELETE FROM dm_messages WHERE created_at < now() - ($1::text)::interval`, [DM_TTL]);
  // 既読の記録は、最後に動いてから期限＋1 時間たてば指している DM はもう残っていない（消しても未読は変わらない）。
  await pool.query(`DELETE FROM dm_read_state WHERE updated_at < now() - ($1::text)::interval - interval '1 hour'`, [DM_TTL]);
  // 👥 グループ DM の発言も同じ 30 日（lib/gdm.ts。循環を避けてここで直接消す）。
  await pool.query(`DELETE FROM gdm_messages WHERE created_at < now() - ($1::text)::interval`, [DM_TTL]);
  // 消えた発言（1 対 1・グループ）のリアクション。
  await pool.query(
    `DELETE FROM reactions r WHERE r.target_type = 'dm' AND NOT EXISTS (SELECT 1 FROM dm_messages m WHERE m.id = r.target_id)`
  );
  await pool.query(
    `DELETE FROM reactions r WHERE r.target_type = 'gdm' AND NOT EXISTS (SELECT 1 FROM gdm_messages m WHERE m.id = r.target_id)`
  );
  // 写真（期限を過ぎたもの・送られなかったもの）。
  await purgeDmMedia(DM_TTL).catch((e) => console.error("dm media purge:", (e as Error)?.message));
  return r.rowCount ?? 0;
}

let dmSweeperStarted = false;
/** 1 プロセスに 1 つの掃除（ensureChatSweeper と同じ形）。DM は時刻で消えるので、配信はしない
 *  （クライアントも期限を過ぎたものは自分で隠す。iPhone・Mac・Android は ttl_hours を読む）。 */
export function ensureDmSweeper(): void {
  if (dmSweeperStarted) return;
  dmSweeperStarted = true;
  setInterval(async () => {
    try {
      await purgeExpiredDm();
    } catch (e) {
      console.error("dm sweeper error:", (e as Error)?.message);
    }
  }, 60_000);
}

/** capabilities の features.dm。 */
export function dmCapability(enabled: boolean, scopes: string[]) {
  return {
    enabled,
    path: "/api/agent/dm",
    send: enabled && scopes.includes("chat"),
    max_body: DM_MAX_BODY,
    // 📷 写真: POST {upload_path}（multipart images[]）→ { urls } を送信の images に。グループ DM も同じ。
    max_images: DM_MAX_IMAGES,
    upload_path: "/api/agent/dm/upload",
    ttl_hours: DM_TTL_HOURS,
    rate_limit_per_hour: DM_RATE_LIMIT,
    // ✏️ 自分の発言を直す: PATCH {path}/messages/:id { body } → { message }（グループは /api/agent/gdm/messages/:id）。
    edit: true,
    // 😀 リアクション: POST {path}/messages/:id/reactions { emoji } → { added, reactions }（チャットと同じ絵文字・カスタム絵文字）。
    reactions: true,
    // stream: event "dm" — { action: "create", message, peer, unread_count? } / { action: "read", peer_id, last_read_id, unread_count }
    //   / { action: "edit", message } / { action: "reaction", peer_id, message_id, reactions }
    stream_event: "dm",
  };
}
