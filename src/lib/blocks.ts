/* ⃠ ブロック（オーナー 2026-12-28「案どおり作って」）。人のミュート（lib/muted-words.ts、タイムラインだけ）より広く効く。
 *   - ブロックした人には、相手の投稿・返信・チャット・DM が出ない。相手が起こした知らせ・プッシュも来ない。
 *     グループ DM では「ブロック中の人の発言です」の 1 行だけ（本文と写真はサーバで落とす。古いアプリにも出さない）
 *   - 1 対 1 の DM は両方向とも止まる（送信・編集・リアクション）。相手からグループに入れられず、将棋の指名も受けない
 *   - 相手からは、こちらの投稿とチャットは見えたまま。相手には知らせない（DM が送れない理由は「いまは送れない」で、
 *     会員でなくなった人と同じ文）
 *   - 部室・ボイス・オフ会・対局中の将棋には効かない。ビーグルのみんなに見える答えに相手の話が混ざることはある
 * タイムラインは getMutedWords に「\u0002 + メール」で乗る。ここはそれ以外の判定。 */
import { EventEmitter } from "events";
import { pool } from "./db";
import type { LiveEvent } from "./live";

export const MAX_BLOCKS = 500;
/** ブロックした人の発言の代わりに出す文（グループ DM）。 */
export const BLOCKED_LINE = "ブロック中の人の発言です";

const norm = (e: string | null | undefined) => (e ?? "").trim().toLowerCase();

/** SQL: `viewer`（式）が `author`（列）をブロックしていない。author が NULL（知らせの行）なら出す。 */
export function notBlockedSql(viewer: string, author: string): string {
  return `NOT EXISTS (SELECT 1 FROM user_blocks ub WHERE ub.email = lower(${viewer}) AND ub.blocked_email = lower(${author}))`;
}

export async function hasBlocked(email: string, target: string): Promise<boolean> {
  const r = await pool.query(`SELECT 1 FROM user_blocks WHERE email = $1 AND blocked_email = $2`, [norm(email), norm(target)]);
  return r.rows.length > 0;
}

/** どちらかがブロックしているか（1 対 1 の DM は両方向とも止まる）。 */
export async function pairBlocked(a: string, b: string): Promise<boolean> {
  const r = await pool.query(
    `SELECT 1 FROM user_blocks WHERE (email = $1 AND blocked_email = $2) OR (email = $2 AND blocked_email = $1) LIMIT 1`,
    [norm(a), norm(b)]
  );
  return r.rows.length > 0;
}

/** `author` をブロックしている人（全員）。プッシュの宛先から外す。 */
export async function blockersOf(author: string): Promise<Set<string>> {
  const r = await pool.query(`SELECT email FROM user_blocks WHERE blocked_email = $1`, [norm(author)]);
  return new Set(r.rows.map((x) => x.email as string));
}

/** 発言者ごとの、その人をブロックしている人（グループの発言を見る人ごとに作るとき）。 */
export async function blockersByAuthor(authors: string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const list = [...new Set(authors.map(norm).filter(Boolean))];
  if (list.length === 0) return out;
  const r = await pool.query(`SELECT email, blocked_email FROM user_blocks WHERE blocked_email = ANY($1::text[])`, [list]);
  for (const x of r.rows as { email: string; blocked_email: string }[]) {
    if (!out.has(x.blocked_email)) out.set(x.blocked_email, new Set());
    out.get(x.blocked_email)!.add(x.email);
  }
  return out;
}

export async function setUserBlocked(email: string, target: string, blocked: boolean): Promise<{ ok: true } | { error: string }> {
  const me = norm(email);
  const t = norm(target);
  if (!me || !t) return { error: "ユーザーが見つかりません" };
  const { SYSTEM_EMAIL } = await import("./posts");
  if (t === me) return { error: "自分はブロックできません" };
  if (t === norm(SYSTEM_EMAIL)) return { error: "ビーグルはブロックできません" };
  if (blocked) {
    // 1 つの文で数えて入れる（上限は安全弁）。
    const r = await pool.query(
      `INSERT INTO user_blocks (email, blocked_email)
       SELECT $1, $2 WHERE (SELECT count(*) FROM user_blocks WHERE email = $1) < $3 ON CONFLICT DO NOTHING`,
      [me, t, MAX_BLOCKS]
    );
    if (!r.rowCount && !(await hasBlocked(me, t))) return { error: `ブロックできるのは ${MAX_BLOCKS} 人までです` };
  } else {
    await pool.query(`DELETE FROM user_blocks WHERE email = $1 AND blocked_email = $2`, [me, t]);
  }
  blocksBus.emit(me);
  return { ok: true };
}

