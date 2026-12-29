/* Dori News (drinews) library.
 * drikin's daily newsletter: only drikin@gmail.com can create/edit/publish.
 * Members can view published articles + comment.
 */
import { notBlockedSql } from "./blocks";
import { pool } from "./db";
import { mdToHtml } from "./md";
import { gravatarUrl } from "./posts";
import { emailToUserId, emailToUserIds } from "./user";

export const DRINEWS_AUTHOR_EMAIL = "drikin@gmail.com";

export type DrinewsStatus = "draft" | "published";

/**
 * An article as serialized to the client. `authorId` is the opaque public
 * identifier; `isAuthor` is computed per-viewer (true only for the article's
 * own author) so the UI can show edit controls without knowing the address.
 */
export interface DrinewsArticle {
  id: number;
  authorId: string | null;
  isAuthor: boolean;
  title: string;
  bodyMd: string;
  bodyHtml: string;
  headerImage: string | null;  // path like /api/drinews/image/<filename>
  status: DrinewsStatus;
  scheduledAt: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  commentCount: number;
}

/**
 * A comment as serialized to the client. `canDelete` is per-viewer: true for
 * the comment's own author and for drikin (admin moderation).
 */
export interface DrinewsComment {
  id: number;
  articleId: number;
  authorId: string | null;
  isAuthor: boolean;
  canDelete: boolean;
  authorName: string | null;
  authorAvatar: string | null;
  comment: string;
  createdAt: string;
}

/** 見出し・件名用の題名。新しい記事は題名に「ドリ日記」が入っているので重ねない（過去の号は「2026年8月10日号」）。 */
export function drinewsHeading(title: string): string {
  return title.startsWith("ドリ日記") ? title : `ドリ日記: ${title}`;
}

export function isDrikin(email: string): boolean {
  return email.toLowerCase() === DRINEWS_AUTHOR_EMAIL.toLowerCase();
}

const rowToArticle = async (
  r: any,
  viewerEmail: string | null,
  authorId: string | null
): Promise<DrinewsArticle> => ({
  id: r.id,
  authorId: authorId ?? "",
  isAuthor: viewerEmail != null && r.author_email === viewerEmail,
  title: r.title,
  bodyMd: r.body_md,
  bodyHtml: r.body_html,
  headerImage: r.header_image ?? null,
  status: r.status,
  scheduledAt: r.scheduled_at ? new Date(r.scheduled_at).toISOString() : null,
  publishedAt: r.published_at ? new Date(r.published_at).toISOString() : null,
  createdAt: new Date(r.created_at).toISOString(),
  updatedAt: new Date(r.updated_at).toISOString(),
  commentCount: Number(r.comment_count) || 0,
});

/** Create a new article (draft). */
export async function createDrinews(input: {
  authorEmail: string;
  title: string;
  bodyMd: string;
  bodyHtml: string;
  headerImage?: string | null;
}): Promise<DrinewsArticle> {
  const res = await pool.query(
    `INSERT INTO drinews_articles (author_email, title, body_md, body_html, header_image, status)
     VALUES ($1, $2, $3, $4, $5, 'draft')
     RETURNING *`,
    [input.authorEmail, input.title, input.bodyMd, mdToHtml(input.bodyMd), input.headerImage ?? null]
  );
  return rowToArticle(
    res.rows[0],
    input.authorEmail,
    await emailToUserId(input.authorEmail)
  );
}

