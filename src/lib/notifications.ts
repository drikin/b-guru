/* Notifications library: reply/mention (and voice_report) notifications with read/unread state.
 * 'like' / 'favorite' are no longer created (いいね廃止 2026-10-22); old rows stay in the DB but are
 * left out of the list and the unread count (RETIRED_NOTIFICATION_TYPES). */
import { pool } from "./db";
import { resolveDisplayNames, cleanDisplayName } from "./display-name";
import { emailToUserId, emailToUserIds } from "./user";
import { emitPersonal } from "./personal-live";
import { pushPersonalNotification, syncRead } from "./push-notify";
import { isMutedFor } from "./muted-words";
import { isThreadMuted } from "./thread-follow";
import { hasBlocked, notBlockedSql } from "./blocks";

/**
 * A notification as serialized to the client.
 *
 * The recipient's own email is never included (the client already knows who it
 * is), and the actor is identified by the opaque `actorId` — a notification
 * list is served to one member but the actor's address must not travel with it.
 * `isActor` is computed per-recipient so the UI can label "あなた" without
 * needing the actor's email.
 */
export interface Notification {
  id: number;
  type: string; // 'reply' | 'mention' | 'voice_report'（旧 'like' / 'favorite' はもう作られない）
  actorId: string | null;
  actorName: string | null;
  isActor: boolean;
  postId: number | null;
  replyId: number | null;
  /** type "reply": 自分の投稿への返信か（false = 自分も返信した投稿の続き。2026-12-28）。 */
  onOwnPost?: boolean;
  text: string;
  readAt: string | null;
  createdAt: string;
}

/**
 * Create a notification. Caller should ensure the notification is meaningful
 * (e.g. a reply to someone else's post). Idempotent-ish: dedupes consecutive
 * identical (user, type, postId, replyId) entries so spamming replies/ likes doesn't
 * flood the same user.
 *
 * NOTE: the INPUT keeps `userEmail` / `actorEmail` — the DB stores emails and
 * the callers (beagle/act.ts, api/publish) speak in emails. Only the RETURNED
 * shape is email-free; it is what reaches the client.
 */
