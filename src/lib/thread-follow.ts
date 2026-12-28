/* 投稿の続きの知らせ（オーナー 2026-12-28、Kenta さんの「タイムラインは会話になりにくい」から）。
 *   - 返信は、最初の投稿者だけでなく、その投稿に返信したことのある人にも知らせる（それまでは投稿者だけで、
 *     投稿者が返事をしても、返信した人のスマホは鳴らなかった）。
 *   - 件数の上限・間引きは入れない（オーナーの方針: 頻度でなく精度で絞る）。要らない人は投稿ごとに 🔕。
 *   - うなる（ささやき）とビーグルの自動の返信は、続きとしては知らせない（投稿者への知らせは今までどおり）。
 *   - @ で呼ばれた人は「呼ばれた」の知らせになり、続きの知らせは重ねない。🔕 でも @ は届く。
 * notifications の type は増やさない（"reply" のまま。古いアプリ・本番の表の制約に触らない）。 */
import { pool } from "./db";
import { SYSTEM_EMAIL } from "./posts";
import { createNotification } from "./notifications";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** この投稿に返信した人（投稿者・ビーグル・🔕 の人は除く）。 */
export async function threadFollowers(rootId: number): Promise<string[]> {
  const r = await pool.query(
    `SELECT DISTINCT r.author_email
       FROM posts r JOIN posts p ON p.id = r.parent_id
      WHERE r.parent_id = $1
        AND lower(r.author_email) <> lower(p.author_email)
        AND lower(r.author_email) <> lower($2)
        AND NOT EXISTS (SELECT 1 FROM thread_mutes t WHERE t.post_id = $1 AND t.email = lower(r.author_email))`,
    [rootId, SYSTEM_EMAIL]
  );
  return r.rows.map((x) => x.author_email as string);
}

/** 知らせる相手: 返信した人から、今返信した本人と @ で呼ばれた人を除く。 */
export function followTargets(followers: string[], actorEmail: string, mentioned: string[]): string[] {
  const out: string[] = [];
  for (const f of followers) {
    if (same(f, actorEmail) || mentioned.some((m) => same(m, f)) || out.some((o) => same(o, f))) continue;
    out.push(f);
  }
  return out;
}

/** 返信した人みんなに続きを知らせる（投げっぱなしで呼んでよい。失敗しても投稿には響かない）。 */
export async function notifyFollowers(
  p: { rootId: number; replyId: number; actorEmail: string; actorName: string | null; text: string },
  mentioned: string[] = []
): Promise<void> {
  const fail = (e: unknown) => console.error("follower notify error:", (e as Error)?.message);
  const targets = followTargets(await threadFollowers(p.rootId).catch((e) => (fail(e), [])), p.actorEmail, mentioned);
  for (const userEmail of targets) {
    // 1 人ずつ: だれかの分が失敗しても、残りの人には届ける。
    await createNotification({
      userEmail,
      type: "reply",
      actorEmail: p.actorEmail,
      actorName: p.actorName,
      postId: p.rootId,
      replyId: p.replyId,
      text: p.text.length > 60 ? p.text.slice(0, 57) + "…" : p.text,
      follow: true,
    }).catch(fail);
  }
}

export async function isThreadMuted(email: string, postId: number): Promise<boolean> {
  const r = await pool.query(`SELECT 1 FROM thread_mutes WHERE post_id = $1 AND email = lower($2)`, [postId, email.trim()]);
  return r.rows.length > 0;
}

export type ThreadNotify = {
  /** この投稿の続きが自分に知らされる立場か（投稿者か、返信したことがある）。🔕 のボタンを出すかどうか。 */
  following: boolean;
  muted: boolean;
};

export async function threadNotifyState(email: string, postId: number): Promise<ThreadNotify> {
  const r = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM posts WHERE (id = $1 AND parent_id IS NULL OR parent_id = $1) AND lower(author_email) = lower($2)) AS following,
            EXISTS (SELECT 1 FROM thread_mutes WHERE post_id = $1 AND email = lower($2)) AS muted`,
    [postId, email.trim()]
  );
  return { following: r.rows[0]?.following === true, muted: r.rows[0]?.muted === true };
}

type Out = { status: number; body: Record<string, unknown>; headers: Record<string, string> };

/** POST（🔕 にする）/ DELETE（戻す）→ { apiVersion, muted }。最初の投稿だけ（返信の id は 404）。 */
export async function setThreadMutedApi(email: string, rawId: string, muted: boolean): Promise<Out> {
  const id = /^\d{1,10}$/.test(rawId) ? Number(rawId) : 0;
  const notFound: Out = { status: 404, body: { error: "投稿が見つかりません", code: "not_found" }, headers: {} };
  if (!(id > 0 && id <= 2147483647)) return notFound;
  if (muted) {
    const r = await pool.query(
      `INSERT INTO thread_mutes (email, post_id) SELECT lower($2), id FROM posts WHERE id = $1 AND parent_id IS NULL
       ON CONFLICT (email, post_id) DO UPDATE SET email = EXCLUDED.email RETURNING 1`,
      [id, email.trim()]
    );
    if (r.rows.length === 0) return notFound;
  } else {
    await pool.query(`DELETE FROM thread_mutes WHERE post_id = $1 AND email = lower($2)`, [id, email.trim()]);
  }
  return { status: 200, body: { apiVersion: 1, muted }, headers: {} };
}