/** Update a draft article (only own / drikin). Optionally set a schedule time. */
export async function updateDrinews(
  id: number,
  input: {
    title: string;
    bodyMd: string;
    bodyHtml: string;
    headerImage?: string | null;
    scheduledAt?: string | null;
  }
): Promise<DrinewsArticle> {
  // headerImage: undefined = keep existing (don't touch), null = clear, string = set
  const headerClause =
    input.headerImage === undefined ? "header_image" : "$5";
  const params: any[] = [id, input.title, input.bodyMd, mdToHtml(input.bodyMd)];
  if (input.headerImage !== undefined) params.push(input.headerImage);
  const scIdx = params.length + 1; // next $N for scheduled_at
  params.push(input.scheduledAt ?? null);

  const res = await pool.query(
    `UPDATE drinews_articles
     SET title = $2, body_md = $3, body_html = $4,
         header_image = ${headerClause},
         scheduled_at = COALESCE($${scIdx}, scheduled_at),
         updated_at = now()
     WHERE id = $1 AND status = 'draft'
     RETURNING *`,
    params
  );
  if (res.rows.length === 0) throw new Error("not_found_or_published");
  return rowToArticle(
    res.rows[0],
    null,
    await emailToUserId(res.rows[0].author_email)
  );
}

/** Publish an article immediately (drikin only). Sets published_at to now. */
export async function publishDrinews(id: number): Promise<DrinewsArticle> {
  const res = await pool.query(
    `UPDATE drinews_articles SET status = 'published', published_at = now(), updated_at = now()
     WHERE id = $1
     RETURNING *`,
    [id]
  );
  if (res.rows.length === 0) throw new Error("not_found");
  const article = await rowToArticle(
    res.rows[0],
    null,
    await emailToUserId(res.rows[0].author_email)
  );
  await postDrinewsToFeed(article);
  return article;
}

/** Poster identity for the timeline feed entry (matches episode auto-posts). */
export const FEED_SYSTEM_EMAIL = "system@backspace.fm";
export const FEED_SYSTEM_NAME = "ビーグル";

/**
 * Post a single "new drinews" entry to the timeline feed, as Beagle.
 * Idempotent via the unique index on posts.drinews_article_id — calling this
 * again for the same article is a no-op.
 */
export async function postDrinewsToFeed(article: DrinewsArticle): Promise<void> {
  const portalUrl = process.env.DRINEWS_PORTAL_URL || "https://bsm.backspace.fm";
  const link = `${portalUrl}/?drinews=${article.id}`;
  const text = `📮 ${drinewsHeading(article.title)}\n${link}`;
  const urlPreview = JSON.stringify({ url: link, title: article.title, siteName: "ドリ日記" });
  await pool.query(
    `INSERT INTO posts (author_email, author_name, text, url_preview, source_ghost_id, drinews_article_id, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7, now()))
     ON CONFLICT (drinews_article_id) WHERE drinews_article_id IS NOT NULL DO NOTHING`,
    [
      FEED_SYSTEM_EMAIL,
      FEED_SYSTEM_NAME,
      text,
      urlPreview,
      null,
      article.id,
      article.publishedAt ? new Date(article.publishedAt) : null,
    ]
  );
}

/** Revert a published article back to draft (drikin only). Clears published_at and scheduled_at —
 *  a past scheduled_at would make the next cron run publish and email it a second time. */
export async function unpublishDrinews(id: number): Promise<DrinewsArticle> {
  const res = await pool.query(
    `UPDATE drinews_articles SET status = 'draft', published_at = NULL, scheduled_at = NULL, updated_at = now()
     WHERE id = $1 AND status = 'published'
     RETURNING *`,
    [id]
  );
  if (res.rows.length === 0) throw new Error("not_found_or_not_published");
  await pool.query(`UPDATE drinews_deliveries SET closed_at = now() WHERE article_id = $1`, [id]); // 送り残しを自動で送らない
  return rowToArticle(
    res.rows[0],
    null,
    await emailToUserId(res.rows[0].author_email)
  );
}

/** Delete an article (drikin only). Comments on it are removed via ON DELETE CASCADE. */
export async function deleteDrinews(id: number): Promise<void> {
  const res = await pool.query(`DELETE FROM drinews_articles WHERE id = $1`, [id]);
  if (res.rowCount === 0) throw new Error("not_found");
}

