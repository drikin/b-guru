/* ⚑ 通報（オーナー 2026-12-28「案どおり作って」）。投稿・返信・チャット・DM・グループ DM・プロフィール・ボイスから。
 *   - 中身は送られてきた文ではなく、サーバが番号から引いて写しを取る（チャットは 24 時間、DM は 30 日で消えるため）。
 *     通報できるのは自分が読めるものだけ。「無い」と「読めない」は同じ 404
 *   - DM・グループ DM は、通報された 1 通だけを写す（前後の会話は管理者にも見せない）
 *   - 見られるのは管理者だけ。通報された人が管理者なら、その人には知らせず、一覧にも出さず、操作もさせない。相手には知らせない
 *   - 管理者にはビーグルからの DM で知らせる（種類と一覧の場所だけ。中身と名前は書かない）
 *   - 写真とチャットの動画は写しを取る（動画: オーナー 2027-01-01「残す」。1 日で消えるため）。タイムラインの動画は付いていたことだけ
 *   - 写しは、対応してから 90 日、対応しなくても 180 日で消す
 * 写しの本文は会員が書いたもの。AI には渡さない。 */
import path from "path";
import { constants, copyFile, link, mkdir, readdir, rm, statfs, writeFile } from "fs/promises";
import sharp from "sharp";
import { ADMIN_EMAILS, isAdmin } from "./admin";
import { CHAT_TTL, CHAT_VIDEO_RE, deleteChatMessage, splitChatMedia } from "./chat";
import { pool } from "./db";
import { resolveDisplayNames } from "./display-name";
import { DM_TTL, dmEnabledFor, sendSystemDm } from "./dm";
import { dmMediaDir } from "./dm-media";
import { featureEnabledFor } from "./feature-flag";
import { withImageSlot } from "./image-resize";
import { emitLive } from "./live";
import { deletePost, SYSTEM_EMAIL } from "./posts";
import { REPORT_DETAIL_MAX, REPORT_REASONS, type ReportReason } from "./report-reasons";
import { isSuspended, setSuspended } from "./suspend";
import { emailToUserIds, userIdToEmail } from "./user";

export type ReportKind = "post" | "chat" | "dm" | "gdm" | "user" | "voice";
export const REPORTS_PER_HOUR = 20;
const REPORT_MAX_IMAGES = 5;
/** ディスクの空きがこれより少なければ、動画の写しは取らない（わざと溜められてもサーバを止めない）。 */
const REPORT_VIDEO_MIN_FREE = 10 * 1024 ** 3;
const REPORTS_URL = "https://bsm.backspace.fm/settings/reports";

type Out = { status: number; body: Record<string, unknown>; headers: Record<string, string> };
const out = (status: number, body: Record<string, unknown>): Out => ({ status, body, headers: {} });
const bad = (error: string) => out(400, { error, code: "invalid_request" });
const missing = () => out(404, { error: "見つかりません", code: "not_found" });
const norm = (e: string) => (e || "").trim().toLowerCase();

type Found = { author: string; body: string; images: string[]; video?: string };

