/* 👥 グループ DM — 有料会員どうしの 3 人以上（2 人も可）の DM。テキストだけ、30 日で消える。docs/group-dm-spec.md。
 *
 *   - 表は gdm_groups / gdm_members / gdm_messages（db.ts）。1 対 1（dm.ts）とは別。
 *   - 読めるのはメンバーだけ。途中から入った人は入る前の発言を見られない（joined_from_id）。
 *   - 送り主・操作する人は常にサーバの認証から決める（クライアントの申告は信じない）。
 *   - 応答・配信の DTO にメールは入れない（users.user_id）。
 *   - 追加はメンバーなら誰でも、外すのは作った人だけ、抜けるのは誰でも（オーナー決定 2026-11-06）。
 *   - 発言は全部 push、グループごとに自分で通知を切れる（muted）。
 *   - GROUP_DM_ENABLED（かつ DM_ENABLED）の対象の人だけ。 */
import { BLOCKED_LINE, blockersByAuthor, hasBlocked, notBlockedSql } from "./blocks";
import path from "path";
import crypto from "crypto";
import { mkdir, readFile, rm, writeFile } from "fs/promises";
import sharp from "sharp";
import { pool } from "./db";
import { withImageSlot } from "./image-resize";
import { gravatarUrl, SYSTEM_EMAIL } from "./posts";
import { resolveDisplayNames } from "./display-name";
import { emailToUserIds } from "./user";
import { featureEnabledFor } from "./feature-flag";
import { emitPersonal } from "./personal-live";
import { getReactions, type ReactionSummary } from "./reactions";
import { pushGdm, syncRead } from "./push-notify";
import { asksBeagle, stripBeagleCall } from "./beagle-call";
import { sanitizeBeagleAnswer } from "./beagle-ondevice";
import { beagleServerEnabledFor, beagleUnderLimits, SERVER_MAX_CHARS, SERVER_MAX_TOKENS } from "./beagle-server";
import { sakuraChat, BEAGLE_MODEL } from "./sakura";
import { buildGroupBeaglePrompt, GDM_BEAGLE_HISTORY, GDM_BEAGLE_SYSTEM_PROMPT, type GdmBeagleLine } from "./gdm-beagle";
import {
  DM_MAX_BODY,
  DM_PAGE_LIMIT,
  DM_TTL,
  DM_TTL_HOURS,
  DmError,
  checkDmImages,
  checkDmRate,
  checkReactRate,
  checkEditRate,
  reactionsForViewers,
  REMOVED_BY_ADMIN,
  toggleReactionOr400,
  dmEnabledFor,
  isActiveMember,
  normEmail,
  normalizeDmBody,
  normalizeDmClientId,
  validPeerId,
  type DmActor,
} from "./dm";

export const GDM_FLAG = "GROUP_DM_ENABLED";
export function gdmEnabledFor(email: string | null | undefined): boolean {
  return dmEnabledFor(email) && featureEnabledFor(GDM_FLAG, email);
}

/** 1 グループの人数の安全弁（仕様の上限ではない。通知を一度に配る負荷を抑えるため）。 */
export const GDM_MAX_MEMBERS = 100;
export const GDM_MAX_NAME = 40;
/** 作る・追加する（1 人あたり 1 時間）。発言は 1 対 1 と同じカウンタ。 */
export const GDM_ADMIN_RATE_LIMIT = 30;
export const GDM_GROUPS_LIMIT = 100;
/** 自分で抜けた人を同じグループに入れ直せない時間。 */
export const GDM_REJOIN_COOLDOWN = "24 hours";
/** 🌐 パブリック DM の人数の安全弁（誰でも出入りできるので、プライベートより大きく。push を一度に配る負荷の上限）。 */
export const GDM_PUBLIC_MAX_MEMBERS = 1000;
/** 🌐 一覧の「新しい」印を付ける期間（作られてから）。 */
export const GDM_PUBLIC_NEW_HOURS = 72;

export type GMember = { user_id: string; name: string | null; avatar: string | null; is_creator: boolean; is_me: boolean };
export type GroupDto = {
  id: number;
  name: string | null;
  title: string;
  /** グループの写真（メンバーだけが読める。Web はクッキー、アプリは鍵で）。無ければ null。 */
  photo: string | null;
  members: GMember[];
  member_count: number;
  is_creator: boolean;
  muted: boolean;
  /** 🐶 このグループで @ビーグル に答えるか（メンバーなら誰でも入・切。既定は切）。 */
  beagle: boolean;
  /** 🌐 パブリック DM（誰の一覧にも出て、誰でも読めて、誰でも参加・退出できる）。 */
  is_public: boolean;
  /** 見る人が参加しているか（パブリックでは参加していなくても見られる）。 */
  is_member: boolean;
  /** 🗄 アーカイブ済み（パブリックだけ。読むだけで、書き込み・参加はできない）。 */
  archived: boolean;
  archived_at: string | null;
  created_at: string;
};
export type GMessageDto = {
  id: number;
  group_id: number;
  kind: "text" | "system";
  from_id: string | null;
  from_name: string | null;
  from_avatar: string | null;
  body: string;
  /** 付けた写真（/api/media/dm-…、最大 4 枚。写真だけなら body は ""）。見られるのはいまのメンバーだけ。 */
  images: string[];
  created_at: string;
  is_author: boolean;
  /** 送った本人が直した（チャットと同じ「タイポを修正」、「編集済み」と出す）。 */
  edited: boolean;
  edited_at: string | null;
  /** リアクション（チャットと同じ形。mine は見る人から見て）。一覧の last_message などでは空。 */
  reactions: ReactionSummary[];
  /** 🐶 ビーグルの答え（kind は古いアプリのため "text" のまま、送り主は「ビーグル」）。 */
  is_beagle?: boolean;
  /** ⃠ ブロック中の人の発言（kind は "system"、本文は決まった 1 行）。 */
  hidden?: boolean;
  client_id?: string;
};
export type GroupSummaryDto = {
  group: GroupDto;
  last_message: GMessageDto | null;
  unread_count: number;
  /** 🌐 参加していないパブリック DM で、作られてまだ新しい（GDM_PUBLIC_NEW_HOURS 以内）。 */
  is_new?: boolean;
};

type GroupRow = {
  id: number;
  name: string | null;
  creator_email: string;
  created_at: Date | string;
  photo?: string | null;
  beagle?: boolean;
  is_public?: boolean;
  archived_at?: Date | string | null;
};
const GROUP_COLS = `id, name, creator_email, created_at, photo, beagle, is_public, archived_at`;
type MemberRow = { email: string; joined_at: Date | string; joined_from_id: number; muted: boolean; last_read_id: number };
type MsgRow = {
  id: number;
  group_id: number;
  sender_email: string | null;
  kind: string;
  body: string;
  images?: string[] | null;
  created_at: Date | string;
  edited_at?: Date | string | null;
};

/** 名前・ID の引き当て（DTO を作るのに要るもの）。 */
type Lookup = { ids: Map<string, string>; names: Map<string, string | null>; blockers?: Map<string, Set<string>> };

async function lookup(emails: string[]): Promise<Lookup> {
  const uniq = [...new Set(emails.map(normEmail).filter(Boolean))];
  const [ids, names, blockers] = await Promise.all([emailToUserIds(uniq), resolveDisplayNames(uniq), blockersByAuthor(uniq)]);
  return { ids, names, blockers };
}

// ---- 純粋な部分（テストする） ----

/** グループ名の正規化: 前後の空白を落とし、改行は空白に。空なら null。長すぎは不可。 */
export function normalizeGroupName(raw: unknown): { ok: true; name: string | null } | { ok: false } {
  if (raw == null) return { ok: true, name: null };
  if (typeof raw !== "string") return { ok: false };
  // 改行・タブは空白に、ゼロ幅文字と文字の向きを変える制御文字は落とす
  const name = raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, "")
    .trim();
  if (!name) return { ok: true, name: null };
  if ([...name].length > GDM_MAX_NAME) return { ok: false };
  return { ok: true, name };
}

/** 表示名: 付けた名前か、自分以外のメンバーの名前（3 人まで＋「ほか N 人」）。 */
export function groupTitle(name: string | null, otherNames: (string | null)[]): string {
  if (name) return name;
  const shown = otherNames.slice(0, 3).map((n) => n || "だれか");
  if (shown.length === 0) return "（自分だけ）";
  const rest = otherNames.length - shown.length;
  return shown.join("、") + (rest > 0 ? ` ほか ${rest} 人` : "");
}

/** 写真の URL（ファイル名が変わると ?v= も変わるので、端末のキャッシュは古いものを出さない）。 */
export function photoUrl(gid: number, file: string | null): string | null {
  if (!file) return null;
  const v = file.replace(/\.[a-z]+$/, "").split("-").pop() ?? "";
  return `/api/gdm/${gid}/photo?v=${encodeURIComponent(v)}`;
}

function displayName(email: string, names: Map<string, string | null>): string {
  if (normEmail(email) === SYSTEM_EMAIL) return "ビーグル";
  return names.get(normEmail(email)) || "だれか";
}