/** List published articles, newest first (for members). */
export async function listPublishedDrinews(
  viewerEmail: string | null = null
): Promise<DrinewsArticle[]> {
  const res = await pool.query(
    `SELECT a.*, (SELECT count(*) FROM drinews_comments c WHERE c.article_id = a.id) AS comment_count
     FROM drinews_articles a
     WHERE a.status = 'published'
     ORDER BY a.published_at DESC`
  );
  const ids = await emailToUserIds(res.rows.map((r) => r.author_email));
  return Promise.all(
    res.rows.map((r) =>
      rowToArticle(r, viewerEmail, ids.get(r.author_email?.trim().toLowerCase()) ?? null)
    )
  );
}

/** List all articles including drafts (drikin only). Newest first. */
export async function listAllDrinews(
  viewerEmail: string | null = null
): Promise<DrinewsArticle[]> {
  const res = await pool.query(
    `SELECT a.*, (SELECT count(*) FROM drinews_comments c WHERE c.article_id = a.id) AS comment_count
     FROM drinews_articles a
     ORDER BY COALESCE(a.published_at, a.updated_at) DESC`
  );
  const ids = await emailToUserIds(res.rows.map((r) => r.author_email));
  return Promise.all(
    res.rows.map((r) =>
      rowToArticle(r, viewerEmail, ids.get(r.author_email?.trim().toLowerCase()) ?? null)
    )
  );
}

/** Get one article by id. */
export async function getDrinews(
  id: number,
  viewerEmail: string | null = null
): Promise<DrinewsArticle | null> {
  const res = await pool.query(
    `SELECT a.*, (SELECT count(*) FROM drinews_comments c WHERE c.article_id = a.id) AS comment_count
     FROM drinews_articles a WHERE a.id = $1`,
    [id]
  );
  return res.rows.length
    ? rowToArticle(
        res.rows[0],
        viewerEmail,
        await emailToUserId(res.rows[0].author_email)
      )
    : null;
}

/** Get comments for an article, oldest first. */
export async function listComments(
  articleId: number,
  viewerEmail: string | null = null
): Promise<DrinewsComment[]> {
  const res = await pool.query(
    `SELECT * FROM drinews_comments WHERE article_id = $1 AND ${notBlockedSql("$2", "drinews_comments.author_email")} ORDER BY created_at ASC`,
    [articleId, viewerEmail ?? ""]
  );
  const viewerIsDrikin = viewerEmail != null && isDrikin(viewerEmail);
  const ids = await emailToUserIds(res.rows.map((r) => r.author_email));
  return Promise.all(
    res.rows.map(async (r) => {
      const isAuthor = viewerEmail != null && r.author_email === viewerEmail;
      return {
        id: r.id,
        articleId: r.article_id,
        authorId: ids.get(r.author_email?.trim().toLowerCase()) ?? "",
        isAuthor,
        canDelete: isAuthor || viewerIsDrikin,
        authorName: r.author_name,
        authorAvatar: gravatarUrl(r.author_email),
        comment: r.comment,
        createdAt: new Date(r.created_at).toISOString(),
      };
    })
  );
}

/** Add a comment to a published article (member).
 *  If it did NOT come from a timeline reply (sourcePostId null), mirror it into
 *  the Beagle feed post's replies so both sides stay in sync. */