/** 通報された中身（通報する人が読めるものだけ）。 */
async function loadContent(me: string, kind: ReportKind, id: number): Promise<Found | null> {
  let r;
  if (kind === "post") {
    r = await pool.query(
      `SELECT author_email AS author, concat_ws(E'\\n', text, CASE WHEN video_url IS NOT NULL THEN '（動画つき）' END, CASE WHEN audio_url IS NOT NULL THEN '（音声つき）' END) AS body,
              ARRAY(SELECT url FROM post_images i WHERE i.post_id = posts.id ORDER BY i.sort_order, i.id) AS images
         FROM posts WHERE id = $1`,
      [id]
    );
  } else if (kind === "chat") {
    r = await pool.query(
      `SELECT author_email AS author, body, images FROM chat_messages
        WHERE id = $1 AND kind IS NULL AND created_at >= now() - ($2::text)::interval`,
      [id, CHAT_TTL]
    );
  } else if (kind === "dm") {
    // 届いたものだけ（自分が送ったものは下で断る）。
    r = await pool.query(
      `SELECT sender_email AS author, body, images FROM dm_messages
        WHERE id = $1 AND recipient_email = $2 AND created_at >= now() - ($3::text)::interval`,
      [id, me, DM_TTL]
    );
  } else if (kind === "gdm") {
    r = await pool.query(
      `SELECT m.sender_email AS author, m.body, m.images FROM gdm_messages m
         JOIN gdm_groups g ON g.id = m.group_id
         LEFT JOIN gdm_members gm ON gm.group_id = m.group_id AND gm.email = $2
        WHERE m.id = $1 AND m.kind = 'text' AND m.created_at >= now() - ($3::text)::interval
          AND ((gm.email IS NOT NULL AND m.id > gm.joined_from_id) OR ($4 AND gm.email IS NULL AND g.is_public))`,
      [id, me, DM_TTL, dmEnabledFor(me) && featureEnabledFor("GROUP_DM_ENABLED", me)]
    );
  } else return null;
  const x = r.rows[0] as { author: string | null; body: string; images: string[] | null } | undefined;
  if (!x?.author) return null;
  // 🎬 動画が付いていたことは本文にも残す（写しが取れなかったときのため）。
  const media = splitChatMedia(x.images);
  const body = media.video ? [x.body, "（動画つき）"].filter(Boolean).join("\n") : x.body ?? "";
  return { author: norm(x.author), body, ...media };
}

/** 通報する。`target`: 投稿・発言は番号、プロフィールは user_id。 */
export async function createReport(
  email: string,
  input: { kind?: unknown; id?: unknown; user_id?: unknown; reason?: unknown; detail?: unknown }
): Promise<Out> {
  const me = norm(email);
  const kind = input.kind as ReportKind;
  if (!["post", "chat", "dm", "gdm", "user"].includes(kind)) return bad("通報の種類が不正です");
  if (typeof input.reason !== "string" || !Object.hasOwn(REPORT_REASONS, input.reason)) return bad("理由を選んでください");
  const detail = typeof input.detail === "string" ? input.detail.trim() : "";
  if (detail.length > REPORT_DETAIL_MAX) return bad(`くわしい説明は ${REPORT_DETAIL_MAX} 文字までです`);

  let found: Found | null = null;
  let id = 0;
  if (kind === "user") {
    const target = typeof input.user_id === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(input.user_id) ? await userIdToEmail(input.user_id) : null;
    if (target) found = { author: norm(target), body: "", images: [] };
  } else {
    id = Number(input.id);
    if (!Number.isInteger(id) || id <= 0 || id > 2147483647) return bad("番号が不正です");
    found = await loadContent(me, kind, id);
  }
  if (!found) return missing();
  if (found.author === me) return bad("自分のものは通報できません");
  if (found.author === norm(SYSTEM_EMAIL)) return bad("ビーグルや番組の投稿は通報できません");
  return addReport(me, kind, id, found, input.reason as ReportReason, detail || null);
}