export async function createNotification(input: {
  userEmail: string;
  type: string;
  actorEmail: string;
  actorName?: string | null;
  postId?: number | null;
  replyId?: number | null;
  text: string;
  /** 返信した人への続きの知らせ（lib/thread-follow.ts）。静かな時間はプッシュしない（一覧には載る）。 */
  follow?: boolean;
  /** 一覧に載せるだけで、プッシュはしない（うなるの中の @）。 */
  silent?: boolean;
}): Promise<Notification | null> {
  // NG ワード (drikin 2026-10-29): a reply/mention about a post hidden from the recipient's
  // timeline (the reply itself or the post it answers) is not made at all — no list entry, no push.
  if ((input.type === "reply" || input.type === "mention") && (await isMutedFor(input.userEmail, [input.replyId, input.postId]))) {
    return null;
  }
  // ⃠ ブロックした人が起こした知らせは作らない（管理者への通報の知らせは別）。
  if (input.type !== "voice_report" && (await hasBlocked(input.userEmail, input.actorEmail))) return null;
  // 🔕 この投稿の続きは知らせない（@ で呼ばれたときは知らせる）。
  if (input.type === "reply" && input.postId != null && (await isThreadMuted(input.userEmail, input.postId))) return null;
  // De-duplicate: if an identical unread notification already exists, skip.
  const dup = await pool.query(
    `SELECT id FROM notifications
     WHERE user_email = $1 AND type = $2 AND actor_email = $3
       AND (reply_id IS NOT DISTINCT FROM $4)
       AND (post_id IS NOT DISTINCT FROM $5)
       AND read_at IS NULL
     LIMIT 1`,
    [input.userEmail, input.type, input.actorEmail, input.replyId ?? null, input.postId ?? null]
  );
  if (dup.rows.length > 0) {
    const r = dup.rows[0];
    return {
      id: r.id,
      type: input.type,
      actorId: await emailToUserId(input.actorEmail),
      actorName: cleanDisplayName(input.actorName) ?? null,
      isActor: input.actorEmail === input.userEmail,
      postId: input.postId ?? null,
      replyId: input.replyId ?? null,
      onOwnPost: !input.follow,
      text: input.text,
      readAt: null,
      createdAt: "",
    };
  }

  const res = await pool.query(
    `INSERT INTO notifications (user_email, type, actor_email, actor_name, post_id, reply_id, text)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [
      input.userEmail,
      input.type,
      input.actorEmail,
      input.actorName ?? null,
      input.postId ?? null,
      input.replyId ?? null,
      input.text,
    ]
  );
  const r = res.rows[0];
  const created: Notification = {
    id: r.id,
    type: r.type,
    actorId: await emailToUserId(r.actor_email),
    actorName: cleanDisplayName(r.actor_name) ?? null,
    isActor: r.actor_email === input.userEmail,
    postId: r.post_id,
    replyId: r.reply_id,
    onOwnPost: !input.follow,
    text: r.text,
    readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
    createdAt: new Date(r.created_at).toISOString(),
  };
  // Personal stream (native clients): only the recipient's listeners get it.
  emitPersonal(input.userEmail, { type: "notification", notification: created });
  // APNs / FCM: replies (your posts, and posts you replied to) and @mentions. No-op until configured.
  if (!input.silent) void pushPersonalNotification(input.userEmail, created, { follow: input.follow }).catch((e) =>
    console.error("notification push:", (e as Error)?.message)
  );
  return created;
}

/** Types that are no longer created (いいね・お気に入りの通知は 2026-10-22 に廃止). Old rows
 *  stay in the database but are never listed or counted. */
export const RETIRED_NOTIFICATION_TYPES = ["like", "favorite"];

/** List notifications for a user, newest first. */
export async function listNotifications(userEmail: string): Promise<Notification[]> {
  const res = await pool.query(
    `SELECT n.*, (p.id IS NULL OR lower(p.author_email) = lower(n.user_email)) AS on_own_post
       FROM notifications n LEFT JOIN posts p ON p.id = n.post_id
      WHERE n.user_email = $1 AND n.type <> ALL($2::text[])
        AND (n.type = 'voice_report' OR ${notBlockedSql("$1", "n.actor_email")}) ORDER BY n.id DESC LIMIT 50`,
    [userEmail, RETIRED_NOTIFICATION_TYPES]
  );
  const rows = res.rows;
  const names = await resolveDisplayNames(rows.map((r) => r.actor_email));
  const actorIds = await emailToUserIds(rows.map((r) => r.actor_email));
  return rows.map((r) => {
    const resolved = names.get(r.actor_email) ?? null;
    return {
      id: r.id,
      type: r.type,
      actorId: actorIds.get(r.actor_email?.trim().toLowerCase()) ?? null,
      // Resolved display name wins; fall back to the name stored at write time,
      // reduced to its local part if it is itself an address.
      actorName: resolved ?? cleanDisplayName(r.actor_name) ?? null,
      isActor: r.actor_email === userEmail,
      postId: r.post_id,
      replyId: r.reply_id,
      onOwnPost: r.on_own_post !== false,
      text: r.text,
      readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
    };
  });
}

/** Count unread notifications for a user. */
export async function countUnreadNotifications(userEmail: string): Promise<number> {
  const res = await pool.query(
    `SELECT COUNT(*) AS c FROM notifications WHERE user_email = $1 AND read_at IS NULL AND type <> ALL($2::text[])
        AND (type = 'voice_report' OR ${notBlockedSql("$1", "notifications.actor_email")})`,
    [userEmail, RETIRED_NOTIFICATION_TYPES]
  );
  return Number(res.rows[0].c);
}

/** Mark a single notification as read. */
export async function markNotificationRead(id: number, userEmail: string): Promise<boolean> {
  const res = await pool.query(
    `UPDATE notifications SET read_at = now()
     WHERE id = $1 AND user_email = $2 AND read_at IS NULL
     RETURNING post_id`,
    [id, userEmail]
  );
  // ほかの端末に残っているこの投稿への返信の知らせを消す（read_sync）。
  const postId = res.rows[0]?.post_id as number | null | undefined;
  if (postId != null) void syncRead(userEmail, { scope: "reply", post_id: postId }).catch(() => 0);
  return (res.rowCount ?? 0) > 0;
}

/** Mark all notifications as read for a user. */
export async function markAllNotificationsRead(userEmail: string): Promise<number> {
  const res = await pool.query(
    `UPDATE notifications SET read_at = now()
     WHERE user_email = $1 AND read_at IS NULL`,
    [userEmail]
  );
  void syncRead(userEmail, { scope: "reply_all" }).catch(() => 0);
  return res.rowCount ?? 0;
}

/** Delete all notifications for a user. */
export async function clearAllNotifications(userEmail: string): Promise<number> {
  const res = await pool.query(
    `DELETE FROM notifications WHERE user_email = $1`,
    [userEmail]
  );
  void syncRead(userEmail, { scope: "reply_all" }).catch(() => 0);
  return res.rowCount ?? 0;
}