export async function addComment(
  articleId: number,
  input: { authorEmail: string; authorName: string | null; comment: string },
  opts?: { sourcePostId?: number | null }
): Promise<DrinewsComment> {
  // Only allow commenting on published articles
  const art = await pool.query(`SELECT status FROM drinews_articles WHERE id = $1`, [articleId]);
  if (art.rows.length === 0) throw new Error("not_found");
  if (art.rows[0].status !== "published") throw new Error("not_published");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const res = await client.query(
      `INSERT INTO drinews_comments (article_id, author_email, author_name, comment, source_post_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [articleId, input.authorEmail, input.authorName, input.comment, opts?.sourcePostId ?? null]
    );
    const r = res.rows[0];

    // Mirror: a REAL drinews comment (not from a timeline reply) → add an
    // equivalent reply to the Beagle feed post for this article. The resulting
    // reply carries source_drinews_comment_id so it is never mirrored back.
    if (!opts?.sourcePostId) {
      const feed = await client.query(
        `SELECT id FROM posts WHERE drinews_article_id = $1 AND parent_id IS NULL LIMIT 1`,
        [articleId]
      );
      if (feed.rows.length > 0) {
        await client.query(
          `INSERT INTO posts (author_email, author_name, text, parent_id, source_drinews_comment_id)
           VALUES ($1, $2, $3, $4, $5)`,
          [input.authorEmail, input.authorName, input.comment, feed.rows[0].id, r.id]
        );
      }
    }

    await client.query("COMMIT");
    return {
      id: r.id,
      articleId: r.article_id,
      authorId: (await emailToUserId(r.author_email)) ?? "",
      // The caller just posted this comment, so it is by definition theirs and
      // they may delete it.
      isAuthor: true,
      canDelete: true,
      authorName: r.author_name,
      authorAvatar: gravatarUrl(r.author_email),
      comment: r.comment,
      createdAt: new Date(r.created_at).toISOString(),
    };
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

/** Delete a comment. Allowed for the comment author or drikin (admin). */
export async function deleteComment(
  commentId: number,
  userEmail: string
): Promise<{ ok: boolean; error?: string }> {
  const res = await pool.query(`SELECT author_email FROM drinews_comments WHERE id = $1`, [commentId]);
  if (res.rows.length === 0) return { ok: false, error: "not_found" };
  const author = res.rows[0].author_email;
  if (author !== userEmail && !isDrikin(userEmail)) {
    return { ok: false, error: "権限がありません" };
  }
  await pool.query(`DELETE FROM drinews_comments WHERE id = $1`, [commentId]);
  return { ok: true };
}

/** Find the draft article's email author (for permission checks). */
export async function getDrinewsAuthor(id: number): Promise<string | null> {
  const res = await pool.query(`SELECT author_email FROM drinews_articles WHERE id = $1`, [id]);
  return res.rows.length ? res.rows[0].author_email : null;
}

/** 配信がいま走っている記事（1 プロセスなのでメモリで足りる。切れた後の続きは DB の記録で分かる）。
 *  モジュールが別々に読まれても 1 つになるよう globalThis に置く。 */
const g = globalThis as unknown as { __drinewsDelivering?: Set<number> };
const delivering = (g.__drinewsDelivering ??= new Set<number>());
/** 頼まれてからこの時間は、送れなかった分を自動で送り直す。古い号が突然届かないように切る。 */
export const DELIVERY_RETRY_HOURS = 24;
/** 続けてこの数だけ失敗したら、送り先ごと落ちているとみて今回はやめる（次の実行で続きから）。 */
const DELIVERY_GIVE_UP_AFTER = 5;
/** 同じ人に自動で試す回数の上限。 */
const DELIVERY_MAX_ATTEMPTS = 5;
/** 1 人ずつの記録を始めた時（本番に出した後の時刻）。テストでは環境変数で動かす。 */
const deliveryLogSince = () => new Date(process.env.DRINEWS_DELIVERY_SINCE || "2026-12-26T09:00:00+09:00");

/** 記録を始める前に一度公開した号で、配信の記録が無い = 前にもう全員に送ったかもしれない。
 *  下書きに戻して出し直しても分かるよう、最初の公開のときの告知の投稿（日時が変わらない）も見る。 */
export async function maybeMailedBefore(articleId: number): Promise<boolean> {
  const r = await pool.query(
    `SELECT 1 FROM drinews_articles a
      WHERE a.id = $1
        AND NOT EXISTS (SELECT 1 FROM drinews_deliveries d WHERE d.article_id = a.id)
        AND (a.published_at < $2 OR EXISTS (SELECT 1 FROM posts p WHERE p.drinews_article_id = a.id AND p.created_at < $2))`,
    [articleId, deliveryLogSince()]
  );
  return r.rows.length > 0;
}

export class DrinewsDeliveryError extends Error {
  constructor(readonly code: "busy" | "already_scheduled" | "no_record" | "members_unavailable", message: string) {
    super(message);
  }
}

export interface DeliveryResult {
  /** 今回送った数 */
  sent: number;
  /** 今回送れなかった数（retry・宛先の誤り・届いたか不明） */
  skipped: number;
  /** 前に送ってあるので送らなかった数 */
  already: number;
  /** 届いたか分からない人の数（前の回の分も） */
  unknown: number;
  /** まだ送れていない数。後で自動で送る */
  left: number;
  /** 送れないと分かった数（宛先の誤り・何度も失敗。前の回の分も） */
  failed: number;
}

/** 失敗の見分け。届いていないと言い切れるときだけ、自動で送り直す（言い切れないと 2 通になりうる）。 */
function deliveryFailure(e: unknown): "failed" | "rejected" | "unknown" {
  const err = e as { message?: string; cause?: { code?: string } };
  const m = /^Mailgun error: (\d+)([\s\S]*)/.exec(err?.message ?? "");
  // 400 でも差出人の設定などの誤りは全員に共通なので、宛先の誤りだと分かるときだけ「宛先が悪い」にする
  if (m) return m[1] === "400" && /(^|[^a-z])'?to'? parameter/i.test(m[2]) ? "rejected" : "failed";
  return ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"].includes(err?.cause?.code ?? "") ? "failed" : "unknown";
}

/** 手動の配信（📧 メール配信）。まだ送っていない人にだけ送る。
 *  unknown = 届いたか分からない人にも送る、force = 記録を始める前の号でも送る（どちらも画面で確かめてから）。 */
export async function requestDrinewsEmail(article: DrinewsArticle, opts: { unknown?: boolean; force?: boolean } = {}): Promise<DeliveryResult> {
  const known = await pool.query(`SELECT 1 FROM drinews_deliveries WHERE article_id = $1`, [article.id]);
  if (!known.rows[0]) {
    // 予約で公開したもの（公開の時刻 = 予約の時刻）は、記録が無くても、そのとき全員に送っている
    if (article.scheduledAt && article.scheduledAt === article.publishedAt)
      throw new DrinewsDeliveryError("already_scheduled", "この記事は、予約の公開のときに配信済みです");
    if (!opts.force && (await maybeMailedBefore(article.id)))
      throw new DrinewsDeliveryError("no_record", "この記事は配信の記録を始める前のものです。前に配信していれば、全員に 2 通目が届きます");
  }
  if (delivering.has(article.id)) throw new DrinewsDeliveryError("busy", "いま配信しているところです。終わるまでお待ちください");
  await openDelivery(pool, article.id);
  return sendDrinewsEmail(article, { manual: true, unknown: opts.unknown });
}

async function openDelivery(db: Pick<typeof pool, "query">, articleId: number): Promise<void> {
  await db.query(
    `INSERT INTO drinews_deliveries (article_id) VALUES ($1)
     ON CONFLICT (article_id) DO UPDATE SET requested_at = now(), completed_at = NULL, closed_at = NULL, next_try_at = now(), stalls = 0`,
    [articleId]
  );
}

/**
 * Send a published drinews article to all paid members via Mailgun — each member once.
 * Each email contains the full article HTML + a link back to the portal for commenting.
 * 1 人ごとに「送る」と記録してから送るので、二度押し・予約と手動・再起動の後でも同じ人には 1 通だけ。
 * 送り終えるまで drinews_deliveries が開いたままになり、processScheduledDrinews が続きを送る。
 */
export async function sendDrinewsEmail(article: DrinewsArticle, opts: { manual?: boolean; unknown?: boolean } = {}): Promise<DeliveryResult> {
  if (delivering.has(article.id)) throw new DrinewsDeliveryError("busy", "いま配信しているところです。終わるまでお待ちください");
  delivering.add(article.id);
  const id = article.id;
  try {
    const { listMembers, isPaidMember } = await import("./ghost");
    const { sendEmail } = await import("./mailgun");

    let recipients: string[];
    try {
      const members = await listMembers();
      recipients = [...new Set(members.filter(isPaidMember).map((m) => m.email.trim().toLowerCase()))];
      if (!recipients.length) throw new Error("有料会員が 0 人と返ってきた");
    } catch (e) {
      console.error(`drinews email #${id}: members unavailable, will retry:`, (e as Error)?.message);
      throw new DrinewsDeliveryError(
        "members_unavailable",
        `会員の一覧を取れないので（Ghost が応答していません）、まだ送っていません。復旧したら自動で送ります（${DELIVERY_RETRY_HOURS} 時間まで）`
      );
    }
    // 前の回が途中で切れた（再起動など）: 送っていた 1 人は、届いたか分からない
    await pool.query(`UPDATE drinews_delivery_log SET status = 'unknown' WHERE article_id = $1 AND status = 'sending'`, [id]);
    if (opts.unknown) await pool.query(`UPDATE drinews_delivery_log SET status = 'failed' WHERE article_id = $1 AND status = 'unknown'`, [id]);
    const log = new Map<string, { status: string; attempts: number; at: Date }>(
      (await pool.query(`SELECT email, status, attempts, at FROM drinews_delivery_log WHERE article_id = $1`, [id])).rows.map((r) => [r.email, r])
    );
    const again = (e: string) => {
      const l = log.get(e);
      return l?.status === "failed" && (opts.manual || l.attempts < DELIVERY_MAX_ATTEMPTS);
    };
    // まだ試していない人が先。失敗した人は古い順に後ろ（いつも失敗する人が先頭にいても、残りに届くように）
    const queue = [
      ...recipients.filter((e) => !log.has(e)),
      ...recipients.filter(again).sort((a, b) => log.get(a)!.at.getTime() - log.get(b)!.at.getTime()),
    ];
    const mail = drinewsMail(article);

    const out: DeliveryResult = { sent: 0, skipped: 0, already: recipients.filter((e) => log.get(e)?.status === "sent").length, unknown: 0, left: 0, failed: 0 };
    let inARow = 0;
    let stopped = "";
    let lastError = "";
    for (const to of queue) {
      // 下書きに戻した・消したら、そこで止める
      const open = await pool.query(`SELECT 1 FROM drinews_deliveries WHERE article_id = $1 AND closed_at IS NULL`, [id]);
      if (!open.rows[0]) {
        stopped = "closed";
        break;
      }
      const claimed = await pool.query(
        `INSERT INTO drinews_delivery_log (article_id, email, status) VALUES ($1, $2, 'sending')
         ON CONFLICT (article_id, email) DO UPDATE SET status = 'sending', attempts = drinews_delivery_log.attempts + 1, at = now()
           WHERE drinews_delivery_log.status = 'failed'
         RETURNING email`,
        [id, to]
      );
      if (!claimed.rows.length) {
        out.already++;
        continue;
      }
      let status = "sent";
      try {
        await sendEmail({ to, ...mail });
        out.sent++;
        inARow = 0;
      } catch (e) {
        status = deliveryFailure(e);
        lastError = String((e as Error)?.message ?? e).split(to).join("***").slice(0, 160);
        out.skipped++;
        inARow++;
      }
      await pool.query(`UPDATE drinews_delivery_log SET status = $3, at = now() WHERE article_id = $1 AND email = $2`, [id, to, status]);
      // 返事が来ないときは、届いたか分からない人を増やさないよう、すぐ止める
      if (status === "unknown" || inARow >= DELIVERY_GIVE_UP_AFTER) {
        stopped = status === "unknown" ? "no_answer" : "failing";
        break;
      }
    }

    const end = (await pool.query(`SELECT email, status, attempts FROM drinews_delivery_log WHERE article_id = $1`, [id])).rows;
    const tried = new Map(end.map((r) => [r.email as string, r as { status: string; attempts: number }]));
    out.unknown = end.filter((r) => r.status === "unknown").length;
    out.failed = end.filter((r) => r.status === "rejected" || (r.status === "failed" && r.attempts >= DELIVERY_MAX_ATTEMPTS)).length;
    if (stopped !== "closed") {
      out.left = recipients.filter((e) => {
        const l = tried.get(e);
        return !l || (l.status === "failed" && l.attempts < DELIVERY_MAX_ATTEMPTS);
      }).length;
      if (!out.left) await pool.query(`UPDATE drinews_deliveries SET completed_at = now() WHERE article_id = $1`, [id]);
      else if (stopped)
        // 1 通も送れない間は 10・20・40・80・160 分と間隔を延ばす。少しでも送れたら、たまの失敗なので 10 分後から
        await pool.query(
          `UPDATE drinews_deliveries SET next_try_at = now() + make_interval(mins => CASE WHEN $2 THEN 10 ELSE 10 * (2 ^ LEAST(stalls, 4))::int END),
                  stalls = CASE WHEN $2 THEN 0 ELSE stalls + 1 END
            WHERE article_id = $1`,
          [id, out.sent > 0]
        );
    }
    console.log(
      `drinews email #${id}${opts.manual ? " (manual)" : ""}: sent=${out.sent} skipped=${out.skipped} already=${out.already} unknown=${out.unknown} failed=${out.failed} left=${out.left}` +
        `${stopped ? ` stopped=${stopped}` : ""}${lastError ? ` last="${lastError}"` : ""}`
    );
    return out;
  } finally {
    delivering.delete(id);
  }
}