/** 書いて管理者に知らせる（ボイスの通報 lib/voice-actions.ts からも）。同じものの通報がまだ対応前なら、増やさず理由と説明を書き足す。 */
export async function addReport(me: string, kind: ReportKind, id: number, found: Found, reason: ReportReason, detail: string | null): Promise<Out> {
  // 1 人ずつ順に（同時に送って回数の上限を抜けられないように）。
  const client = await pool.connect();
  let reportId: number | null = null;
  try {
    await client.query("BEGIN");
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('report:' || $1))`, [me]);
    const n = await client.query(`SELECT count(*)::int AS n FROM content_reports WHERE reporter_email = $1 AND created_at > now() - interval '1 hour'`, [me]);
    if (n.rows[0].n >= REPORTS_PER_HOUR) {
      await client.query("ROLLBACK");
      return out(429, { error: "通報が続いています。しばらくしてからもう一度お試しください", code: "rate_limited" });
    }
    const r = await client.query(
      `INSERT INTO content_reports (kind, target_id, target_email, reporter_email, reason, detail, body)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (kind, target_id, target_email, reporter_email) WHERE handled_at IS NULL
       DO UPDATE SET detail = left(concat_ws(E'\n', content_reports.detail, '（追記）' || $8 || COALESCE('：' || $6, '')), 4000)
       RETURNING id, (xmax = 0) AS fresh`,
      [kind, id, norm(found.author), me, reason, detail, found.body, REPORT_REASONS[reason]]
    );
    reportId = r.rows[0]?.fresh ? r.rows[0].id : null;
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  if (reportId != null) {
    await saveMedia(reportId, found).catch((e) => console.error("[reports] media:", (e as Error)?.message));
    void tellAdmins(me, norm(found.author), reason).catch((e) => console.error("[reports] notify:", (e as Error)?.message));
  }
  return out(200, { apiVersion: 1, ok: true });
}

async function tellAdmins(reporter: string, target: string, reason: ReportReason): Promise<void> {
  for (const a of ADMIN_EMAILS) {
    if (a === reporter || a === target) continue;
    await sendSystemDm(a, `⚑ 通報が届きました（${REPORT_REASONS[reason]}）。\n${REPORTS_URL}`).catch((e) =>
      console.error("[reports] dm:", (e as Error)?.message)
    );
  }
}

// ---- 写真と動画の写し（管理者だけが見る。public の外） ----

export function reportMediaDir(): string {
  return process.env.REPORT_MEDIA_DIR || path.join(process.cwd(), "data", "report-media");
}
const REPORT_FILE_RE = /^r(\d+)-(?:\d+\.webp|v\.(?:mp4|webm|mov))$/;
const REPORT_TYPES: Record<string, string> = { ".webp": "image/webp", ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime" };
const isVideoName = (name: string) => !name.endsWith(".webp");
const uploadsDir = () => path.join(process.cwd(), "public", "uploads");
const filePath = (name: string) => path.join(/*turbopackIgnore: true*/ reportMediaDir(), name);

/** チャットの動画の写し。同じファイルに別の名前を付けるだけ（ハードリンク）なので、100MB でも一瞬で、何人が通報しても場所を取らない。
 *  元の名前が 1 日で消えても、写しを消すまで中身は残る。別のディスクなら本当に写す。 */
async function saveVideo(reportId: number, url: string): Promise<string | null> {
  if (!CHAT_VIDEO_RE.test(url)) return null;
  const f = url.slice("/api/media/".length);
  const from = path.join(/*turbopackIgnore: true*/ uploadsDir(), f);
  const name = `r${reportId}-v${path.extname(f)}`;
  try {
    await mkdir(/*turbopackIgnore: true*/ reportMediaDir(), { recursive: true });
    const disk = await statfs(/*turbopackIgnore: true*/ reportMediaDir());
    if (disk.bavail * disk.bsize < REPORT_VIDEO_MIN_FREE) throw new Error("ディスクの空きが少ないので写しを取らない");
    await link(from, filePath(name)).catch((e) => {
      if ((e as { code?: string }).code === "ENOENT") throw e;
      return copyFile(from, filePath(name), constants.COPYFILE_FICLONE);
    });
    return name;
  } catch (e) {
    console.error("[reports] video:", (e as { code?: string }).code ?? (e as Error)?.message);
    return null;
  }
}

async function saveMedia(reportId: number, { images: urls, video }: Found): Promise<void> {
  const names: string[] = [];
  const save = (list: string[]) => pool.query(`UPDATE content_reports SET images = $2 WHERE id = $1`, [reportId, list]);
  const videoName = video ? await saveVideo(reportId, video) : null; // 先に（消される前に）
  if (videoName) await save([videoName]); // 写真の途中で落ちても、動画の写しは見えるように
  for (const u of urls.slice(0, REPORT_MAX_IMAGES)) {
    const f = /^\/api\/media\/([A-Za-z0-9_.-]+)$/.exec(u)?.[1];
    if (!f || f.includes("..")) continue;
    try {
      const from = path.join(/*turbopackIgnore: true*/ f.startsWith("dm-") ? dmMediaDir() : uploadsDir(), f);
      // 縮めて書き直す（位置情報を落とす。写しに元の大きさは要らない）。
      const buf = await withImageSlot(() =>
        sharp(from, { autoOrient: true, limitInputPixels: 100_000_000 }).resize(1600, 1600, { fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer()
      );
      const name = `r${reportId}-${names.length}.webp`;
      await mkdir(/*turbopackIgnore: true*/ reportMediaDir(), { recursive: true });
      await writeFile(filePath(name), buf);
      names.push(name);
    } catch (e) {
      console.error("[reports] image:", (e as Error)?.message);
    }
  }
  if (names.length) await save(videoName ? [...names, videoName] : names);
}

/** 写しの写真・動画の場所と型（管理者だけ。自分が通報されたものは見られない）。 */
export async function reportMediaFile(admin: string, name: string): Promise<{ path: string; type: string } | null> {
  const m = REPORT_FILE_RE.exec(name);
  if (!m || !isAdmin(admin)) return null;
  const r = await pool.query(`SELECT 1 FROM content_reports WHERE id = $1 AND $2 = ANY(images) AND target_email <> $3`, [Number(m[1]), name, norm(admin)]);
  return r.rows.length ? { path: filePath(name), type: REPORT_TYPES[path.extname(name)] } : null;
}

// ---- 管理者の一覧と操作 ----

export type ReportDto = {
  id: number;
  kind: ReportKind;
  reason: string;
  detail: string | null;
  body: string;
  images: string[];
  /** 🎬 チャットの動画の写し。 */
  video: string | null;
  /** 動画が付いていたのに、写しが無い。 */
  videoMissing: boolean;
  target: { userId: string | null; name: string; suspended: boolean; admin: boolean };
  reporter: { userId: string | null; name: string };
  createdAt: string;
  handledAt: string | null;
  handledBy: string | null;
  contentDeleted: boolean;
  /** 投稿なら、開く番号（返信は親の投稿）。消えていれば null。 */
  openPostId: number | null;
  canDelete: boolean;
};

export async function listReports(admin: string): Promise<{ open: number; reports: ReportDto[] }> {
  if (!isAdmin(admin)) return { open: 0, reports: [] };
  const me = norm(admin);
  const [r, c] = await Promise.all([
    pool.query(
      `SELECT c.*, p.id AS post_id, p.parent_id, (s.email IS NOT NULL) AS suspended
         FROM content_reports c
         LEFT JOIN posts p ON c.kind = 'post' AND p.id = c.target_id
         LEFT JOIN suspended_members s ON s.email = c.target_email
        WHERE c.target_email <> $1
        ORDER BY (c.handled_at IS NOT NULL), c.id DESC LIMIT 200`,
      [me]
    ),
    pool.query(`SELECT count(*)::int AS n FROM content_reports WHERE handled_at IS NULL AND target_email <> $1`, [me]),
  ]);
  const emails = [...new Set(r.rows.flatMap((x) => [x.target_email, x.reporter_email, x.handled_by].filter(Boolean) as string[]))];
  const [names, ids] = await Promise.all([resolveDisplayNames(emails), emailToUserIds(emails)]);
  const name = (e: string | null) => (e ? names.get(e) || "（名前なし）" : "");
  return {
    open: c.rows[0].n,
    reports: r.rows.map((x) => {
      const media = x.images as string[];
      const video = media.find(isVideoName);
      return {
      id: x.id,
      kind: x.kind,
      reason: REPORT_REASONS[x.reason as ReportReason] ?? x.reason,
      detail: x.detail,
      body: x.body,
      images: media.filter((n) => !isVideoName(n)).map((n) => `/api/admin/reports/media/${n}`),
      video: video ? `/api/admin/reports/media/${video}` : null,
      videoMissing: x.kind === "chat" && !video && /(^|\n)（動画つき）$/.test(x.body),
      target: { userId: ids.get(x.target_email) ?? null, name: name(x.target_email), suspended: x.suspended, admin: isAdmin(x.target_email) },
      reporter: { userId: ids.get(x.reporter_email) ?? null, name: name(x.reporter_email) },
      createdAt: new Date(x.created_at).toISOString(),
      handledAt: x.handled_at ? new Date(x.handled_at).toISOString() : null,
      handledBy: x.handled_by ? name(x.handled_by) : null,
      contentDeleted: !!x.content_deleted_at,
      openPostId: x.post_id ? (x.parent_id ?? x.post_id) : null,
      canDelete: !x.content_deleted_at && ["post", "chat", "dm", "gdm"].includes(x.kind),
      };
    }),
  };
}

/** action: "handled" | "reopen" | "delete" | "suspend" | "unsuspend" */
export async function actOnReport(admin: string, rawId: unknown, action: unknown): Promise<Out> {
  if (!isAdmin(admin)) return missing();
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) return bad("番号が不正です");
  const me = norm(admin);
  const r = await pool.query(`SELECT * FROM content_reports WHERE id = $1 AND target_email <> $2`, [id, me]);
  const x = r.rows[0];
  if (!x) return missing();
  switch (action) {
    case "handled":
      await pool.query(`UPDATE content_reports SET handled_at = now(), handled_by = $2 WHERE id = $1 AND handled_at IS NULL`, [id, me]);
      break;
    case "reopen":
      // 同じ人がまた通報していれば戻せない（対応前は 1 件だけ）。
      try {
        await pool.query(`UPDATE content_reports SET handled_at = NULL, handled_by = NULL WHERE id = $1`, [id]);
      } catch (e) {
        if ((e as { code?: string }).code !== "23505") throw e;
        return bad("同じ内容の新しい通報があります");
      }
      break;
    case "delete": {
      const e = await deleteContent(x.kind, x.target_id, x.target_email);
      if (e) return bad(e);
      await pool.query(
        `UPDATE content_reports SET content_deleted_at = now() WHERE kind = $1 AND target_id = $2 AND content_deleted_at IS NULL`,
        [x.kind, x.target_id]
      );
      break;
    }
    case "suspend":
    case "unsuspend": {
      const s = await setSuspended(me, x.target_email, action === "suspend");
      if ("error" in s) return bad(s.error);
      break;
    }
    default:
      return bad("操作が不正です");
  }
  console.log(`[reports] #${id} ${String(action)}`);
  return out(200, { ok: true, suspended: await isSuspended(x.target_email) });
}

