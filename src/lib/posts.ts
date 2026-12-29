/* Feed posts library: DB CRUD + image + URL preview helpers */
import { postFileUrls, removeUnusedFiles } from "./post-files";
import crypto from "crypto";
import { avatarPathForMd5 } from "./custom-avatar";
import { pool } from "./db";
import { mutedUserToken, noMutedWordSql } from "./muted-words";
import { notBlockedSql } from "./blocks";
import { fetchUrlPreview, UrlPreview } from "./urlpreview";
import { emitLive } from "./live";
import { invalidateOnPostChange, sharedCache } from "./shared-cache";
import { buildPostPoll, endsAtOf, type PostPoll } from "./poll";
import { isActiveClubKey } from "./club-store";
import { isAdmin } from "./admin";
import { ensureUserId } from "./user";
import type { FeedPost as ClientFeedPost } from "./feed";

export interface FeedPost {
  id: number;
  /** Opaque public author id (users.user_id). NEVER the email — the timeline
   *  payload is served to every logged-in member, so an email here leaks it. */
  authorId: string;
  /** True when the VIEWER is the author. Computed server-side in SQL
   *  (`p.author_email = $1`) because the client cannot derive it from an
   *  opaque authorId without knowing the viewer's own email. */
  isAuthor: boolean;
  authorName: string | null;
  authorAvatar?: string | null;
  parentId?: number | null;
  replyCount?: number;
  /** Direct replies to this post, chronological (newest-last). Used for inline
   *  "insert between cards" rendering in the grouped timeline. */
  replies?: FeedPost[];
  /** Latest activity time: the max of this post's created_at and its newest
   *  reply's created_at. Used to bump a group/post to the top of the timeline
   *  when a comment is inserted. */
  lastActivityAt?: string;
  /** If this post is currently pinned by its author (within the 24h window). */
  pinnedAt?: string | null;
  /** Hot-topic only: number of comments (incl. whispers) in the last 7 days. */
  recentComments?: number;
  text: string;
  images: string[]; // relative or absolute URLs
  /** At most one video attachment (nullable URL), rendered as a <video> player. */
  videoUrl?: string | null;
  /** At most one audio attachment (nullable URL), rendered as an <audio> player. */
  audioUrl?: string | null;
  urlPreview: UrlPreview | null;
  likeCount: number;
  likedByMe: boolean;
  /** True when the VIEWER has this post's author in their favorites
   *  (お気に入り). Viewer-personal state — never broadcast via SSE. */
  favoriteByMe: boolean;
  /** True when the VIEWER has bookmarked this post (ブックマーク).
   *  Viewer-personal state — never broadcast via SSE. */
  bookmarkedByMe: boolean;
  createdAt: string;
  /** 投稿に付いたアンケート（投票）。 */
  poll?: PostPoll | null;
  /** 部活動ラベル（自動分類 or 手動付け替え）。キーは src/lib/clubs.ts の CLUB_KEYS、
   *  NULL=該当なし。ルート投稿にのみ付く（返信は親に従属）。 */
  club?: string | null;
  /** この投稿の部活ラベルが手動（投稿者/admin）で付け替えられたか。 */
  clubManual?: boolean;
  /** エージェント由来マーク（"agent"）。DB の posts.via から。UI でさりげなく表示。 */
  via?: string | null;
}

export interface NewPostInput {
  /** Author's email — INTERNAL only (posts.author_email). Never returned to a
   *  client: the public shape carries the opaque `authorId` instead. */
  authorEmail: string;
  authorName: string | null;
  text: string;
  images?: string[];
  /** At most one video URL for this post (single nullable column). */
  videoUrl?: string | null;
  /** At most one audio URL for this post (single nullable column). */
  audioUrl?: string | null;
  parentId?: number | null;
  /** Whisper reply: appended to the group but does NOT bump last_activity,
   *  so the timeline position stays unchanged. */
  isWhisper?: boolean;
  /** When non-null, this post is a mirror of an existing drinews comment
   *  (i.e. came FROM the drinews article side). It must NOT be re-mirrored
   *  back into drinews_comments (breaks the loop). */
  sourceDrinewsCommentId?: number | null;
  /** 任意のアンケート（投票）。ルート投稿のみ（返信では無視）。 */
  poll?: { question: string; options: string[]; durationHours: number } | null;
  /** エージェント由来マーク（"agent"）。DB の posts.via に保存される。 */
  via?: string | null;
  /** リンクカードを取りに行かない（☗ 将棋の終局投稿: 本文のリンクは B-guru 自身の盤・棋譜）。 */
  noPreview?: boolean;
}

/**
 * 投稿本文から最初の URL を取り出す。
 *
 * ⚠️ バックフィルスクリプト（scripts/backfill-url-preview.mjs）も同じ規則を
 * 使う必要がある。以前は向こうにコピーがあり、正規表現が食い違って
 * 「括弧付きリンクを取りこぼす」バグになった。**この関数が正本**。
 * スクリプトは .mjs なので直接 import できないが、規則を変えるときは
 * 必ず両方を揃えること（末尾の `)` を除外するのが要点）。
 */