/** 送り終えていない配信の続き。頼まれてから DELIVERY_RETRY_HOURS まで、公開中の記事だけ。 */
async function resumeDeliveries(skip: ReadonlySet<number>): Promise<number> {
  const old = await pool.query(
    `UPDATE drinews_deliveries SET closed_at = now()
     WHERE completed_at IS NULL AND closed_at IS NULL AND requested_at <= now() - make_interval(hours => $1) RETURNING article_id`,
    [DELIVERY_RETRY_HOURS]
  );
  for (const r of old.rows) console.error(`drinews email #${r.article_id}: gave up after ${DELIVERY_RETRY_HOURS} hours — some members did not get it`);
  const open = await pool.query(
    `SELECT a.* FROM drinews_deliveries d JOIN drinews_articles a ON a.id = d.article_id
     WHERE d.completed_at IS NULL AND d.closed_at IS NULL AND a.status = 'published'
       AND d.requested_at > now() - make_interval(hours => $1) AND d.next_try_at <= now()
     ORDER BY d.requested_at`,
    [DELIVERY_RETRY_HOURS]
  );
  let sent = 0;
  for (const row of open.rows) {
    if (skip.has(row.id) || delivering.has(row.id)) continue;
    try {
      sent += (await sendDrinewsEmail(await rowToArticle(row, null, null))).sent;
    } catch (e) {
      console.error(`drinews email #${row.id} (resume) failed:`, (e as Error)?.message);
    }
  }
  return sent;
}