export function toGroupDto(g: GroupRow, members: MemberRow[], viewerEmail: string, lk: Lookup): GroupDto {
  const me = normEmail(viewerEmail);
  const creator = normEmail(g.creator_email);
  const list: GMember[] = [];
  const others: (string | null)[] = [];
  let muted = false;
  let isMember = false;
  // 作った人を先頭に、あとは入った順
  const ordered = [...members.filter((m) => normEmail(m.email) === creator), ...members.filter((m) => normEmail(m.email) !== creator)];
  for (const m of ordered) {
    const e = normEmail(m.email);
    const uid = lk.ids.get(e);
    if (!uid) continue;
    const name = lk.names.get(e) ?? null;
    list.push({ user_id: uid, name, avatar: gravatarUrl(e), is_creator: e === creator, is_me: e === me });
    if (e === me) {
      muted = !!m.muted;
      isMember = true;
    } else others.push(name);
  }
  return {
    id: g.id,
    name: g.name,
    title: groupTitle(g.name, others),
    photo: photoUrl(g.id, g.photo ?? null),
    members: list,
    member_count: list.length,
    is_creator: creator === me,
    muted,
    beagle: !!g.beagle,
    is_public: !!g.is_public,
    is_member: isMember,
    archived: !!g.archived_at,
    archived_at: g.archived_at ? new Date(g.archived_at).toISOString() : null,
    created_at: new Date(g.created_at).toISOString(),
  };
}

export function toGMessageDto(
  r: MsgRow,
  viewerEmail: string,
  lk: Lookup,
  clientId?: string | null,
  reactions: ReactionSummary[] = []
): GMessageDto {
  const from = r.sender_email ? normEmail(r.sender_email) : null;
  const mine = !!from && from === normEmail(viewerEmail);
  if (r.kind === "beagle") {
    return {
      id: r.id,
      group_id: r.group_id,
      kind: "text",
      from_id: null, // 会員ではない（名前のタップで DM などにしない）
      from_name: "ビーグル",
      from_avatar: null,
      body: r.body,
      images: [],
      created_at: new Date(r.created_at).toISOString(),
      is_author: false,
      edited: false,
      edited_at: null,
      reactions,
      is_beagle: true,
    };
  }
  // ⃠ 見る人がブロックしている人の発言: 本文・写真・名前を落とし、知らせの行（kind "system"）として 1 行だけ出す。
  // 前からあるアプリもこの形なら小さな 1 行で出す（本文をサーバで落とすので、古いアプリにも出ない）。
  if (from && !mine && lk.blockers?.get(from)?.has(normEmail(viewerEmail))) {
    return {
      id: r.id,
      group_id: r.group_id,
      kind: "system",
      from_id: null,
      from_name: null,
      from_avatar: null,
      body: BLOCKED_LINE,
      images: [],
      created_at: new Date(r.created_at).toISOString(),
      is_author: false,
      edited: false,
      edited_at: null,
      reactions: [],
      hidden: true,
    };
  }
  const dto: GMessageDto = {
    id: r.id,
    group_id: r.group_id,
    kind: r.kind === "system" ? "system" : "text",
    from_id: from ? (lk.ids.get(from) ?? null) : null,
    from_name: from ? (lk.names.get(from) ?? null) : null,
    from_avatar: from ? gravatarUrl(from) : null,
    body: r.body,
    images: r.images ?? [],
    created_at: new Date(r.created_at).toISOString(),
    is_author: mine,
    edited: !!r.edited_at,
    edited_at: r.edited_at ? new Date(r.edited_at).toISOString() : null,
    reactions: r.kind === "system" ? [] : reactions,
  };
  if (mine && clientId) dto.client_id = clientId;
  return dto;
}

// ---- DB ----

async function checkAdminRate(email: string): Promise<void> {
  const res = await pool.query(
    `INSERT INTO rate_limits (key, window_start, count)
     VALUES ($1, now(), 1)
     ON CONFLICT (key) DO UPDATE SET
       window_start = CASE WHEN rate_limits.window_start < now() - interval '1 hour' THEN now() ELSE rate_limits.window_start END,
       count = CASE WHEN rate_limits.window_start < now() - interval '1 hour' THEN 1 ELSE rate_limits.count + 1 END
     RETURNING count, window_start`,
    [`gdm-admin:${normEmail(email)}`]
  );
  if (Number(res.rows[0].count) <= GDM_ADMIN_RATE_LIMIT) return;
  const started = new Date(res.rows[0].window_start).getTime();
  throw new DmError(429, "rate_limited", "グループの操作が多すぎます。しばらく待ってください", Math.max(1, Math.ceil((started + 3600_000 - Date.now()) / 1000)));
}

function parseGroupId(v: unknown): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0 || n > 2147483647) throw new DmError(400, "invalid_request", "グループが不正です");
  return n;
}

async function loadGroup(gid: number): Promise<{ group: GroupRow; members: MemberRow[] } | null> {
  const [g, m] = await Promise.all([
    pool.query(`SELECT ${GROUP_COLS} FROM gdm_groups WHERE id = $1`, [gid]),
    pool.query(
      `SELECT email, joined_at, joined_from_id, muted, last_read_id FROM gdm_members WHERE group_id = $1 ORDER BY joined_at, email`,
      [gid]
    ),
  ]);
  if (!g.rows[0]) return null;
  return { group: g.rows[0] as GroupRow, members: m.rows as MemberRow[] };
}

/** メンバーでなければ 404（グループがあるかどうかも明かさない）。 */
async function requireMember(actor: DmActor, rawGid: unknown) {
  const gid = parseGroupId(rawGid);
  const loaded = await loadGroup(gid);
  const me = normEmail(actor.email);
  const self = loaded?.members.find((m) => normEmail(m.email) === me);
  if (!loaded || !self) throw new DmError(404, "not_found", "グループが見つかりません");
  return { gid, ...loaded, self };
}

/** 見られる人（メンバーか、パブリック DM なら会員の誰でも）。見られなければ 404。self は参加していなければ undefined。 */
async function requireViewer(actor: DmActor, rawGid: unknown) {
  const gid = parseGroupId(rawGid);
  const loaded = await loadGroup(gid);
  const me = normEmail(actor.email);
  const self = loaded?.members.find((m) => normEmail(m.email) === me);
  if (!loaded || (!self && !loaded.group.is_public)) throw new DmError(404, "not_found", "グループが見つかりません");
  return { gid, ...loaded, self };
}

/** アーカイブ済みなら書き込めない（読むだけ）。 */
function assertWritable(group: GroupRow): void {
  if (group.archived_at) throw new DmError(403, "forbidden", "アーカイブされたグループです（読むだけできます）");
}

/** そのグループの人数の上限。 */
function maxMembers(group: { is_public?: boolean }): number {
  return group.is_public ? GDM_PUBLIC_MAX_MEMBERS : GDM_MAX_MEMBERS;
}

/** 追加する人の user_id → email（重複・不正・自分・ビーグル・知らない人・使えない人は断る）。 */
async function resolveNewMembers(actor: DmActor, raw: unknown, existing: Set<string>): Promise<string[]> {
  if (!Array.isArray(raw) || raw.length === 0) throw new DmError(400, "invalid_request", "メンバーを選んでください");
  if (raw.length > GDM_MAX_MEMBERS) throw new DmError(400, "invalid_request", `一度に ${GDM_MAX_MEMBERS} 人までです`);
  const ids = [...new Set(raw)];
  if (!ids.every(validPeerId)) throw new DmError(400, "invalid_request", "メンバーが不正です");
  const r = await pool.query(`SELECT user_id, lower(email) AS email FROM users WHERE user_id = ANY($1::text[])`, [ids]);
  const byId = new Map<string, string>((r.rows as { user_id: string; email: string }[]).map((x) => [x.user_id, x.email]));
  const me = normEmail(actor.email);
  const out: string[] = [];
  for (const id of ids as string[]) {
    const email = byId.get(id);
    if (!email || email === SYSTEM_EMAIL) throw new DmError(404, "not_found", "相手が見つかりません");
    if (email === me || id === actor.userId) continue; // 自分は入れない（作る人は自動で入る）
    if (existing.has(email)) continue;
    // ⃠ 相手が自分をブロックしていたら入れられない（DM の代わりにグループへ入れて話しかけられないように）。
    if (!gdmEnabledFor(email) || !(await isActiveMember(email)) || (await hasBlocked(email, me))) {
      throw new DmError(403, "forbidden", "グループ DM に入れられない人がいます");
    }
    out.push(email);
  }
  return out;
}

/** 各メンバーのグループ DM の未読の合計（1 回のクエリ）。 */
export async function gdmUnreadTotals(emails: string[]): Promise<Map<string, number>> {
  const list = [...new Set(emails.map(normEmail))];
  const out = new Map<string, number>(list.map((e) => [e, 0]));
  if (list.length === 0) return out;
  const r = await pool.query(
    `SELECT gm.email, count(*)::int AS c
       FROM gdm_members gm
       JOIN gdm_groups g ON g.id = gm.group_id AND g.archived_at IS NULL
       JOIN gdm_messages m ON m.group_id = gm.group_id
      WHERE gm.email = ANY($1::text[])
        AND m.kind IN ('text', 'beagle')
        AND m.sender_email IS DISTINCT FROM gm.email
        AND ${notBlockedSql("gm.email", "m.sender_email")}
        AND m.id > GREATEST(gm.last_read_id, gm.joined_from_id)
        AND m.created_at >= now() - ($2::text)::interval
      GROUP BY gm.email`,
    [list, DM_TTL]
  );
  for (const row of r.rows as { email: string; c: number }[]) out.set(row.email, row.c);
  return out;
}

export async function getGdmUnreadTotal(email: string): Promise<number> {
  return (await gdmUnreadTotals([email])).get(normEmail(email)) ?? 0;
}