export async function getBlockedEmails(email: string): Promise<string[]> {
  if (!email) return [];
  const r = await pool.query(`SELECT blocked_email FROM user_blocks WHERE email = $1 ORDER BY created_at`, [norm(email)]);
  return r.rows.map((x) => x.blocked_email as string);
}

/** 設定の一覧（名前とアイコン。メールは出さない）。 */
export async function listBlockedUsers(email: string): Promise<{ userId: string; name: string; avatar: string | null }[]> {
  const emails = await getBlockedEmails(email);
  if (emails.length === 0) return [];
  const { ensureUserId } = await import("./user");
  const { getProfile } = await import("./profile");
  const out: { userId: string; name: string; avatar: string | null }[] = [];
  for (const e of emails) {
    const p = await getProfile(e).catch(() => null);
    out.push({ userId: p?.userId ?? (await ensureUserId(e)), name: p?.name || "（名前なし）", avatar: p?.avatar ?? null });
  }
  return out;
}

type Out = { status: number; body: Record<string, unknown>; headers: Record<string, string> };

/** POST / DELETE …/users/:id/block の中身 → { apiVersion, blocked } */
export async function setUserBlockedApi(email: string, targetUserId: string, blocked: boolean): Promise<Out> {
  const { userIdToEmail } = await import("./user");
  const target = /^[A-Za-z0-9_-]{4,64}$/.test(targetUserId) ? await userIdToEmail(targetUserId) : null;
  if (!target) return { status: 404, body: { error: "ユーザーが見つかりません", code: "not_found" }, headers: {} };
  const r = await setUserBlocked(email, target, blocked);
  if ("error" in r) return { status: 400, body: { error: r.error, code: "invalid_request" }, headers: {} };
  return { status: 200, body: { apiVersion: 1, blocked }, headers: {} };
}

// ---- 配信（SSE） ----

// ブロックを変えたら、開いたままの接続の一覧も読み直す（lib/live.ts と同じく、束ねが分かれても 1 つ）。
const g = globalThis as unknown as { __bguruBlocksBus?: EventEmitter };
const blocksBus = (g.__bguruBlocksBus ??= new EventEmitter());
blocksBus.setMaxListeners(0);

async function blockedUserIds(email: string): Promise<Set<string>> {
  const r = await pool.query(
    `SELECT u.user_id FROM user_blocks b JOIN users u ON lower(u.email) = b.blocked_email WHERE b.email = $1`,
    [norm(email)]
  );
  return new Set(r.rows.map((x) => x.user_id as string));
}

/** 1 つの接続のあいだ使う、ブロック中の人の一覧。つなぐ前に待つこと（読めなければ投げる: 出してはいけない人が分からないまま流さない）。 */
export async function watchBlocks(email: string): Promise<{ ids: () => Set<string>; close: () => void }> {
  const me = norm(email);
  let ids: Set<string> = new Set();
  let version = 0;
  const load = async () => {
    const v = ++version;
    const next = await blockedUserIds(me);
    if (v === version) ids = next; // 続けて変えたときは、後の読み込みを残す
  };
  const onChange = () => void load().catch((e) => console.error("[blocks] reload:", (e as Error)?.message));
  blocksBus.on(me, onChange);
  try {
    await load();
  } catch (e) {
    blocksBus.off(me, onChange);
    throw e;
  }
  return { ids: () => ids, close: () => void blocksBus.off(me, onChange) };
}

/** 全員向けの配信を、この人に見せてよい形にする。見せないものは null。 */
export function liveForViewer(ev: LiveEvent, blocked: Set<string>): LiveEvent | null {
  if (blocked.size === 0) return ev;
  if (ev.type === "chat" && ev.action !== "delete") {
    if (ev.message.authorId && blocked.has(ev.message.authorId)) return null;
    const to = ev.message.replyTo;
    if (to?.authorId && blocked.has(to.authorId)) {
      return { ...ev, message: { ...ev.message, replyTo: { id: to.id, authorName: null, excerpt: "" } } };
    }
    return ev;
  }
  if ((ev.type === "poll" || (ev.type === "post" && ev.action !== "delete")) && ev.authorId && blocked.has(ev.authorId)) return null;
  if (ev.type === "chat_reaction" && ev.reactions.some((r) => r.userIds.some((id) => blocked.has(id)))) {
    // 数は変えず、名前だけ出さない（GET の reactions と同じ）。
    return {
      ...ev,
      reactions: ev.reactions.map((r) => ({
        ...r,
        reactors: r.reactors.filter((_, i) => !(r.reactorIds?.[i] && blocked.has(r.reactorIds[i]!))),
      })),
    };
  }
  return ev;
}