function drinewsMail(article: DrinewsArticle): { subject: string; text: string; html: string } {
  const portalUrl = process.env.DRINEWS_PORTAL_URL || "https://bsm.backspace.fm";
  return {
    subject: `📮 ${drinewsHeading(article.title)}`,
    text: `${article.title}\n\n${article.headerImage ? `${portalUrl}${article.headerImage}\n\n` : ""}${stripHtml(article.bodyHtml)}\n\n━━━━━━━━━━━━━━━━━━━━━━\n💬 この記事にコメントする／サイトで読む:\n${portalUrl}/?drinews=${article.id}\n━━━━━━━━━━━━━━━━━━━━━━`,
    html: `
          <div style="font-family: 'Hiragino Sans','Meiryo',sans-serif; max-width: 620px; margin: 0 auto; color:#111827;">
            <div style="background:#15803d; color:#fff; padding:18px 24px; border-radius:10px 10px 0 0;">
              <div style="font-size:13px; opacity:0.8;">📮 ドリ日記</div>
              <h1 style="margin:4px 0 0; font-size:22px; line-height:1.4;">${escapeHtml(article.title)}</h1>
            </div>
            ${article.headerImage ? `<img src="${portalUrl}${article.headerImage}" alt="" style="width:100%; display:block; border:0; border-bottom:1px solid #e5e7eb;" />` : ""}
            <div style="border:1px solid #e5e7eb; border-top:none; border-radius:0 0 10px 10px; padding:24px; line-height:1.8;">
              ${article.bodyHtml}
            </div>
            <div style="text-align:center; margin:24px 0 8px;">
              <a href="${portalUrl}/?drinews=${article.id}" style="display:inline-block; background:#15803d; color:#fff; padding:14px 28px; border-radius:999px; text-decoration:none; font-size:16px; font-weight:bold;">
                💬 サイトで読む・コメントする
              </a>
            </div>
            <p style="text-align:center; font-size:12px; color:#6b7280; margin:4px 0 24px;">
              <a href="${portalUrl}/?drinews=${article.id}" style="color:#6b7280;">${portalUrl}/?drinews=${article.id}</a>
            </p>
          </div>
        `,
  };
}