/** 1 つのグループの、自分の未読。 */
async function unreadIn(gid: number, email: string): Promise<number> {
  const r = await pool.query(
    `SELECT count(*)::int AS c
       FROM gdm_members gm JOIN gdm_messages m ON m.group_id = gm.group_id
       JOIN gdm_groups g ON g.id = gm.group_id AND g.archived_at IS NULL
      WHERE gm.group_id = $1 AND gm.email = $2 AND m.kind IN ('text', 'beagle')
        AND m.sender_email IS DISTINCT FROM gm.email
        AND ${notBlockedSql("gm.email", "m.sender_email")}
        AND m.id > GREATEST(gm.last_read_id, gm.joined_from_id)
        AND m.created_at >= now() - ($3::text)::interval`,
    [gid, normEmail(email), DM_TTL]
  );
  return r.rows[0]?.c ?? 0;
}

/** グループの今の形をメンバー全員へ（見る人ごとに作る）。 */
async function emitGroupToMembers(gid: number): Promise<void> {
  const loaded = await loadGroup(gid);
  if (!loaded) return;
  const lk = await lookup(loaded.members.map((m) => m.email));
  for (const m of loaded.members) {
    emitPersonal(normEmail(m.email), { type: "gdm", data: { action: "group", group: toGroupDto(loaded.group, loaded.members, m.email, lk) } });
  }
}

/** 発言（system 行も）を書き、メンバー全員へ配る。text なら送った人と通知を切った人以外へ push。 */
async function insertMessage(
  gid: number,
  senderEmail: string | null,
  kind: "text" | "system" | "beagle",
  body: string,
  clientId: string | null = null,
  images: string[] = []
): Promise<{ row: MsgRow; members: MemberRow[]; lk: Lookup }> {
  // 発言・ビーグルの答えは、アーカイブされていないときだけ入れる（判定と書き込みのあいだにアーカイブされても入らない）。
  // system 行（アーカイブした・戻したの知らせなど）はいつでも入れる。
  const ins = await pool.query(
    `INSERT INTO gdm_messages (group_id, sender_email, kind, body, images)
     SELECT $1, $2, $3, $4, $5::text[] FROM gdm_groups WHERE id = $1 AND ($3 = 'system' OR archived_at IS NULL)
     RETURNING id, group_id, sender_email, kind, body, images, created_at, edited_at`,
    [gid, senderEmail, kind, body, images]
  );
  const row = ins.rows[0] as MsgRow | undefined;
  if (!row) throw new DmError(403, "forbidden", "アーカイブされたグループです（読むだけできます）");
  await pool.query(`UPDATE gdm_groups SET updated_at = now() WHERE id = $1`, [gid]);
  if (senderEmail) {
    // 送ったら、そこまで見たことにする。
    await pool.query(`UPDATE gdm_members SET last_read_id = GREATEST(last_read_id, $3) WHERE group_id = $1 AND email = $2`, [
      gid,
      normEmail(senderEmail),
      row.id,
    ]);
  }
  const loaded = await loadGroup(gid);
  const members = loaded?.members ?? [];
  const lk = await lookup([...members.map((m) => m.email), ...(senderEmail ? [senderEmail] : [])]);
  const totals = await gdmUnreadTotals(members.map((m) => m.email)).catch(() => new Map<string, number>());
  for (const m of members) {
    const e = normEmail(m.email);
    emitPersonal(e, {
      type: "gdm",
      data: {
        action: "create",
        group_id: gid,
        message: toGMessageDto(row, e, lk, clientId),
        ...(totals.has(e) ? { group_unread_count: totals.get(e) } : {}),
      },
    });
  }
  if (kind !== "system") {
    const sender = senderEmail ? normEmail(senderEmail) : "";
    const cand = members.filter((m) => normEmail(m.email) !== sender && !lk.blockers?.get(sender)?.has(normEmail(m.email)) && !m.muted && gdmEnabledFor(m.email)).map((m) => normEmail(m.email));
    // 会員でなくなった人（鍵もセッションも無い）には送らない（本文を読めず決まり文句だけが届き続けるため）
    void activeMembers(cand)
      .then((to) => pushGdm(to, row.id, gid))
      .catch((e) => console.error("gdm push:", (e as Error)?.message));
  }
  return { row, members, lk };
}

/** いま会員としてログインしている人だけ（isActiveMember を 1 回のクエリで）。 */
async function activeMembers(emails: string[]): Promise<string[]> {
  if (emails.length === 0) return [];
  const r = await pool.query(
    `SELECT e FROM unnest($1::text[]) AS e
      WHERE EXISTS (SELECT 1 FROM sessions WHERE lower(email) = e AND expires_at > now())
         OR EXISTS (SELECT 1 FROM agent_tokens WHERE lower(email) = e AND revoked_at IS NULL AND expires_at > now())`,
    [emails]
  );
  return (r.rows as { e: string }[]).map((x) => x.e);
}

function namesLine(emails: string[], names: Map<string, string | null>): string {
  return emails.map((e) => displayName(e, names)).join("、");
}

// ---- 公開する操作 ----

/** グループの一覧（最後の動きが新しい順）と未読の合計。
 *  groups: 参加していて、アーカイブされていないもの（古いアプリはこれだけを読む）。
 *  public_groups: 🌐 参加していないパブリック DM。archived_groups: 🗄 アーカイブされたパブリック DM（参加の有無によらず）。 */
export async function listGroups(actor: DmActor): Promise<{
  groups: GroupSummaryDto[];
  public_groups: GroupSummaryDto[];
  archived_groups: GroupSummaryDto[];
  group_unread_count: number;
}> {
  const me = normEmail(actor.email);
  const [mine, pub, arch] = await Promise.all([
    pool.query(
      `SELECT ${GROUP_COLS.split(", ").map((c) => `g.${c}`).join(", ")}
         FROM gdm_groups g JOIN gdm_members gm ON gm.group_id = g.id AND gm.email = $1
        WHERE g.archived_at IS NULL
        ORDER BY g.updated_at DESC, g.id DESC
        LIMIT $2`,
      [me, GDM_GROUPS_LIMIT]
    ),
    pool.query(
      `SELECT ${GROUP_COLS} FROM gdm_groups g
        WHERE g.is_public AND g.archived_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM gdm_members gm WHERE gm.group_id = g.id AND gm.email = $1)
        ORDER BY g.updated_at DESC, g.id DESC
        LIMIT $2`,
      [me, GDM_GROUPS_LIMIT]
    ),
    pool.query(
      `SELECT ${GROUP_COLS} FROM gdm_groups g
        WHERE g.is_public AND g.archived_at IS NOT NULL
        ORDER BY g.archived_at DESC, g.id DESC
        LIMIT $1`,
      [GDM_GROUPS_LIMIT]
    ),
  ]);
  const groupsMine = mine.rows as GroupRow[];
  const all = [...groupsMine, ...(pub.rows as GroupRow[]), ...(arch.rows as GroupRow[])];
  if (all.length === 0) return { groups: [], public_groups: [], archived_groups: [], group_unread_count: 0 };
  const gids = [...new Set(all.map((g) => g.id))];
  const [mr, last, unread] = await Promise.all([
    pool.query(
      `SELECT group_id, email, joined_at, joined_from_id, muted, last_read_id FROM gdm_members WHERE group_id = ANY($1::int[]) ORDER BY joined_at, email`,
      [gids]
    ),
    // 最後の発言: 参加していれば入ってから、参加していないパブリックは全部から
    pool.query(
      `SELECT DISTINCT ON (m.group_id) m.id, m.group_id, m.sender_email, m.kind, m.body, m.images, m.created_at
         FROM gdm_messages m
         JOIN gdm_groups g ON g.id = m.group_id
         LEFT JOIN gdm_members gm ON gm.group_id = m.group_id AND gm.email = $2
        WHERE m.group_id = ANY($1::int[]) AND m.created_at >= now() - ($3::text)::interval
          AND (gm.email IS NOT NULL OR g.is_public)
          AND m.id > COALESCE(gm.joined_from_id, 0)
        ORDER BY m.group_id, m.id DESC`,
      [gids, me, DM_TTL]
    ),
    pool.query(
      `SELECT gm.group_id, count(*)::int AS c
         FROM gdm_members gm JOIN gdm_messages m ON m.group_id = gm.group_id
         JOIN gdm_groups g ON g.id = gm.group_id AND g.archived_at IS NULL
        WHERE gm.email = $1 AND gm.group_id = ANY($2::int[]) AND m.kind IN ('text', 'beagle')
          AND m.sender_email IS DISTINCT FROM gm.email
          AND ${notBlockedSql("gm.email", "m.sender_email")}
          AND m.id > GREATEST(gm.last_read_id, gm.joined_from_id)
          AND m.created_at >= now() - ($3::text)::interval
        GROUP BY gm.group_id`,
      [me, gids, DM_TTL]
    ),
  ]);
  const membersBy = new Map<number, MemberRow[]>();
  for (const r of mr.rows as (MemberRow & { group_id: number })[]) {
    const arr = membersBy.get(r.group_id) ?? [];
    arr.push(r);
    membersBy.set(r.group_id, arr);
  }
  const lastBy = new Map<number, MsgRow>((last.rows as MsgRow[]).map((r) => [r.group_id, r]));
  const unreadBy = new Map<number, number>((unread.rows as { group_id: number; c: number }[]).map((r) => [r.group_id, r.c]));
  const allEmails = [...(mr.rows as MemberRow[]).map((r) => r.email), ...(last.rows as MsgRow[]).flatMap((r) => (r.sender_email ? [r.sender_email] : []))];
  const lk = await lookup(allEmails);
  const newSince = Date.now() - GDM_PUBLIC_NEW_HOURS * 3600_000;
  const summarize = (g: GroupRow, withNew = false): GroupSummaryDto => {
    const l = lastBy.get(g.id);
    const dto: GroupSummaryDto = {
      group: toGroupDto(g, membersBy.get(g.id) ?? [], me, lk),
      last_message: l ? toGMessageDto(l, me, lk) : null,
      unread_count: g.archived_at ? 0 : (unreadBy.get(g.id) ?? 0),
    };
    if (withNew) dto.is_new = new Date(g.created_at).getTime() >= newSince;
    return dto;
  };
  const groups = groupsMine.map((g) => summarize(g));
  const total = groups.reduce((n, x) => n + x.unread_count, 0);
  return {
    groups,
    public_groups: (pub.rows as GroupRow[]).map((g) => summarize(g, true)),
    archived_groups: (arch.rows as GroupRow[]).map((g) => summarize(g)),
    // 合計は一覧の上限（100 件）に関係なく全部（stream の group_unread_count と同じ数え方）
    group_unread_count: groupsMine.length >= GDM_GROUPS_LIMIT ? await getGdmUnreadTotal(me) : total,
  };
}