/** 通報されたものを消す。もう無ければ、消えたことにする。だめなら理由を返す。 */
async function deleteContent(kind: ReportKind, id: number, author: string): Promise<string | null> {
  if (kind === "post") {
    const r = await deletePost(id, author, { asAdmin: true });
    if (!r.ok && r.error !== "not_found") return r.error ?? "消せませんでした";
    emitLive({ type: "post", postId: id, action: "delete" });
    return null;
  }
  if (kind === "chat") {
    await deleteChatMessage(id);
    emitLive({ type: "chat", action: "delete", message: { id } });
    return null;
  }
  if (kind === "dm" || kind === "gdm") {
    // 写真は、どの発言にも付いていないものとして 1 日で消える（lib/dm-media.ts）。
    const { removeDmByAdmin } = await import("./dm");
    const { removeGroupMessageByAdmin } = await import("./gdm");
    await (kind === "dm" ? removeDmByAdmin(id, author) : removeGroupMessageByAdmin(id, author));
    return null;
  }
  return "消すものがありません";
}

/** 対応してから 90 日、対応しなくても 180 日で消す。記録の無い写真も。 */
export async function purgeOldReports(): Promise<number> {
  const r = await pool.query(
    `DELETE FROM content_reports WHERE handled_at < now() - interval '90 days' OR created_at < now() - interval '180 days' RETURNING images`
  );
  const names = r.rows.flatMap((x) => x.images as string[]).filter((n) => REPORT_FILE_RE.test(n));
  await Promise.all(names.map((n) => rm(filePath(n), { force: true }).catch(() => {})));
  let files: string[] = [];
  try {
    files = (await readdir(/*turbopackIgnore: true*/ reportMediaDir())).filter((n) => REPORT_FILE_RE.test(n));
  } catch {
    return r.rowCount ?? 0;
  }
  if (files.length) {
    const ids = [...new Set(files.map((n) => Number(REPORT_FILE_RE.exec(n)![1])))];
    const live = new Set((await pool.query(`SELECT id FROM content_reports WHERE id = ANY($1::int[])`, [ids])).rows.map((x) => x.id as number));
    await Promise.all(files.filter((n) => !live.has(Number(REPORT_FILE_RE.exec(n)![1]))).map((n) => rm(filePath(n), { force: true }).catch(() => {})));
  }
  return r.rowCount ?? 0;
}