function stripHtml(html: string): string {
  // Full plain-text version (no truncation — include the entire article body).
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Set an article's scheduled publish time (JST 18:00). Drikin only.
 * Returns the updated article.
 */
export async function scheduleDrinews(
  id: number,
  scheduledAtISO: string
): Promise<DrinewsArticle> {
  const res = await pool.query(
    `UPDATE drinews_articles SET scheduled_at = $2, updated_at = now()
     WHERE id = $1 AND status = 'draft'
     RETURNING *`,
    [id, scheduledAtISO]
  );
  if (res.rows.length === 0) throw new Error("not_found_or_published");
  return rowToArticle(
    res.rows[0],
    null,
    await emailToUserId(res.rows[0].author_email)
  );
}

/**
 * Process scheduled publications: any draft whose scheduled_at has passed
 * gets published + emailed. Idempotent: only touches drafts, marks published
 * atomically so a crash/retry won't double-email.
 * Returns list of published article ids.
 */
export async function processScheduledDrinews(): Promise<{
  published: number[];
  emailsSent: number;
}> {
  const due = await pool.query(
    `SELECT * FROM drinews_articles
     WHERE status = 'draft' AND scheduled_at <= now()
     ORDER BY scheduled_at ASC
     LIMIT 20`
  );

  const published: number[] = [];
  const tried = new Set<number>();
  let emailsSent = 0;

  for (const row of due.rows) {
    // 記録を始める前に一度公開した号の出し直し: 公開だけして、メールは本人が確かめて押すまで送らない
    const mailedBefore = await maybeMailedBefore(row.id);
    // Atomically claim this article as published (prevents double processing), and open its delivery in the
    // same transaction: a crash right after this must not leave a published article that never gets mailed.
    const client = await pool.connect();
    let claimed;
    try {
      await client.query("BEGIN");
      claimed = await client.query(
        `UPDATE drinews_articles
       SET status = 'published', published_at = COALESCE(scheduled_at, now()), updated_at = now()
       WHERE id = $1 AND status = 'draft'
       RETURNING *`,
      [row.id]
      );
      if (claimed.rows.length && !mailedBefore) await openDelivery(client, row.id);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    if (claimed.rows.length === 0) continue; // already handled by another run

    const article = await rowToArticle(
      claimed.rows[0],
      null,
      await emailToUserId(claimed.rows[0].author_email)
    );
    published.push(article.id);
    tried.add(article.id);

    try {
      await postDrinewsToFeed(article);
    } catch (e: any) {
      console.error(`drinews feed post failed for #${article.id}:`, e.message);
    }

    if (mailedBefore) {
      console.error(`drinews email #${article.id}: not mailed automatically (published once before the delivery log began)`);
      continue;
    }
    try {
      const result = await sendDrinewsEmail(article);
      emailsSent += result.sent;
    } catch (e: any) {
      console.error(`drinews schedule email failed for #${article.id}:`, e.message);
    }
  }

  emailsSent += await resumeDeliveries(tried);
  return { published, emailsSent };
}