export function firstUrl(text: string): string | null {
  const m = text.match(/https?:\/\/[^\s)"'<>]+/);
  return m ? m[0] : null;
}

/** Create a post + its images (transaction), fetching URL preview. */
export async function createPost(input: NewPostInput): Promise<FeedPost> {
  // NOTE: URL preview is fetched NON-blocking after the commit (see below) so we
  // never hold the POST handler on an external OG fetch (which could take up to
  // ~8s). The response returns immediately; the preview card fills in via an SSE
  // "update" event and the next feed refresh.
  const rawUrl = input.noPreview ? null : firstUrl(input.text) || null;

  const client = await pool.connect();
  let postId: number = 0;
  let createdAt: string = "";
  let images: string[] = [];
  let pollOut: PostPoll | null = null;
  try {
    await client.query("BEGIN");
    const ins = await client.query(
      `INSERT INTO posts (author_email, author_name, text, url_preview, parent_id, is_whisper, source_drinews_comment_id, video_url, audio_url, via)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id, created_at`,
      [input.authorEmail, input.authorName, input.text, null, input.parentId ?? null, !!input.isWhisper, input.sourceDrinewsCommentId ?? null, input.videoUrl ?? null, input.audioUrl ?? null, input.via ?? null]
    );
    postId = ins.rows[0].id;
    createdAt = ins.rows[0].created_at;

    // Mirror: a REAL timeline reply to the Beagle feed post (drinews_article_id
    // set) that did NOT come from a drinews comment → add an equivalent comment
    // to the drinews article so both sides stay in sync. source_* is set on the
    // resulting drinews comment so it is never mirrored back (no loop).
    if (!input.sourceDrinewsCommentId && input.parentId != null) {
      const parent = await client.query(
        `SELECT drinews_article_id FROM posts WHERE id = $1`,
        [input.parentId]
      );
      if (parent.rows.length > 0 && parent.rows[0].drinews_article_id != null) {
        const artId = parent.rows[0].drinews_article_id;
        await client.query(
          `INSERT INTO drinews_comments (article_id, author_email, author_name, comment, source_post_id)
           VALUES ($1, $2, $3, $4, $5)`,
          [artId, input.authorEmail, input.authorName, input.text, postId]
        );
      }
    }

    images = input.images ?? [];
    for (let i = 0; i < images.length; i++) {
      await client.query(
        `INSERT INTO post_images (post_id, url, sort_order) VALUES ($1, $2, $3)`,
        [postId, images[i], i]
      );
    }

    // アンケート（投票）: ルート投稿のみ。同一トランザクションで poll+選択肢を INSERT。
    if (!input.parentId && input.poll) {
      const endsAt = endsAtOf(createdAt, input.poll.durationHours);
      await client.query(
        `INSERT INTO post_polls (post_id, question, ends_at) VALUES ($1, $2, $3)`,
        [postId, input.poll.question, endsAt]
      );
      const optIds: number[] = [];
      for (let i = 0; i < input.poll.options.length; i++) {
        const r = await client.query(
          `INSERT INTO post_poll_options (post_id, label, sort_order) VALUES ($1, $2, $3) RETURNING id`,
          [postId, input.poll.options[i], i]
        );
        optIds.push(r.rows[0].id);
      }
      pollOut = buildPostPoll({
        question: input.poll.question,
        endsAt,
        options: input.poll.options.map((label, i) => ({ id: optIds[i], label, votes: 0 })),
        myVote: null,
        isAuthor: true,
        createdAt,
      });
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }

  // Non-blocking URL preview: fill in the preview AFTER the commit so the POST
  // response is never held up by an external fetch. When it resolves we persist
  // it and broadcast an SSE "update" so every connected client (including the
  // author, on their next refresh) picks up the link card.
  if (rawUrl) {
    const pid = postId;
    const author = input.authorEmail;
    fetchUrlPreview(rawUrl)
      .then(async (pv) => {
        await pool.query(`UPDATE posts SET url_preview = $1 WHERE id = $2`, [JSON.stringify(pv), pid]);
        try {
          // authorId (opaque), never the email: this event is broadcast to
          // every connected SSE client.
          emitLive({ type: "post", postId: pid, action: "update", authorId: await ensureUserId(author), urlPreview: pv });
        } catch {
          /* ignore */
        }
      })
      .catch((e) => console.error("preview update error:", (e as any)?.message));
  }

  const isoCreated = new Date(createdAt).toISOString();
  return {
    id: postId,
    // The caller IS the author (this function just created the post), so the
    // viewer-is-author flag is known without a round trip.
    authorId: await ensureUserId(input.authorEmail),
    isAuthor: true,
    authorName: input.authorName,
    authorAvatar: gravatarUrl(input.authorEmail),
    parentId: input.parentId ?? null,
    replyCount: 0,
    text: input.text,
    images,
    videoUrl: input.videoUrl ?? null,
    audioUrl: input.audioUrl ?? null,
    urlPreview: null, // link preview arrives via the async update above
    likeCount: 0,
    likedByMe: false,
    favoriteByMe: false, // the caller just authored this post — self-favorite not applicable
    bookmarkedByMe: false, // a freshly created post is not bookmarked yet
    createdAt: isoCreated,
    lastActivityAt: isoCreated, // New post has no replies yet → activity = creation time
    pinnedAt: null,
    replies: [],
    poll: pollOut,
    club: null, // 自動分類は publish 直後の fire-and-forget で後追い付与
    clubManual: false,
    // 保存した via をそのまま返す（以前は抜けていて、POST /api/agent/posts の返事が via: null だった）。
    via: input.via ?? null,
  };
}

/** Shared SELECT fragment and row→FeedPost mapper used by listPosts / getPostThread. */
export const POST_SELECT = `
  SELECT p.id, p.author_email,
    -- Public author id: the opaque users.user_id, resolved from the author's
    -- email. LEFT JOIN (not INNER) so a post whose author has no users row yet
    -- still appears — author_id then falls back to '' and the UI shows the
    -- name/initial avatar instead of a broken profile link.
    --
    -- MAX() is a no-op here (users.email is UNIQUE, so at most one row joins)
    -- and exists only to satisfy the GROUP BY p.id below without widening it to
    -- every users column. A bare u.user_id is rejected by Postgres:
    -- "column u.user_id must appear in the GROUP BY clause".
    COALESCE(MAX(u.user_id), '') AS author_id,
    -- Viewer-is-author, computed HERE (server-side) so the client never needs
    -- the author's email to decide whether to show edit/pin/delete controls.
    (p.author_email = $1) AS is_author,
    CASE
      WHEN COALESCE((SELECT up.display_name FROM user_profiles up WHERE up.email = p.author_email), p.author_name) LIKE '%@%'
      THEN split_part(COALESCE((SELECT up.display_name FROM user_profiles up WHERE up.email = p.author_email), p.author_name), '@', 1)
      ELSE COALESCE((SELECT up.display_name FROM user_profiles up WHERE up.email = p.author_email), p.author_name)
    END AS author_name,
    p.parent_id, p.text,
    -- ドリ日記の告知（ビーグルの投稿）のカードには、記事の扉画像を付ける。投稿に写しを持たず読むときに
    -- 記事を見るので、過去の号にも、公開後に差し替えた画像にも効く。扉画像の無い号と、公開を取り消した号（下書きの画像を見せない）はカードだけ。
    CASE WHEN p.drinews_article_id IS NOT NULL AND jsonb_typeof(p.url_preview) = 'object'
      THEN p.url_preview || COALESCE((
        SELECT jsonb_build_object('image', da.header_image) FROM drinews_articles da
        WHERE da.id = p.drinews_article_id AND da.status = 'published' AND da.header_image <> ''
      ), '{}'::jsonb)
      ELSE p.url_preview END AS url_preview,
    p.created_at, p.via,
    GREATEST(p.created_at,
      COALESCE((SELECT MAX(r.created_at) FROM posts r WHERE r.parent_id = p.id AND r.is_whisper IS NOT TRUE), p.created_at)
    ) AS last_activity,
    CASE WHEN p.pinned_at IS NOT NULL AND p.pinned_at > now() - interval '24 hours'
         THEN p.pinned_at ELSE NULL END AS pinned_at,
    COALESCE((
      SELECT array_agg(pi2.url ORDER BY pi2.sort_order)
      FROM post_images pi2 WHERE pi2.post_id = p.id
    ), '{}') AS images,
    p.video_url AS video_url,
    p.audio_url AS audio_url,
    p.club AS club,
    p.club_manual AS club_manual,
    COUNT(DISTINCT l.user_email) AS like_count,
    BOOL_OR(l.user_email = $1) AS liked_by_me,
    EXISTS (SELECT 1 FROM user_favorite_authors f WHERE f.viewer_email = $1 AND f.author_email = p.author_email) AS favorited_by_me,
    EXISTS (SELECT 1 FROM user_post_bookmarks b WHERE b.viewer_email = $1 AND b.post_id = p.id) AS bookmarked_by_me,
    (SELECT COUNT(*) FROM posts c WHERE c.parent_id = p.id) AS reply_count,
    -- アンケート（投票）。あれば生データを JSON で返し、mapRow が buildPostPoll で
    -- UI 用モデルに組み立てる。GROUP BY p.id を壊さない相関サブクエリ。
    CASE WHEN EXISTS (SELECT 1 FROM post_polls pp WHERE pp.post_id = p.id)
      THEN (
        SELECT json_build_object(
          'question',  po.question,
          'ends_at',   to_char(po.ends_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'created_at', to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'is_author', (p.author_email = $1),
          'my_vote',   (SELECT v.option_id FROM post_poll_votes v WHERE v.post_id = p.id AND v.email = $1),
          'options',   (SELECT COALESCE(json_agg(
                          json_build_object('id', o.id, 'label', o.label, 'votes',
                            (SELECT count(*) FROM post_poll_votes vv WHERE vv.option_id = o.id)
                          ) ORDER BY o.sort_order), '[]'::json)
                        FROM post_poll_options o WHERE o.post_id = p.id)
        ) FROM post_polls po WHERE po.post_id = p.id
      )
      ELSE NULL END AS poll_json
  FROM posts p
  LEFT JOIN post_likes l ON l.post_id = p.id
  LEFT JOIN users u ON u.email = p.author_email
`;

export function mapRow(r: any): FeedPost {
  return {
    id: r.id,
    authorId: r.author_id ?? "",
    isAuthor: !!r.is_author,
    authorName: r.author_name,
    authorAvatar: gravatarUrl(r.author_email),
    parentId: r.parent_id,
    replyCount: Number(r.reply_count) || 0,
    text: r.text,
    images: r.images ?? [],
    videoUrl: r.video_url ?? null,
    audioUrl: r.audio_url ?? null,
    urlPreview: r.url_preview,
    likeCount: Number(r.like_count) || 0,
    likedByMe: !!r.liked_by_me,
    favoriteByMe: !!r.favorited_by_me,
    bookmarkedByMe: !!r.bookmarked_by_me,
    createdAt: new Date(r.created_at).toISOString(),
    via: r.via ?? null,
    lastActivityAt: new Date(r.last_activity).toISOString(),
    pinnedAt: r.pinned_at ? new Date(r.pinned_at).toISOString() : null,
    poll: rebuildPoll(r.poll_json),
    club: r.club ?? null,
    clubManual: !!r.club_manual,
  };
}

/** poll_json（生データ）を UI 用 PostPoll に組み立てる。無ければ null。 */
function rebuildPoll(pj: any): PostPoll | null {
  if (!pj) return null;
  const opts: { id: number; label: string; votes: number }[] = Array.isArray(pj.options)
    ? pj.options.map((o: any) => ({ id: Number(o.id), label: String(o.label), votes: Number(o.votes) || 0 }))
    : [];
  return buildPostPoll({
    question: String(pj.question ?? ""),
    endsAt: pj.ends_at,
    createdAt: pj.created_at,
    isAuthor: !!pj.is_author,
    myVote: pj.my_vote == null ? null : Number(pj.my_vote),
    options: opts,
  });
}

/** ` AND (own OR no NG word)` for a query whose $1 is the viewer and whose $n is the words. */
function viewerMutedSql(words: string[], viewerEmail: string, n: number): string {
  if (words.length === 0) return "";
  return ` AND (${viewerEmail ? "p.author_email = $1 OR " : ""}${noMutedWordSql("p.text", `$${n}`)})`;
}

/** Fetch root posts newest first (optionally filtered), each with its direct
 *  replies embedded (chronological) so the timeline can render them inline
 *  "inserted between the author's cards". */
export async function listPosts(options?: {
  filter?: "images" | "links" | "episodes";
  /** pinnedOnly: return ONLY currently active pins (within 24h), FIFO order
   *  (oldest-pinned first). Used by the right-sidebar pin summary panel. */
  pinnedOnly?: boolean;
  limit?: number;
  viewerEmail?: string;
  /** Cursor: return only posts whose latest activity is OLDER than this ISO
   *  timestamp (for infinite-scroll pagination back in time). */
  before?: string;
  /** Search keyword: ILIKE partial match on root post text, author name, or
   *  any reply text (matching replies pull in their parent root post). */
  search?: string;
  /** Restrict to a single author's root posts (profile timeline). Combined
   *  with cursor pagination via `before`. */
  author?: string;
  /** Restrict to root posts carrying this 部活動 key (club timeline). */
  club?: string;
  /** Hide root posts whose club is in this set (per-user club visibility,
   *  drikin 2026-10-02). Empty/absent = show everything. */
  excludeClubs?: string[];
  /** The viewer's NG words (lib/muted-words.ts, normalized): other people's root posts and
   *  replies containing one are left out. Empty/absent = no filter. */
  mutedWords?: string[];
  /** Restrict root posts to authors in this set (お気に入り timeline).
   *  Empty/absent = no restriction. Combined with club/search/cursor. */
  favoriteAuthors?: string[];
  /** Restrict root posts to these post ids (ブックマーク timeline).
   *  Empty/absent = no restriction; explicit empty array = force zero rows. */
  bookmarkedIds?: number[];
}): Promise<FeedPost[]> {
  const limit = options?.limit ?? 100;
  const viewerEmail = options?.viewerEmail ?? "";
  const before = options?.before;
  const search = options?.search?.trim();

  let where = "p.parent_id IS NULL";
  if (options?.pinnedOnly) {
    // Active pins only (FIFO). No filter/date overrides apply.
    where += ` AND p.pinned_at IS NOT NULL AND p.pinned_at > now() - interval '24 hours'`;
  } else if (options?.filter === "images") {
    where += " AND EXISTS (SELECT 1 FROM post_images pi WHERE pi.post_id = p.id)";
  } else if (options?.filter === "links") {
    // "ニュース" = user/shared posts containing a URL, EXCLUDING auto-posted episodes
    where += ` AND p.text ~* 'https?://[^\\s]+' AND p.source_ghost_id IS NULL AND p.drinews_article_id IS NULL`;
  } else if (options?.filter === "episodes") {
    where += " AND p.source_ghost_id IS NOT NULL";
  }

  // Search: ILIKE partial match on root post text, author name, or any reply
  // text. Matching replies pull in their parent root post so the whole thread
  // is visible in results.
  const searchParams: unknown[] = [viewerEmail, limit];
  // Author filter (profile timeline): restrict to one author's root posts.
  // Param is appended after [viewerEmail, limit] so it lands at $3.
  let authorSql = "";
  const author = options?.author?.trim();
  if (author && author.length > 0) {
    searchParams.push(author);
    const pat = `$${searchParams.length}`;
    authorSql = ` AND p.author_email = ${pat}`;
  }
  let searchSql = "";
  let favSql = "";
  if (search && search.length > 0) {
    searchParams.push(`%${search}%`);
    const pat = `$${searchParams.length}`;
    searchSql = ` AND (p.text ILIKE ${pat} OR p.author_name ILIKE ${pat} OR EXISTS (SELECT 1 FROM posts r WHERE r.parent_id = p.id AND r.text ILIKE ${pat}))`;
  }
  let clubSql = "";
  const club = options?.club?.trim();
  if (club && club.length > 0) {
    searchParams.push(club);
    const pat = `$${searchParams.length}`;
    clubSql = ` AND p.club = ${pat}`;
  }
  // お気に入り (favoriteAuthors): author_email IN (viewer's favorite set).
  //   Empty array (fav=1 but no favorites) must yield ZERO rows, not "no filter".
  const favAuthors = (options?.favoriteAuthors ?? []).filter((e) => e && e.length > 0);
  if (favAuthors.length > 0) {
    searchParams.push(favAuthors);
    favSql = ` AND p.author_email = ANY($${searchParams.length}::text[])`;
  } else if (options?.favoriteAuthors) {
    // Explicit favorites-only request with an empty set → force empty result.
    favSql = ` AND FALSE`;
  }
  // ブックマーク (bookmarkedIds): p.id IN (viewer's bookmarked set).
  //   fav と同じ規約: 空配列の明示要求は AND FALSE（「フィルタなし」にしない）。
  let bmSql = "";
  const bmIds = (options?.bookmarkedIds ?? []).filter((n) => Number.isInteger(n));
  if (bmIds.length > 0) {
    searchParams.push(bmIds);
    bmSql = ` AND p.id = ANY($${searchParams.length}::int[])`;
  } else if (options?.bookmarkedIds) {
    bmSql = ` AND FALSE`;
  }
  // Per-user hidden clubs (drikin 2026-10-02). "未設定" (__unset__) is the
  // pseudo-label for posts with club IS NOT NULL but a key absent from the
  // clubs table — matched by key existence only, so inactive (deleted) clubs
  // keep their label and are hidden under their own key, not as 未設定
  // (clubLabel resolves labels for all clubs incl. inactive ones; the UI
  // label and the hide target must agree).
  // ⚠️ NULL-protection is REQUIRED: `NOT (NULL = ANY(...))` evaluates to NULL
  // → the row is filtered out, which would hide every club=NULL post the
  // moment any real club is hidden (review critical #2). Guard with
  // `p.club IS NULL OR` so unclassified posts are never affected.
  const excluded = (options?.excludeClubs ?? []).filter((k) => k && k.length > 0);
  if (excluded.length > 0) {
    const keys = excluded.filter((k) => k !== "__unset__");
    let hideSql = "";
    if (keys.length > 0) {
      searchParams.push(keys);
      hideSql = `p.club = ANY($${searchParams.length}::text[])`;
    }
    if (excluded.includes("__unset__")) {
      hideSql = hideSql
        ? `(${hideSql} OR (p.club IS NOT NULL AND NOT EXISTS (SELECT 1 FROM clubs c WHERE c.key = p.club)))`
        : `(p.club IS NOT NULL AND NOT EXISTS (SELECT 1 FROM clubs c WHERE c.key = p.club))`;
    }
    // The viewer's own posts always show (drikin 2026-10-28: an own post auto-filed into a hidden
    // club vanished from the poster's timeline).
    const ownSql = viewerEmail ? ` OR p.author_email = $1` : "";
    if (hideSql) clubSql += ` AND (p.club IS NULL${ownSql} OR NOT (${hideSql}))`;
  }
  // NG ワード (drikin 2026-10-29): applies everywhere (club taps, profiles, search, bookmarks too);
  // the viewer's own posts always show.
  // 人のミュート (2026-11-25): that member's own profile still shows their posts.
  const authorToken = author ? mutedUserToken(author) : "";
  const muted = (options?.mutedWords ?? []).filter((w) => w !== authorToken);
  let mutedParam = "";
  if (muted.length > 0) {
    searchParams.push(muted);
    mutedParam = `$${searchParams.length}`;
    clubSql += ` AND (${viewerEmail ? "p.author_email = $1 OR " : ""}${noMutedWordSql("p.text", mutedParam)})`;
  }

  // last_activity = max(post.created_at, newest reply.created_at). Repeated from
  // POST_SELECT so we can filter (cursor) and sort by it.
  const lastActExpr = `GREATEST(p.created_at, COALESCE((SELECT MAX(r.created_at) FROM posts r WHERE r.parent_id = p.id AND r.is_whisper IS NOT TRUE), p.created_at))`;

  const params: unknown[] = [viewerEmail, limit];
  let cursorSql = "";
  if (before && before.length > 0 && !options?.pinnedOnly) {
    params.push(before);
    cursorSql = ` AND ${lastActExpr} < $${params.length}`;
  }

  // Merge search params (already has viewerEmail + limit at positions 1,2).
  // Rebuild param list: search params are [viewerEmail, limit, searchPattern]
  // and cursor param needs to be appended after.
  const finalParams = [...searchParams];
  if (before && before.length > 0 && !options?.pinnedOnly) {
    finalParams.push(before);
    cursorSql = ` AND ${lastActExpr} < $${finalParams.length}`;
  }

  // Timeline (non-pinnedOnly): pure latest-activity order — NO pin special-casing
  // (pins moved to the right sidebar). pinnedOnly: FIFO (oldest pin first).
  const orderBy = options?.pinnedOnly
    ? "p.pinned_at ASC NULLS LAST"
    : "last_activity DESC";

  const res = await pool.query(
    `${POST_SELECT}
     WHERE ${where}${authorSql}${searchSql}${favSql}${bmSql}${clubSql}${cursorSql}
     GROUP BY p.id
     ORDER BY ${orderBy}
     LIMIT $2`,
    finalParams
  );

  const posts = res.rows.map(mapRow);
  if (posts.length === 0) return posts;

  // Embed direct replies per root post (chronological). Batch-fetch replies for
  // all visible root post ids in one query, then attach keyed by parent_id.
  const ids = posts.map((p) => p.id);
  const replyRes = await pool.query(
    `${POST_SELECT}
     WHERE p.parent_id = ANY($2::int[])${viewerMutedSql(muted, viewerEmail, 3)}
     GROUP BY p.id
     ORDER BY p.created_at ASC`,
    muted.length > 0 ? [viewerEmail, ids, muted] : [viewerEmail, ids]
  );
  const repliesByParent = new Map<number, FeedPost[]>();
  for (const r of replyRes.rows) {
    const reply = mapRow(r);
    const parentId = r.parent_id as number;
    const arr = repliesByParent.get(parentId) ?? [];
    arr.push(reply);
    repliesByParent.set(parentId, arr);
  }
  for (const p of posts) {
    const rs = repliesByParent.get(p.id);
    if (rs?.length) p.replies = rs;
  }

  return posts;
}

/**
 * Fetch a post and its replies (chronological), for the individual thread view.
 * Calls data-format helpers shared with listPosts.
 */
export async function getPostThread(
  id: number,
  viewerEmail: string,
  /** The viewer's NG words: other people's replies containing one are left out. The opened post
   *  itself is returned (it was asked for by id). */
  mutedWords: string[] = []
): Promise<{ post: FeedPost | null; replies: FeedPost[] }> {
  const [postRes, replyRes] = await Promise.all([
    // ⃠ ブロックした人の投稿は、番号で開いても出さない（ミュートは出す）。
    pool.query(`${POST_SELECT} WHERE p.id = $2 AND ${notBlockedSql("$1", "p.author_email")} GROUP BY p.id LIMIT 1`, [viewerEmail, id]),
    pool.query(
      `${POST_SELECT} WHERE p.parent_id = $2${viewerMutedSql(mutedWords, viewerEmail, 3)} GROUP BY p.id ORDER BY p.created_at ASC`,
      mutedWords.length > 0 ? [viewerEmail, id, mutedWords] : [viewerEmail, id]
    ),
  ]);

  return {
    post: postRes.rows.length ? mapRow(postRes.rows[0]) : null,
    replies: replyRes.rows.map(mapRow),
  };
}

/** 投稿1件のアンケート（投票）を、閲覧者(投票者)視点の UI モデルで返す。無ければ null。 */
export async function getPostPoll(
  postId: number,
  viewerEmail: string
): Promise<PostPoll | null> {
  const res = await pool.query(`${POST_SELECT} WHERE p.id = $2 GROUP BY p.id LIMIT 1`, [
    viewerEmail,
    postId,
  ]);
  if (res.rows.length === 0 || !res.rows[0].poll_json) return null;
  return rebuildPoll(res.rows[0].poll_json);
}

/** ホットトピック: 直近7日間で最もコメント（ささやき含む）が付いたルート投稿の上位 limit 件。
 *  盛り上がり度 = 7日間のコメント数（いいねは集計対象外 — 無効のため）。スコア降順 → 最終アクティビティ順。 */
/** 盛り上がり（hot）の順位は閲覧者によらず同じなので、id と 7 日のコメント数だけを
 *  全員で HOT_TTL_MS 共有する（lib/shared-cache.ts。投稿・削除で作り直し）。
 *  閲覧者ごとの項目（自分の投稿か・いいね済みか等）は毎回、その数件だけを主キーで引く。 */
export const HOT_TTL_MS = 45_000;
const HOT_RANK_LIMIT = 5;

async function computeHotRanking(): Promise<{ id: number; n: number }[]> {
  // Same order as before: 7-day comment count (incl. whispers), then last activity
  // (newest non-whisper reply, or the post itself) — see POST_SELECT.last_activity.
  const res = await pool.query(
    `SELECT p.id,
            (SELECT COUNT(*) FROM posts r
              WHERE r.parent_id = p.id AND r.created_at > now() - interval '7 days')::int AS n
       FROM posts p
      WHERE p.parent_id IS NULL
        AND EXISTS (
          SELECT 1 FROM posts r
          WHERE r.parent_id = p.id AND r.created_at > now() - interval '7 days'
        )
      ORDER BY 2 DESC,
        GREATEST(p.created_at,
          COALESCE((SELECT MAX(r.created_at) FROM posts r WHERE r.parent_id = p.id AND r.is_whisper IS NOT TRUE), p.created_at)
        ) DESC
      LIMIT $1`,
    [HOT_RANK_LIMIT]
  );
  return res.rows.map((r: { id: number; n: number }) => ({ id: r.id, n: r.n }));
}

const hotRanking = invalidateOnPostChange(sharedCache(HOT_TTL_MS, computeHotRanking));

export async function listHotTopics(
  viewerEmail: string,
  limit = 5,
  mutedWords: string[] = []
): Promise<FeedPost[]> {
  const ranked = (await hotRanking.get()).slice(0, Math.max(0, Math.min(limit, HOT_RANK_LIMIT)));
  if (ranked.length === 0) return [];
  const ids = ranked.map((r) => r.id);
  const res = await pool.query(
    `${POST_SELECT}
     WHERE p.id = ANY($2::int[]) AND p.parent_id IS NULL${viewerMutedSql(mutedWords, viewerEmail, 3)}
     GROUP BY p.id`,
    mutedWords.length > 0 ? [viewerEmail, ids, mutedWords] : [viewerEmail, ids]
  );
  const byId = new Map<number, FeedPost>(res.rows.map((r: { id: number }) => [r.id, mapRow(r)]));
  const posts: FeedPost[] = [];
  for (const r of ranked) {
    const p = byId.get(r.id);
    if (!p) continue; // deleted since the ranking was cached
    p.recentComments = r.n;
    posts.push(p);
  }
  return posts;
}

/** System-poster email for auto-posted episodes (BSM podcast). */
export const SYSTEM_EMAIL = "system@backspace.fm";

/** Resolve an avatar URL from an email (matches Ghost's avatar_image).
 *
 * Returns a SAME-ORIGIN proxy path (/api/avatar/<md5>), not a gravatar.com URL.
 * The timeline renders 30+ avatars per page; pointing each one at
 * www.gravatar.com meant 30+ cross-origin DNS + TLS handshakes to a third party
 * (measured 900-2,500ms each) and leaked every member's email hash to
 * Automattic on every page view. The proxy reuses our existing connection and
 * caches on disk. `d=404` upstream means "no avatar" is a 404, so the UI can
 * fall back to its initial-letter avatar instead of a blank image.
 * System posts (auto-posted episodes) use the B-guru icon instead. */
export function gravatarUrl(email: string): string {
  if ((email || "").trim().toLowerCase() === SYSTEM_EMAIL) {
    return "/icon-192.png";
  }
  const md5 = crypto
    .createHash("md5")
    .update((email || "").trim().toLowerCase())
    .digest("hex");
  // 自分で上げたアイコンがあれば ?v=版 が付く（lib/custom-avatar.ts）。
  return avatarPathForMd5(md5);
}

/* 「いいね」（POST /api/posts/[id]/like・toggleLike）は廃止（2026-10-22 オーナー決定）。
 * post_likes 表と既存の行は残す（like_count はアプリ用 API の既存項目なので返し続ける）。 */

/** Get a single post's author email. Returns null if not found. */
async function getPostAuthor(postId: number): Promise<string | null> {
  const res = await pool.query(`SELECT author_email FROM posts WHERE id = $1`, [postId]);
  return res.rows.length ? res.rows[0].author_email : null;
}

/**
 * Toggle pin for a user's OWN post. Only the author can pin. Rules:
 *  - Pin sets pinned_at = now() (active for 24h; expired pins are ignored in the list).
 *  - "Last one wins": pinning a post clears any other pinned post by the SAME author
 *    (so each member holds at most one active pin).
 * Returns the new pinned state (true if now pinned, false if unpinned).
 */
export async function togglePin(
  postId: number,
  userEmail: string
): Promise<{ ok: boolean; pinned: boolean; error?: string }> {
  const authorEmail = await getPostAuthor(postId);
  if (authorEmail === null) return { ok: false, pinned: false, error: "not_found" };
  if (authorEmail !== userEmail) {
    return { ok: false, pinned: false, error: "自分の投稿だけピンできます" };
  }

  const isEp = await pool.query(
    `SELECT 1 FROM posts WHERE id = $1 AND source_ghost_id IS NOT NULL`,
    [postId]
  );
  if (isEp.rows.length > 0) {
    return { ok: false, pinned: false, error: "エピソード投稿はピンできません" };
  }

  const cur = await pool.query(
    `SELECT pinned_at FROM posts WHERE id = $1 AND pinned_at IS NOT NULL AND pinned_at > now() - interval '24 hours'`,
    [postId]
  );
  const alreadyPinned = cur.rows.length > 0;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (alreadyPinned) {
      // Unpin this post.
      await client.query(`UPDATE posts SET pinned_at = NULL WHERE id = $1`, [postId]);
    } else {
      // Last-one-wins: clear any other active pin by this author, then pin this.
      await client.query(
        `UPDATE posts SET pinned_at = NULL WHERE author_email = $1 AND id <> $2`,
        [userEmail, postId]
      );
      await client.query(`UPDATE posts SET pinned_at = now() WHERE id = $1`, [postId]);
    }
    await client.query("COMMIT");
    return { ok: true, pinned: alreadyPinned ? false : true };
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Update the text (and optionally images) of a user's own post.
 * Episode auto-posts (source_ghost_id) are not editable by anyone.
 */
export async function updatePost(
  postId: number,
  userEmail: string,
  input: {
    text?: string;
    images?: string[];
    videoUrl?: string | null;
    audioUrl?: string | null;
  }
): Promise<{ ok: boolean; error?: string }> {
  const authorEmail = await getPostAuthor(postId);
  if (authorEmail === null) return { ok: false, error: "not_found" };

  const src = await pool.query(`SELECT source_ghost_id FROM posts WHERE id = $1`, [postId]);
  if (src.rows[0]?.source_ghost_id) {
    return { ok: false, error: "エピソード投稿は編集できません" };
  }
  if (authorEmail !== userEmail) {
    return { ok: false, error: "自分の投稿のみ編集できます" };
  }

  // Fetch URL preview for the updated text (same as createPost)
  let urlPreview: UrlPreview | null = null;
  const rawUrl = firstUrl(input.text ?? "");
  if (rawUrl) {
    urlPreview = await fetchUrlPreview(rawUrl);
  }

  const changesFiles = input.images !== undefined || input.videoUrl !== undefined || input.audioUrl !== undefined;
  const before = changesFiles ? await postFileUrls(postId) : [];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`UPDATE posts SET text = $1, url_preview = $2 WHERE id = $3`, [
      input.text ?? "",
      JSON.stringify(urlPreview),
      postId,
    ]);
    // Replace images if provided
    if (input.images) {
      await client.query(`DELETE FROM post_images WHERE post_id = $1`, [postId]);
      const q = `INSERT INTO post_images (post_id, url, sort_order) VALUES ($1, $2, $3)`;
      for (let i = 0; i < input.images.length; i++) {
        await client.query(q, [postId, input.images[i], i]);
      }
    }
    // Update the video attachment if explicitly provided (undefined = leave as-is)
    if (input.videoUrl !== undefined) {
      await client.query(`UPDATE posts SET video_url = $1 WHERE id = $2`, [
        input.videoUrl || null,
        postId,
      ]);
    }
    // Update the audio attachment if explicitly provided (undefined = leave as-is)
    if (input.audioUrl !== undefined) {
      await client.query(`UPDATE posts SET audio_url = $1 WHERE id = $2`, [
        input.audioUrl || null,
        postId,
      ]);
    }
    await client.query("COMMIT");
    void removeUnusedFiles(before); // 外した写真など。残した分は「まだ使っている」ので消えない
    return { ok: true };
  } catch (e: any) {
    await client.query("ROLLBACK");
    return { ok: false, error: e.message };
  } finally {
    client.release();
  }
}

/** 投稿の部活動ラベルを手動で付け替える（会員なら誰でも。2026-11-08 オーナー「誰でも切り替えられるように意図的に作っている」）。
 *  club は active な部活キー or null（ラベル外し）。付替時 club_manual=TRUE にし、
 *  自動分類が後から上書きしないようにする。SSE で club イベントを配信。 */
export async function setPostClub(
  postId: number,
  userEmail: string,
  club: string | null
): Promise<{ ok: boolean; error?: string }> {
  if (club !== null && !(await isActiveClubKey(club))) {
    return { ok: false, error: "不正な部活動です" };
  }
  const authorEmail = await getPostAuthor(postId);
  if (authorEmail === null) return { ok: false, error: "not_found" };
  void userEmail; // 誰が付け替えても同じ（呼び出し側でログイン済みを確かめている）
  await pool.query(
    `UPDATE posts SET club = $1, club_manual = TRUE, classified_at = now() WHERE id = $2`,
    [club, postId]
  );
  emitLive({ type: "club", postId, club });
  return { ok: true };
}

/** Delete a user's own post. Episode auto-posts are not deletable by anyone. */
export async function deletePost(
  postId: number,
  userEmail: string,
  opts: { asAdmin?: boolean } = {}
): Promise<{ ok: boolean; error?: string }> {
  const authorEmail = await getPostAuthor(postId);
  if (authorEmail === null) return { ok: false, error: "not_found" };

  const src = await pool.query(`SELECT source_ghost_id FROM posts WHERE id = $1`, [postId]);
  if (src.rows[0]?.source_ghost_id) {
    return { ok: false, error: "エピソード投稿は削除できません" };
  }
  // asAdmin: 通報を見た管理者が消すとき（lib/reports.ts だけが使う）。
  if (!opts.asAdmin && authorEmail !== userEmail) {
    return { ok: false, error: "自分の投稿のみ削除できます" };
  }

  const files = await postFileUrls(postId);
  // post_images / post_likes are ON DELETE CASCADE
  await pool.query(`DELETE FROM posts WHERE id = $1`, [postId]);
  void removeUnusedFiles(files); // 上げた写真・動画・音声も（返信の分も）。答えは待たせない
  // notifications has no FK: drop the ones pointing at this post (also the ones about its replies:
  // since 2026-12-28 everyone who replied has them) so clicking them can't chase a deleted id.
  await pool.query(
    `DELETE FROM notifications WHERE reply_id = $1 OR post_id = $1`,
    [postId]
  );
  return { ok: true };
}