/** 作る。プライベートは自分のほかに 1 人以上、🌐 パブリックは自分だけでもよい。作った人は自分。 */
export async function createGroup(actor: DmActor, rawName: unknown, rawMemberIds: unknown, rawPublic: unknown = false): Promise<GroupDto> {
  if (rawPublic !== undefined && rawPublic !== null && typeof rawPublic !== "boolean") throw new DmError(400, "invalid_request", "public が不正です");
  const isPublic = rawPublic === true;
  const me = normEmail(actor.email);
  if (!gdmEnabledFor(me)) throw new DmError(403, "forbidden", "グループ DM はまだ使えません");
  const nm = normalizeGroupName(rawName);
  if (!nm.ok) throw new DmError(400, "invalid_request", `グループ名は ${GDM_MAX_NAME} 文字までです`);
  await checkAdminRate(me); // 先に数える（入れられない人の判定で、相手の状態を何度も探られないように）
  const noneChosen = rawMemberIds == null || (Array.isArray(rawMemberIds) && rawMemberIds.length === 0);
  if (isPublic && !nm.name) throw new DmError(400, "invalid_request", "パブリック DM には名前を付けてください");
  const others = isPublic && noneChosen ? [] : await resolveNewMembers(actor, rawMemberIds, new Set([me]));
  if (!isPublic && others.length === 0) throw new DmError(400, "invalid_request", "自分のほかに 1 人以上選んでください");
  if (others.length + 1 > GDM_MAX_MEMBERS) throw new DmError(400, "invalid_request", `1 グループ ${GDM_MAX_MEMBERS} 人までです`);

  const client = await pool.connect();
  let gid: number;
  try {
    await client.query("BEGIN");
    const g = await client.query(`INSERT INTO gdm_groups (name, creator_email, is_public) VALUES ($1, $2, $3) RETURNING id`, [nm.name, me, isPublic]);
    gid = g.rows[0].id as number;
    // パブリックは過去の発言も全部見える（新しいグループなので、どちらでも結果は同じ）
    const from = isPublic ? { rows: [{ m: 0 }] } : await client.query(`SELECT COALESCE(max(id), 0)::int AS m FROM gdm_messages`);
    const fromId = from.rows[0].m as number;
    await client.query(
      `INSERT INTO gdm_members (group_id, email, joined_from_id, added_by)
       SELECT $1, e, $2, $3 FROM unnest($4::text[]) AS e`,
      [gid, fromId, me, [me, ...others]]
    );
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  // 先にグループを配る（新しいメンバーの端末が、知らないグループの発言を受け取らないように）。
  await emitGroupToMembers(gid);
  const names = await resolveDisplayNames([me, ...others]);
  await insertMessage(
    gid,
    null,
    "system",
    isPublic
      ? `${displayName(me, names)}がパブリック DM を作りました${others.length ? `（${namesLine(others, names)}）` : ""}。だれでも参加・退出できます`
      : `${displayName(me, names)}がグループを作りました（${namesLine(others, names)}）`
  );
  const loaded = await loadGroup(gid);
  const lk = await lookup(loaded!.members.map((m) => m.email));
  return toGroupDto(loaded!.group, loaded!.members, me, lk);
}

/** 1 つのグループの発言（古い→新しい、30 日以内、入ってから）。 */
export async function getGroupThread(
  actor: DmActor,
  rawGid: unknown,
  opts: { before?: number; limit?: number } = {}
): Promise<{ group: GroupDto; messages: GMessageDto[]; unread_count: number; last_read_id: number; can_send: boolean }> {
  const { gid, group, members, self } = await requireViewer(actor, rawGid);
  const me = normEmail(actor.email);
  const fromId = self ? Number(self.joined_from_id) : 0; // 参加していないパブリックは全部見える
  const limit = Math.min(Math.max(opts.limit ?? DM_PAGE_LIMIT, 1), DM_PAGE_LIMIT);
  const res = await pool.query(
    `SELECT id, group_id, sender_email, kind, body, images, created_at, edited_at FROM gdm_messages
      WHERE group_id = $1 AND id > $2 AND created_at >= now() - ($3::text)::interval
        AND ($4::int IS NULL OR id < $4)
      ORDER BY id DESC LIMIT $5`,
    [gid, fromId, DM_TTL, opts.before ?? null, limit]
  );
  const rows = (res.rows as MsgRow[]).reverse();
  const lk = await lookup([...members.map((m) => m.email), ...rows.flatMap((r) => (r.sender_email ? [r.sender_email] : []))]);
  const reacts = await getReactions("gdm", rows.map((r) => r.id), me);
  const messages = rows.map((r) => toGMessageDto(r, me, lk, null, reacts.get(r.id) ?? []));
  if (!self) {
    // 🌐 参加していない人: 読むだけ（未読は数えない）
    return { group: toGroupDto(group, members, me, lk), messages, unread_count: 0, last_read_id: 0, can_send: false };
  }
  const lastRead = Math.max(Number(self.last_read_id), Number(self.joined_from_id));
  const unread = group.archived_at ? 0 : messages.filter((m) => m.kind === "text" && !m.is_author && m.id > lastRead).length;
  return {
    group: toGroupDto(group, members, me, lk),
    messages,
    unread_count: unread,
    last_read_id: Number(self.last_read_id),
    can_send: gdmEnabledFor(me) && !group.archived_at,
  };
}

const SEND_DEDUP_TTL_MS = 10 * 60_000;
const SEND_DEDUP_MAX = 2000;
const recentSends = new Map<string, { at: number; p: Promise<GMessageDto> }>();

/** 送る。返り値は送り主から見た DTO。client_id の再送は 2 重に入れない。 */
export async function sendGroupMessage(
  actor: DmActor,
  rawGid: unknown,
  rawBody: unknown,
  rawClientId: unknown = null,
  rawImages: unknown = null
): Promise<GMessageDto> {
  const images = await checkDmImages(actor.email, rawImages);
  const checked = normalizeDmBody(rawBody);
  // 写真だけ（本文なし）も送れる。
  const body = checked.ok ? checked.body : checked.error === "empty" && images.length > 0 ? "" : null;
  if (body == null) {
    throw new DmError(400, "invalid_request", !checked.ok && checked.error === "empty" ? "本文が空です" : `本文が長すぎます（${DM_MAX_BODY} 文字まで）`);
  }
  const clientId = normalizeDmClientId(rawClientId);
  if (!clientId) return insertText(actor, rawGid, body, null, images);
  await requireMember(actor, rawGid); // 再送の重複よけより先に（外された人の再送を送れたことにしない）
  const now = Date.now();
  for (const [k, v] of recentSends) {
    if (recentSends.size <= SEND_DEDUP_MAX && now - v.at < SEND_DEDUP_TTL_MS) break;
    recentSends.delete(k);
  }
  const key = `${normEmail(actor.email)}\u0000${String(rawGid)}\u0000${clientId}`;
  const hit = recentSends.get(key);
  if (hit && now - hit.at < SEND_DEDUP_TTL_MS) return { ...(await hit.p) };
  const p = insertText(actor, rawGid, body, clientId, images);
  recentSends.set(key, { at: now, p });
  try {
    return await p;
  } catch (e) {
    recentSends.delete(key);
    throw e;
  }
}

async function insertText(actor: DmActor, rawGid: unknown, body: string, clientId: string | null, images: string[] = []): Promise<GMessageDto> {
  const me = normEmail(actor.email);
  if (!gdmEnabledFor(me)) throw new DmError(403, "forbidden", "グループ DM はまだ使えません");
  const { gid, group, self } = await requireMember(actor, rawGid);
  assertWritable(group);
  const rate = await checkDmRate(me);
  if (!rate.allowed) throw new DmError(429, "rate_limited", "DM を送りすぎです。しばらく待ってください", rate.retryAfter);
  const { row, lk } = await insertMessage(gid, me, "text", body, clientId, images);
  if (group.beagle && asksBeagle(body)) scheduleGroupBeagle(gid, row.id, me, body, Number(self.last_read_id) || 0);
  return toGMessageDto(row, me, lk, clientId);
}

/** 既読を進める（単調）。自分のほかの端末にも知らせる。 */
export async function markGroupRead(actor: DmActor, rawGid: unknown, lastReadId: unknown): Promise<{ unread_count: number; group_unread_count: number }> {
  const { gid, self } = await requireViewer(actor, rawGid);
  // 🌐 参加していないパブリック DM を開いた: 記録するものは無い
  if (!self) return { unread_count: 0, group_unread_count: await getGdmUnreadTotal(actor.email) };
  const n = Number(lastReadId);
  if (!Number.isInteger(n) || n < 0 || n > 2147483647) throw new DmError(400, "invalid_request", "last_read_id が不正です");
  const me = normEmail(actor.email);
  const r = await pool.query(
    // まだ無い発言の id までは進めない（先の発言がずっと未読にならなくなるのを防ぐ）
    `UPDATE gdm_members
        SET last_read_id = GREATEST(last_read_id, LEAST($3, COALESCE((SELECT max(id) FROM gdm_messages WHERE group_id = $1), 0)))
      WHERE group_id = $1 AND email = $2 RETURNING last_read_id`,
    [gid, me, n]
  );
  const upTo = Number(r.rows[0]?.last_read_id ?? n);
  const [unread, total] = await Promise.all([unreadIn(gid, me), getGdmUnreadTotal(me)]);
  emitPersonal(me, { type: "gdm", data: { action: "read", group_id: gid, last_read_id: upTo, unread_count: unread, group_unread_count: total } });
  void syncRead(me, { scope: "gdm", group_id: gid, up_to: upTo }).catch((e) => console.error("[sync] gdm:", (e as Error)?.message));
  return { unread_count: unread, group_unread_count: total };
}

/** 名前を変える（メンバー誰でも）・自分の通知を切る／戻す。 */
export async function updateGroup(actor: DmActor, rawGid: unknown, input: Record<string, unknown>): Promise<GroupDto> {
  const { gid, group } = await requireMember(actor, rawGid);
  const me = normEmail(actor.email);
  let nameChanged = false;
  // 書く前に全体を確かめる（アーカイブと名前などを一緒に送られて、途中まで変わるのを防ぐ）
  if ((group.archived_at || input.archived === true) && ("name" in input || "beagle" in input)) assertWritable({ ...group, archived_at: group.archived_at ?? new Date() });
  if ("archived" in input) {
    if (typeof input.archived !== "boolean") throw new DmError(400, "invalid_request", "archived が不正です");
    if (!group.is_public) throw new DmError(400, "invalid_request", "アーカイブできるのはパブリック DM だけです");
    if (!gdmEnabledFor(me)) throw new DmError(403, "forbidden", "グループ DM はまだ使えません");
    if (input.archived !== !!group.archived_at) {
      await checkAdminRate(me);
      // 2 人が同時に押しても、お知らせは変わったときの 1 回だけ
      const upd = await pool.query(
        input.archived
          ? `UPDATE gdm_groups SET archived_at = now(), updated_at = now() WHERE id = $1 AND archived_at IS NULL`
          : `UPDATE gdm_groups SET archived_at = NULL, updated_at = now() WHERE id = $1 AND archived_at IS NOT NULL`,
        [gid]
      );
      if (upd.rowCount) {
        nameChanged = true;
        group.archived_at = input.archived ? new Date() : null;
        const names = await resolveDisplayNames([me]);
        await insertMessage(
          gid,
          null,
          "system",
          input.archived
            ? `${displayName(me, names)}がアーカイブしました（読むだけになります。参加者はアーカイブから戻せます）`
            : `${displayName(me, names)}がアーカイブから戻しました`
        );
        await emitGroupToMembers(gid);
      }
    }
  }

  if ("muted" in input) {
    if (typeof input.muted !== "boolean") throw new DmError(400, "invalid_request", "muted が不正です");
    await pool.query(`UPDATE gdm_members SET muted = $3 WHERE group_id = $1 AND email = $2`, [gid, me, input.muted]);
  }
  if ("beagle" in input) {
    if (typeof input.beagle !== "boolean") throw new DmError(400, "invalid_request", "beagle が不正です");
    if (!gdmEnabledFor(me)) throw new DmError(403, "forbidden", "グループ DM はまだ使えません");
    let beagleChanged = false;
    if (input.beagle !== !!group.beagle) {
      await checkAdminRate(me);
      // 2 人が同時に切り替えても、お知らせは変わったときの 1 回だけ
      const upd = await pool.query(`UPDATE gdm_groups SET beagle = $2, updated_at = now() WHERE id = $1 AND beagle IS DISTINCT FROM $2`, [gid, input.beagle]);
      beagleChanged = !!upd.rowCount;
    }
    if (beagleChanged) {
      nameChanged = true; // グループの形が変わる（全員へ配る）
      const names = await resolveDisplayNames([me]);
      await insertMessage(
        gid,
        null,
        "system",
        input.beagle
          ? `${displayName(me, names)}がビーグルを呼べるようにしました（@ビーグル で質問・要約。答えはメンバー全員に見えます。入る前の流れも、新しく入った人に要約で伝えます）`
          : `${displayName(me, names)}がビーグルを呼べないようにしました`
      );
      await emitGroupToMembers(gid);
    }
  }
  if ("name" in input) {
    if (!gdmEnabledFor(me)) throw new DmError(403, "forbidden", "グループ DM はまだ使えません");
    const nm = normalizeGroupName(input.name);
    if (!nm.ok) throw new DmError(400, "invalid_request", `グループ名は ${GDM_MAX_NAME} 文字までです`);
    if (nm.name !== group.name) {
      nameChanged = true;
      await checkAdminRate(me); // 名前を変えるのも数える（system 行と配信を増やせないように）
      await pool.query(`UPDATE gdm_groups SET name = $2, updated_at = now() WHERE id = $1`, [gid, nm.name]);
      const names = await resolveDisplayNames([me]);
      await insertMessage(
        gid,
        null,
        "system",
        nm.name ? `${displayName(me, names)}がグループ名を「${nm.name}」にしました` : `${displayName(me, names)}がグループ名を消しました`
      );
      await emitGroupToMembers(gid);
    }
  }
  const loaded = await loadGroup(gid);
  const lk = await lookup(loaded!.members.map((m) => m.email));
  const dto = toGroupDto(loaded!.group, loaded!.members, me, lk);
  // mute は自分だけの話なので、自分のほかの端末にだけ知らせる。
  if ("muted" in input && !nameChanged) emitPersonal(me, { type: "gdm", data: { action: "group", group: dto } });
  return dto;
}

/** 追加（メンバーなら誰でも）。 */
export async function addMembers(actor: DmActor, rawGid: unknown, rawIds: unknown): Promise<GroupDto> {
  const me = normEmail(actor.email);
  if (!gdmEnabledFor(me)) throw new DmError(403, "forbidden", "グループ DM はまだ使えません");
  const { gid, group, members } = await requireMember(actor, rawGid);
  assertWritable(group);
  await checkAdminRate(me);
  const existing = new Set(members.map((m) => normEmail(m.email)));
  const add = await resolveNewMembers(actor, rawIds, existing);
  if (add.length === 0) throw new DmError(400, "invalid_request", "追加する人がいません");
  // 自分で抜けた人は、そのグループに 24 時間入れ直せない（承諾なしの追加をくり返す嫌がらせを止める）。
  const recent = await pool.query(
    `SELECT 1 FROM gdm_leaves WHERE group_id = $1 AND email = ANY($2::text[]) AND left_at > now() - ($3::text)::interval LIMIT 1`,
    [gid, add, GDM_REJOIN_COOLDOWN]
  );
  if (recent.rowCount) throw new DmError(403, "forbidden", "最近このグループから抜けた人は、しばらく追加できません");
  const client = await pool.connect();
  let added: string[] = [];
  try {
    await client.query("BEGIN");
    await client.query(`SELECT id FROM gdm_groups WHERE id = $1 FOR UPDATE`, [gid]);
    // 鍵を取ってから、操作する人がまだメンバーかを確かめ直す（同時に外されていたら断る）
    const still = await client.query(`SELECT 1 FROM gdm_members WHERE group_id = $1 AND email = $2`, [gid, me]);
    if (!still.rowCount) throw new DmError(404, "not_found", "グループが見つかりません");
    const arch = await client.query(`SELECT archived_at FROM gdm_groups WHERE id = $1`, [gid]);
    if (arch.rows[0]?.archived_at) throw new DmError(403, "forbidden", "アーカイブされたグループです（読むだけできます）");
    const cnt = await client.query(`SELECT count(*)::int AS c FROM gdm_members WHERE group_id = $1`, [gid]);
    if ((cnt.rows[0].c as number) + add.length > maxMembers(group)) {
      throw new DmError(400, "invalid_request", `1 グループ ${maxMembers(group)} 人までです`);
    }
    const from = await client.query(`SELECT COALESCE(max(id), 0)::int AS m FROM gdm_messages`);
    // 🌐 パブリックは過去の発言も見える（joined_from_id 0）。過去の分は未読にしない（last_read_id をいまに）。
    const ins = await client.query(
      `INSERT INTO gdm_members (group_id, email, joined_from_id, added_by, last_read_id)
       SELECT $1, e, $2, $3, $5 FROM unnest($4::text[]) AS e
       ON CONFLICT (group_id, email) DO NOTHING RETURNING email`,
      [gid, group.is_public ? 0 : from.rows[0].m, me, add, group.is_public ? from.rows[0].m : 0]
    );
    added = (ins.rows as { email: string }[]).map((r) => r.email);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  if (added.length > 0) {
    await emitGroupToMembers(gid);
    const names = await resolveDisplayNames([me, ...added]);
    await insertMessage(gid, null, "system", `${displayName(me, names)}が${namesLine(added, names)}を追加しました`);
  }
  const loaded = await loadGroup(gid);
  const lk = await lookup(loaded!.members.map((m) => m.email));
  return toGroupDto(loaded!.group, loaded!.members, me, lk);
}

/** 🌐 パブリック DM に参加する（だれでも。アーカイブ済みは不可）。過去の発言も見える・過去の分は未読にしない。 */
export async function joinGroup(actor: DmActor, rawGid: unknown): Promise<GroupDto> {
  const me = normEmail(actor.email);
  if (!gdmEnabledFor(me)) throw new DmError(403, "forbidden", "グループ DM はまだ使えません");
  const { gid, group, self } = await requireViewer(actor, rawGid);
  if (!group.is_public) throw new DmError(404, "not_found", "グループが見つかりません");
  if (!self) {
    assertWritable(group);
    await checkAdminRate(me); // 出入りのくり返しで system 行と配信を増やせないように
    const client = await pool.connect();
    let joined = false;
    try {
      await client.query("BEGIN");
      const g = await client.query(`SELECT archived_at FROM gdm_groups WHERE id = $1 FOR UPDATE`, [gid]);
      if (!g.rows[0]) throw new DmError(404, "not_found", "グループが見つかりません");
      if (g.rows[0].archived_at) throw new DmError(403, "forbidden", "アーカイブされたグループです（読むだけできます）");
      const cnt = await client.query(`SELECT count(*)::int AS c FROM gdm_members WHERE group_id = $1`, [gid]);
      if ((cnt.rows[0].c as number) + 1 > GDM_PUBLIC_MAX_MEMBERS) {
        throw new DmError(400, "invalid_request", `1 グループ ${GDM_PUBLIC_MAX_MEMBERS} 人までです`);
      }
      const ins = await client.query(
        `INSERT INTO gdm_members (group_id, email, joined_from_id, added_by, last_read_id)
         VALUES ($1, $2, 0, $2, COALESCE((SELECT max(id) FROM gdm_messages WHERE group_id = $1), 0))
         ON CONFLICT (group_id, email) DO NOTHING RETURNING email`,
        [gid, me]
      );
      joined = !!ins.rowCount;
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    if (joined) {
      await emitGroupToMembers(gid);
      const names = await resolveDisplayNames([me]);
      await insertMessage(gid, null, "system", `${displayName(me, names)}が参加しました`);
    }
  }
  const loaded = await loadGroup(gid);
  const lk = await lookup(loaded!.members.map((m) => m.email));
  return toGroupDto(loaded!.group, loaded!.members, me, lk);
}

/** 外す（作った人だけ）・抜ける（自分なら誰でも）。作った人が抜けたら、いちばん早く入った人へ。0 人ならグループを消す。 */
export async function removeMember(actor: DmActor, rawGid: unknown, rawUserId: unknown): Promise<{ ok: true }> {
  const { gid, group, members } = await requireMember(actor, rawGid);
  const me = normEmail(actor.email);
  if (!validPeerId(rawUserId)) throw new DmError(400, "invalid_request", "相手が不正です");
  let target: string | undefined;
  if (rawUserId === actor.userId) target = me;
  else {
    const r = await pool.query(`SELECT lower(email) AS email FROM users WHERE user_id = $1`, [rawUserId]);
    target = r.rows[0]?.email;
  }
  if (!target || !members.some((m) => normEmail(m.email) === target)) throw new DmError(404, "not_found", "メンバーが見つかりません");
  const self = target === me;
  // 🌐 パブリックの退出も数える（参加と退出のくり返しで知らせ行と配信を増やせないように。security-reviewer 2026-11-09）
  if (self && group.is_public) await checkAdminRate(me);
  // 🌐 パブリックはだれでも入り直せるので、外すことはできない（本人が抜ける）
  if (!self && group.is_public) throw new DmError(403, "forbidden", "パブリック DM では外せません（本人が抜けます）");
  if (!self && normEmail(group.creator_email) !== me) throw new DmError(403, "forbidden", "外せるのはグループを作った人だけです");

  // 削除・引き継ぎ・0 人で消すを、グループの行に鍵をかけてまとめて行う（同時に抜けても作った人が消えないように）。
  const client = await pool.connect();
  let gone = false;
  let g0photo: string | null = null;
  try {
    await client.query("BEGIN");
    const g = await client.query(`SELECT creator_email, photo, is_public FROM gdm_groups WHERE id = $1 FOR UPDATE`, [gid]);
    if (!g.rows[0]) throw new DmError(404, "not_found", "グループが見つかりません");
    g0photo = g.rows[0].photo ?? null;
    if (!self) {
      // 鍵を取ってから、外す権限を確かめ直す
      if (normEmail(g.rows[0].creator_email) !== me) throw new DmError(403, "forbidden", "外せるのはグループを作った人だけです");
    }
    const del = await client.query(`DELETE FROM gdm_members WHERE group_id = $1 AND email = $2`, [gid, target]);
    if (!del.rowCount) throw new DmError(404, "not_found", "メンバーが見つかりません");
    // パブリックでも記録する（自分で入り直すのは自由。ほかの人が追加し直すのだけを 24 時間止める。security-reviewer 2026-11-09）
    if (self) {
      await client.query(
        `INSERT INTO gdm_leaves (group_id, email, left_at) VALUES ($1, $2, now())
         ON CONFLICT (group_id, email) DO UPDATE SET left_at = now()`,
        [gid, target]
      );
    }
    const rest = await client.query(`SELECT email FROM gdm_members WHERE group_id = $1 ORDER BY joined_at, email LIMIT 1`, [gid]);
    if (!rest.rows[0] && g.rows[0].is_public) {
      // 🌐 パブリックは 0 人になっても残す（一覧に出続け、だれでも参加できる。片付けはアーカイブで）
    } else if (!rest.rows[0]) {
      // 🐶 そのグループの質問と答えの記録も一緒に消す（入る前の要約が含まれうる）
      await client.query(
        `DELETE FROM beagle_ai_log WHERE app LIKE 'gdm:%' AND question_id IN (SELECT id FROM gdm_messages WHERE group_id = $1)`,
        [gid]
      );
      await client.query(`DELETE FROM gdm_groups WHERE id = $1`, [gid]);
      gone = true;
    } else if (normEmail(g.rows[0].creator_email) === target) {
      await client.query(`UPDATE gdm_groups SET creator_email = $2 WHERE id = $1`, [gid, normEmail(rest.rows[0].email)]);
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  emitPersonal(target, { type: "gdm", data: { action: "removed", group_id: gid } });
  if (gone) {
    await removePhotoFile(g0photo);
    return { ok: true };
  }
  const names = await resolveDisplayNames([me, target]);
  try {
    await insertMessage(
      gid,
      null,
      "system",
      self ? `${displayName(target, names)}が抜けました` : `${displayName(me, names)}が${displayName(target, names)}を外しました`
    );
    await emitGroupToMembers(gid);
  } catch (e) {
    // 同時に最後の人も抜けてグループが消えた（外部キー違反）。抜けること自体はできているので成功を返す。
    if ((e as { code?: string })?.code !== "23503") throw e;
  }
  return { ok: true };
}

/** 1 件（通知の本文を端末が読むとき）。メンバーでなければ（入る前の発言も）null。 */
export async function getGroupMessage(actor: DmActor, id: number): Promise<{ message: GMessageDto; group: GroupDto } | null> {
  const me = normEmail(actor.email);
  const r = await pool.query(
    `SELECT m.id, m.group_id, m.sender_email, m.kind, m.body, m.images, m.created_at, m.edited_at
       FROM gdm_messages m JOIN gdm_members gm ON gm.group_id = m.group_id AND gm.email = $2
      WHERE m.id = $1 AND m.id > gm.joined_from_id AND m.created_at >= now() - ($3::text)::interval`,
    [id, me, DM_TTL]
  );
  const row = r.rows[0] as MsgRow | undefined;
  if (!row) return null;
  const loaded = await loadGroup(row.group_id);
  if (!loaded) return null;
  const lk = await lookup([...loaded.members.map((m) => m.email), ...(row.sender_email ? [row.sender_email] : [])]);
  const reacts = await getReactions("gdm", [row.id], me);
  return { message: toGMessageDto(row, me, lk, null, reacts.get(row.id) ?? []), group: toGroupDto(loaded.group, loaded.members, me, lk) };
}

/** 編集・リアクションの対象の 1 件（メンバーで、入ってからの、30 日以内の発言）。無ければ 404（グループも明かさない）。
 *  🗄 アーカイブ済みのグループは読むだけ（403）。 */
async function loadVisibleMessage(actor: DmActor, rawId: unknown): Promise<MsgRow> {
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) throw new DmError(400, "invalid_request", "不正な ID です");
  const r = await pool.query(
    `SELECT m.id, m.group_id, m.sender_email, m.kind, m.body, m.images, m.created_at, m.edited_at
       FROM gdm_messages m JOIN gdm_members gm ON gm.group_id = m.group_id AND gm.email = $2
      WHERE m.id = $1 AND m.id > gm.joined_from_id AND m.created_at >= now() - ($3::text)::interval`,
    [id, normEmail(actor.email), DM_TTL]
  );
  const row = r.rows[0] as MsgRow | undefined;
  if (!row) throw new DmError(404, "not_found", "発言が見つかりません");
  const g = await pool.query(`SELECT archived_at FROM gdm_groups WHERE id = $1`, [row.group_id]);
  if (g.rows[0]?.archived_at) throw new DmError(403, "forbidden", "アーカイブされたグループです（読むだけできます）");
  return row;
}

/** この発言を見られるいまのメンバー（入る前の発言は見せない）。 */
function viewersOf(row: MsgRow, members: MemberRow[]): string[] {
  return members.filter((m) => Number(m.joined_from_id) < row.id).map((m) => normEmail(m.email));
}

/** ✏️ 自分の発言を直す（チャットの「タイポを修正」と同じ）。本文だけ、写真はそのまま。写真があれば本文を空にもできる。
 *  ビーグルが答えた質問は直せない（答えがかみ合わなくなる。チャットと同じ）。見られるメンバーへ `action: "edit"`。 */
export async function editGroupMessage(actor: DmActor, rawId: unknown, rawBody: unknown): Promise<GMessageDto> {
  const me = normEmail(actor.email);
  if (!gdmEnabledFor(me)) throw new DmError(403, "forbidden", "グループ DM はまだ使えません");
  const row = await loadVisibleMessage(actor, rawId);
  if (row.kind !== "text" || normEmail(row.sender_email ?? "") !== me) throw new DmError(403, "forbidden", "自分の発言だけ直せます");
  const answered = await pool.query(`SELECT 1 FROM beagle_ai_log WHERE app LIKE 'gdm:%' AND question_id = $1 LIMIT 1`, [row.id]);
  if ((answered.rowCount ?? 0) > 0) throw new DmError(403, "forbidden", "ビーグルが答えた質問は直せません");
  const rate = await checkEditRate(me);
  if (!rate.allowed) throw new DmError(429, "rate_limited", "編集が多すぎます。しばらく待ってください", rate.retryAfter);
  const checked = normalizeDmBody(rawBody);
  const body = checked.ok ? checked.body : checked.error === "empty" && (row.images?.length ?? 0) > 0 ? "" : null;
  if (body == null) {
    throw new DmError(400, "invalid_request", !checked.ok && checked.error === "empty" ? "本文が空です" : `本文が長すぎます（${DM_MAX_BODY} 文字まで）`);
  }
  const up = await pool.query(
    `UPDATE gdm_messages SET body = $2, edited_at = now()
      WHERE id = $1 AND sender_email = $3 AND kind = 'text' AND created_at >= now() - ($4::text)::interval
        AND EXISTS (SELECT 1 FROM gdm_members gm WHERE gm.group_id = gdm_messages.group_id AND gm.email = $3)
      RETURNING id, group_id, sender_email, kind, body, images, created_at, edited_at`,
    [row.id, body, me, DM_TTL]
  );
  const next = up.rows[0] as MsgRow | undefined;
  if (!next) throw new DmError(404, "not_found", "発言が見つかりません");
  const loaded = await loadGroup(next.group_id);
  const members = loaded?.members ?? [];
  const lk = await lookup([...members.map((m) => m.email), me]);
  let mine: GMessageDto | null = null;
  const viewers = viewersOf(next, members);
  const per = await reactionsForViewers("gdm", next.id, viewers);
  for (const viewer of viewers) {
    const list = per.get(viewer) ?? [];
    const dto = toGMessageDto(next, viewer, lk, null, list);
    if (viewer === me) mine = dto;
    emitPersonal(viewer, { type: "gdm", data: { action: "edit", group_id: next.group_id, message: dto } });
  }
  return mine ?? toGMessageDto(next, me, lk);
}

/** 😀 リアクションを付ける・外す（チャットと同じ絵文字・カスタム絵文字。ビーグルの答えにも付けられる、グループの知らせ行には付けない）。
 *  見られるメンバーへ `action: "reaction"`（mine は見る人ごと）。 */
export async function reactGroupMessage(
  actor: DmActor,
  rawId: unknown,
  rawEmoji: unknown
): Promise<{ added: boolean; reactions: ReactionSummary[] }> {
  const me = normEmail(actor.email);
  if (!gdmEnabledFor(me)) throw new DmError(403, "forbidden", "グループ DM はまだ使えません");
  const emoji = typeof rawEmoji === "string" ? rawEmoji : "";
  if (!emoji) throw new DmError(400, "invalid_request", "emoji が必要です");
  const row = await loadVisibleMessage(actor, rawId);
  if (row.kind === "system") throw new DmError(400, "invalid_request", "この行にはリアクションできません");
  const rate = await checkReactRate(me);
  if (!rate.allowed) throw new DmError(429, "rate_limited", "リアクションが多すぎます。しばらく待ってください", rate.retryAfter);
  const r = await toggleReactionOr400("gdm", row.id, me, emoji);
  const loaded = await loadGroup(row.group_id);
  const viewers = viewersOf(row, loaded?.members ?? []);
  const per = await reactionsForViewers("gdm", row.id, viewers);
  for (const viewer of viewers) {
    const list = viewer === me ? r.reactions : (per.get(viewer) ?? []);
    emitPersonal(viewer, { type: "gdm", data: { action: "reaction", group_id: row.group_id, message_id: row.id, reactions: list } });
  }
  return r;
}

/** 通報された発言を消す（lib/reports.ts）。開いている画面には「編集」の形で流す（removeDmByAdmin と同じ）。 */
export async function removeGroupMessageByAdmin(id: number, author: string): Promise<void> {
  const r = await pool.query(
    `DELETE FROM gdm_messages WHERE id = $1 AND sender_email = $2 AND kind = 'text' RETURNING id, group_id, sender_email, kind, body, images, created_at, edited_at`,
    [id, normEmail(author)]
  );
  const row = r.rows[0] as MsgRow | undefined;
  if (!row) return;
  const members = (await loadGroup(row.group_id))?.members ?? [];
  const lk = await lookup([...members.map((m) => m.email), normEmail(author)]);
  const gone: MsgRow = { ...row, body: REMOVED_BY_ADMIN, images: [] };
  for (const v of viewersOf(row, members)) {
    emitPersonal(v, { type: "gdm", data: { action: "edit", group_id: row.group_id, message: toGMessageDto(gone, v, lk) } });
  }
}

/** 30 日を過ぎた発言を消す（1 対 1 の掃除から呼ぶ）。 */
export async function purgeExpiredGdm(): Promise<number> {
  const r = await pool.query(`DELETE FROM gdm_messages WHERE created_at < now() - ($1::text)::interval`, [DM_TTL]);
  return r.rowCount ?? 0;
}

/** capabilities の features.gdm。 */
export function gdmCapability(enabled: boolean, scopes: string[]) {
  return {
    enabled,
    path: "/api/agent/gdm",
    send: enabled && scopes.includes("chat"),
    max_body: DM_MAX_BODY,
    max_name: GDM_MAX_NAME,
    max_members: GDM_MAX_MEMBERS,
    ttl_hours: DM_TTL_HOURS,
    rate_limit_per_hour: 60,
    // グループの写真: POST/DELETE {path}/:gid/photo（multipart の photo）。読むのは DTO の photo（鍵の Bearer）。
    photo: true,
    photo_max_bytes: GDM_PHOTO_MAX_BYTES,
    // 🐶 PATCH {path}/:gid { beagle: true|false }。答えは is_beagle の発言（kind "text"）。
    beagle: true,
    // 🌐 パブリック DM: POST {path} { name, public: true, member_ids? }、POST {path}/:gid/join、PATCH {path}/:gid { archived }。
    //   一覧は public_groups（参加していない）・archived_groups（アーカイブ済み）も返す。参加していなくても GET {path}/:gid で読める。
    public: true,
    archive: true,
    public_max_members: GDM_PUBLIC_MAX_MEMBERS,
    // ✏️ PATCH {path}/messages/:id { body } → { message }（自分の発言だけ）。😀 POST {path}/messages/:id/reactions { emoji } → { added, reactions }。
    edit: true,
    reactions: true,
    // stream: event "gdm" — { action: "create" | "read" | "group" | "removed", ... }（docs/group-dm-spec.md）
    //   / { action: "edit", group_id, message } / { action: "reaction", group_id, message_id, reactions }
    stream_event: "gdm",
  };
}

// ---- グループの写真（docs/group-dm-spec.md）----
// 変えられるのはメンバーなら誰でも（名前と同じ）。正方形 512px の WebP にし、位置情報などは落とす。
// 置き場所は data/gdm-photos（public の外。/api/media からは読めない）。30 日では消さず、グループが消えるときに消す。

export const GDM_PHOTO_SIDE = 512;
export const GDM_PHOTO_MAX_BYTES = 15 * 1024 * 1024;
/** 1 枚の画素数の上限（512px のアイコンには十分。画像爆弾よけ）。 */
const GDM_PHOTO_MAX_PIXELS = 40_000_000;

/** 写真を受け取る前の確かめ（本文を読む前に、メンバーか・使えるかを見る）。 */
export async function assertCanSetPhoto(actor: DmActor, rawGid: unknown): Promise<void> {
  if (!gdmEnabledFor(actor.email)) throw new DmError(403, "forbidden", "グループ DM はまだ使えません");
  const { group } = await requireMember(actor, rawGid);
  assertWritable(group);
}
const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);
const PHOTO_FILE_RE = /^g\d+-[a-f0-9]{16}\.webp$/;

export function gdmPhotoDir(): string {
  return process.env.GDM_PHOTO_DIR || path.join(process.cwd(), "data", "gdm-photos");
}
// turbopackIgnore: 動的なパスだとビルドが全体を追跡しにいく（警告の表示で Turbopack が落ちた、2026-11-06）
const photoFilePath = (file: string) => path.join(/*turbopackIgnore: true*/ gdmPhotoDir(), file);

async function removePhotoFile(file: string | null | undefined): Promise<void> {
  if (!file || !PHOTO_FILE_RE.test(file)) return;
  await rm(photoFilePath(file), { force: true }).catch(() => {});
}

/** 写真を設定する（取り替えも）。返り値は見る人から見たグループ。 */
export async function setGroupPhoto(actor: DmActor, rawGid: unknown, data: Buffer, mime: string): Promise<GroupDto> {
  const me = normEmail(actor.email);
  if (!gdmEnabledFor(me)) throw new DmError(403, "forbidden", "グループ DM はまだ使えません");
  const { gid, group: g0 } = await requireMember(actor, rawGid);
  assertWritable(g0);
  if (!PHOTO_TYPES.has((mime || "").toLowerCase())) throw new DmError(400, "invalid_request", "JPEG・PNG・WebP の写真を選んでください");
  if (data.length === 0 || data.length > GDM_PHOTO_MAX_BYTES) throw new DmError(400, "invalid_request", "写真が大きすぎます");
  await checkAdminRate(me);
  let out: Buffer;
  try {
    out = await withImageSlot(async () => {
      // 形式は送り手の申告（Content-Type）ではなく中身で確かめる（SVG・PDF・多ページの形式を解かさない）
      const meta = await sharp(data, { limitInputPixels: GDM_PHOTO_MAX_PIXELS }).metadata();
      if (!["jpeg", "png", "webp", "heif"].includes(meta.format ?? "") || (meta.pages ?? 1) > 1) throw new Error("format");
      return sharp(data, { autoOrient: true, failOn: "error", limitInputPixels: GDM_PHOTO_MAX_PIXELS })
        .resize(GDM_PHOTO_SIDE, GDM_PHOTO_SIDE, { fit: "cover", position: "attention" })
        .keepIccProfile() // 色だけは残す（位置情報などのメタデータは既定で落ちる）
        .webp({ quality: 82, effort: 4 })
        .toBuffer();
    });
  } catch {
    throw new DmError(400, "invalid_request", "この写真は読めませんでした");
  }
  const file = `g${gid}-${crypto.randomBytes(8).toString("hex")}.webp`;
  await mkdir(/*turbopackIgnore: true*/ gdmPhotoDir(), { recursive: true });
  await writeFile(photoFilePath(file), out);
  // 前のファイル名は同じクエリで取る（同時の取り替えでファイルが残らないように）
  const r = await pool.query(
    `UPDATE gdm_groups g SET photo = $2, updated_at = now()
       FROM (SELECT id, photo FROM gdm_groups WHERE id = $1 FOR UPDATE) old
      WHERE g.id = old.id RETURNING old.photo AS prev`,
    [gid, file]
  );
  if (!r.rowCount) {
    await removePhotoFile(file); // 同時にグループが消えた
    throw new DmError(404, "not_found", "グループが見つかりません");
  }
  await removePhotoFile(r.rows[0]?.prev);
  return afterPhotoChange(actor, gid, "グループの写真を変えました");
}

/** 写真を外す。 */
export async function removeGroupPhoto(actor: DmActor, rawGid: unknown): Promise<GroupDto> {
  const me = normEmail(actor.email);
  if (!gdmEnabledFor(me)) throw new DmError(403, "forbidden", "グループ DM はまだ使えません");
  const { gid, group } = await requireMember(actor, rawGid);
  assertWritable(group);
  if (!group.photo) {
    const loaded = (await loadGroup(gid))!;
    return toGroupDto(loaded.group, loaded.members, me, await lookup(loaded.members.map((m) => m.email)));
  }
  await checkAdminRate(me);
  await pool.query(`UPDATE gdm_groups SET photo = NULL, updated_at = now() WHERE id = $1`, [gid]);
  await removePhotoFile(group.photo);
  return afterPhotoChange(actor, gid, "グループの写真を外しました");
}

async function afterPhotoChange(actor: DmActor, gid: number, what: string): Promise<GroupDto> {
  const me = normEmail(actor.email);
  const names = await resolveDisplayNames([me]);
  await emitGroupToMembers(gid);
  await insertMessage(gid, null, "system", `${displayName(me, names)}が${what}`);
  const loaded = await loadGroup(gid);
  const lk = await lookup(loaded!.members.map((m) => m.email));
  return toGroupDto(loaded!.group, loaded!.members, me, lk);
}

/** 写真のファイルを読む（メンバーだけ）。無ければ null。 */
export async function readGroupPhoto(email: string, rawGid: unknown): Promise<Buffer | null> {
  const gid = parseGroupId(rawGid);
  const r = await pool.query(
    `SELECT g.photo FROM gdm_groups g
      WHERE g.id = $1 AND (g.is_public OR EXISTS (SELECT 1 FROM gdm_members gm WHERE gm.group_id = g.id AND gm.email = $2))`,
    [gid, normEmail(email)]
  );
  const file = r.rows[0]?.photo as string | undefined;
  if (!file || !PHOTO_FILE_RE.test(file)) return null;
  try {
    return await readFile(photoFilePath(file));
  } catch {
    return null;
  }
}

// ---- 🐶 グループのビーグル（lib/gdm-beagle.ts、docs/group-dm-spec.md）----
// 上限はチャットのビーグルと共通（beagle_ai_log: 1 人 24 時間 30 回・全体 300 回）。答えられないとき（上限・切った・抜けた）は黙る。

// 1 人 1 つずつ（答えを待つあいだに続けて送っても、上限を数えてから記録するまでの隙間ですり抜けない。security-reviewer 2026-11-06）
const beagleInFlight = new Set<string>();

function scheduleGroupBeagle(gid: number, questionId: number, asker: string, body: string, lastReadId: number): void {
  const key = normEmail(asker);
  if (!beagleServerEnabledFor(asker) || beagleInFlight.has(key)) return;
  beagleInFlight.add(key);
  void answerGroupBeagle(gid, questionId, asker, body, lastReadId)
    .catch((e) => console.error("gdm beagle:", (e as Error)?.message))
    .finally(() => beagleInFlight.delete(key));
}

/** @ビーグル に答えてグループに出す（テストからも呼ぶ）。答えたら true。 */
export async function answerGroupBeagle(gid: number, questionId: number, askerEmail: string, body: string, lastReadId: number): Promise<boolean> {
  const asker = normEmail(askerEmail);
  const loaded = await loadGroup(gid);
  const self = loaded?.members.find((m) => normEmail(m.email) === asker);
  if (!loaded?.group.beagle || !self || loaded.group.archived_at) return false;
  const done = await pool.query(`SELECT 1 FROM beagle_ai_log WHERE question_id = $1 AND app LIKE 'gdm:%'`, [questionId]);
  if (done.rowCount) return false;
  if (!(await beagleUnderLimits(asker, false))) return false;

  const hist = await pool.query(
    `SELECT id, group_id, sender_email, kind, body, images, created_at, edited_at FROM gdm_messages
      WHERE group_id = $1 AND id < $2 AND created_at >= now() - ($3::text)::interval
      ORDER BY id DESC LIMIT $4`,
    [gid, questionId, DM_TTL, GDM_BEAGLE_HISTORY]
  );
  const rows = (hist.rows as MsgRow[]).reverse();
  const lk = await lookup([...loaded.members.map((m) => m.email), ...rows.map((r) => r.sender_email ?? "").filter(Boolean)]);
  const history: GdmBeagleLine[] = rows.map((r) => ({
    id: r.id,
    kind: r.kind === "system" ? "system" : r.kind === "beagle" ? "beagle" : "text",
    name: r.sender_email ? displayName(r.sender_email, lk.names) : "",
    // 写真はビーグルには見えない: 写真があることだけ伝える（写真だけの発言を空行にしない）。
    body: photoNote(r.body, r.images),
    at: r.created_at,
  }));
  const dto = toGroupDto(loaded.group, loaded.members, asker, lk);
  const content = buildGroupBeaglePrompt({
    title: dto.title,
    memberCount: dto.member_count,
    askerName: displayName(asker, lk.names),
    question: stripBeagleCall(body),
    history,
    joinedFromId: Number(self.joined_from_id) || 0,
    lastReadId,
  });
  const r = await sakuraChat({
    model: BEAGLE_MODEL,
    messages: [
      { role: "system", content: GDM_BEAGLE_SYSTEM_PROMPT },
      { role: "user", content },
    ],
    temperature: 0.4,
    max_tokens: SERVER_MAX_TOKENS,
    reasoning_effort: "low",
    signal: AbortSignal.timeout(120_000),
  });
  const answer = sanitizeBeagleAnswer(r.content, SERVER_MAX_CHARS);
  if (!answer) return false;
  // 考えているあいだに切られた・質問した人が抜けたら出さない
  const again = await loadGroup(gid);
  if (!again?.group.beagle || !again.members.some((m) => normEmail(m.email) === asker)) return false;
  const logged = await pool.query(
    `INSERT INTO beagle_ai_log (chat_message_id, question_id, question_body, answer, ai_by_email, app)
     VALUES (NULL, $1, $2, $3, $4, $5)
     ON CONFLICT (question_id) WHERE app LIKE 'gdm:%' DO NOTHING
     RETURNING id`,
    [questionId, body, answer, asker, `gdm:server:${r.model}`]
  );
  if (!logged.rowCount) return false;
  try {
    await insertMessage(gid, SYSTEM_EMAIL, "beagle", answer);
  } catch (e) {
    // 出せなかったら記録も戻す（回数を使わせず、また答えられるように）
    await pool.query(`DELETE FROM beagle_ai_log WHERE id = $1`, [logged.rows[0].id]).catch(() => {});
    throw e;
  }
  return true;
}

/** 🐶 ビーグルに渡す本文: 写真が付いていれば「（写真 N 枚・中身は見えません）」を添える。 */
export function photoNote(body: string, images: string[] | null | undefined): string {
  const n = images?.length ?? 0;
  if (n === 0) return body;
  const note = `（写真 ${n} 枚・中身は見えません）`;
  return body ? `${body} ${note}` : note;
}
