/**
 * User profile timeline support.
 *
 * Profile info is stored in `user_profiles` (keyed by posts.author_email).
 * display_name / bio / header_image / links are optional — everything falls
 * back gracefully: name → latest posts.author_name → email local part,
 * avatar → Gravatar (no custom avatar field), header/bio/links → hidden.
 *
 * Pure validation logic (validateLinks / validateHeaderImage) lives here so it
 * can be unit-tested without a DB, following the feed.ts pattern.
 */
import { isAdmin } from "./admin";
import { pool } from "./db";
import { cleanDisplayName } from "./display-name";
import { gravatarUrl } from "./posts";
import { isReservedMemberName, RESERVED_NAME_ERROR } from "./reserved-names";
import { ensureUserId } from "./user";

export interface ProfileLink {
  label: string;
  href: string;
}

export interface Profile {
  /** Opaque public user_id (canonical `#/user/<userId>` URL segment). */
  userId?: string;
  /** Internal email. Only returned by the API for the profile's own viewer
   *  (isSelf) — stripping it for other viewers is how we stop exposing emails. */
  email?: string;
  /** True when the viewer is this profile's owner (computed server-side). */
  isSelf?: boolean;
  /** True when display_name was explicitly set (vs the author_name/email
   *  fallback) — used by the editor to decide whether to prefill the field. */
  displayNameSet?: boolean;
  name: string;
  avatar: string;
  bio: string;
  headerImage: string | null;
  links: ProfileLink[];
  postCount: number;
  firstPostAt: string | null;
  /** Other viewers only: the viewer has muted this member (人のミュート, 2026-11-25). */
  muted?: boolean;
  /** Other viewers only: the viewer has blocked this member (⃠ ブロック, 2026-12-28). */
  blocked?: boolean;
}

export const MAX_BIO = 2000;
export const MAX_LINKS = 5;
export const MAX_LINK_LABEL = 40;
export const HEADER_IMAGE_RE = /^\/api\/media\/[^/]+$/;

/** Validate the profile links array. Pure — safe to unit test. */
export function validateLinks(
  links: unknown
): { ok: true; links: ProfileLink[] } | { ok: false; error: string } {
  if (!Array.isArray(links)) return { ok: false, error: "リンクは配列で指定してください" };
  if (links.length > MAX_LINKS) return { ok: false, error: `リンクは最大${MAX_LINKS}件までです` };
  const out: ProfileLink[] = [];
  for (let i = 0; i < links.length; i++) {
    const l = links[i] as Record<string, unknown> | null;
    const label = typeof l?.label === "string" ? l.label.trim() : "";
    const href = typeof l?.href === "string" ? l.href.trim() : "";
    if (!href) continue;
    if (label.length > MAX_LINK_LABEL) {
      return { ok: false, error: "リンク名は40文字以内で指定してください" };
    }
    if (!/^https?:\/\//.test(href) && !HEADER_IMAGE_RE.test(href)) {
      return { ok: false, error: "リンクURLは http(s) または /api/media/ で始めてください" };
    }
    out.push({ label: label || href, href });
  }
  return { ok: true, links: out };
}

/** Validate a header image value. Empty/null is fine (no banner). Pure. */
export function validateHeaderImage(
  headerImage: unknown
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (headerImage == null || headerImage === "") return { ok: true, value: null };
  if (typeof headerImage !== "string") return { ok: false, error: "ヘッダー画像の形式が不正です" };
  const v = headerImage.trim();
  if (!HEADER_IMAGE_RE.test(v) && !/^https:\/\//.test(v)) {
    return { ok: false, error: "ヘッダー画像はアップロードされた画像を指定してください" };
  }
  return { ok: true, value: v };
}

interface ProfileRow {
  display_name: string | null;
  bio: string | null;
  header_image: string | null;
  links: unknown;
}

/** Load a user profile with all fallbacks applied. Returns null only when the
 *  email has neither a profile row nor any root posts. */
export async function getProfile(email: string): Promise<Profile | null> {
  const [rowRes, aggRes] = await Promise.all([
    pool.query(`SELECT display_name, bio, header_image, links FROM user_profiles WHERE email = $1`, [email]),
    pool.query(
      `SELECT author_name AS name,
              COUNT(*)::int AS post_count,
              MIN(created_at) AS first_post_at
       FROM posts
       WHERE author_email = $1 AND parent_id IS NULL
       GROUP BY author_email, author_name`,
      [email]
    ),
  ]);
  const r: ProfileRow | null = rowRes.rows[0] ?? null;
  const a = aggRes.rows[0] ?? null;
  // ★ 投稿が一度も無い会員でもプロフィールを返す（投稿なし会員が自分の
  //   プロフィールを開いても 404 になり編集できない問題・2026-10-08 フィード
  //   バック）。呼び出し時点で users テーブルに存在する email（resolveEmail
  //   Segment が解決済み）なので「ユーザーが存在しない」ではなく「何も
  //   書いていない」であり、空プロフィールを合成するのが正しい。
  //   ensureUserId は idempotent なのでここで呼んでも user_id は安定。
  if (!r && !a) {
    return {
      userId: await ensureUserId(email),
      email,
      displayNameSet: false,
      name: email.split("@")[0],
      avatar: gravatarUrl(email),
      bio: "",
      headerImage: null,
      links: [],
      postCount: 0,
      firstPostAt: null,
    };
  }

  const rawLinks: ProfileLink[] = r ? (validateLinks(r.links).ok ? (r.links as ProfileLink[]) : []) : [];
  const safeLinks: ProfileLink[] = rawLinks
    .filter((l) => l && typeof l.href === "string")
    .map((l) => ({ label: l.label || l.href, href: l.href }));

  return {
    userId: await ensureUserId(email),
    email,
    displayNameSet: !!r?.display_name?.trim(),
    name:
      cleanDisplayName(r?.display_name?.trim() || a?.name || email) ??
      email.split("@")[0],
    avatar: gravatarUrl(email),
    bio: r?.bio?.trim() ?? "",
    headerImage: r?.header_image || null,
    links: safeLinks,
    postCount: a?.post_count ?? 0,
    firstPostAt: a?.first_post_at?.toISOString ? a.first_post_at.toISOString() : a?.first_post_at ?? null,
  };
}

export interface ProfilePatch {
  displayName?: string;
  bio?: string;
  headerImage?: unknown;
  links?: unknown;
}

/** B-guru's own names: a member called 「ビーグル…」 could pass for the bot (and for the on-device
 *  Beagle's 「ビーグル（〇〇さんの端末）」), 「B-guru」 for the site's notices. */
export function isReservedDisplayName(name: string): boolean {
  const n = name.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  return n.startsWith("ビーグル") || n.startsWith("beagle") || n === "b-guru" || n === "bguru";
}

/** Upsert a user's profile. The client sends the FULL desired profile state
 *  (empty fields = cleared). Throws with a human-readable message on invalid
 *  input. Returns the freshly resolved profile. */
export async function updateProfile(email: string, patch: ProfilePatch): Promise<Profile> {
  const displayName = (patch.displayName ?? "").toString().trim();
  if (isReservedDisplayName(displayName)) throw new Error("その名前は使えません（ビーグル・B-guru は B-guru の名前です）");
  // なりすましよけ（オーナー 2026-12-25、ネタ帳と同じ決まり）。出演者本人（管理者）は使える。
  // 前からその名前の会員が自己紹介だけ直すときは断らない（画面は毎回、名前も一緒に送る）。
  if (isReservedMemberName(displayName) && !isAdmin(email)) {
    const cur = await pool.query(`SELECT display_name FROM user_profiles WHERE email = $1`, [email]);
    const now: string | undefined = cur.rows[0]?.display_name?.trim();
    // 編集画面は @ から後ろを落とした名前を送ってくるので、それも「変えていない」とする
    if (!now || (displayName !== now && displayName !== cleanDisplayName(now))) throw new Error(RESERVED_NAME_ERROR);
  }
  const bio = (patch.bio ?? "").toString().trim();
  if (bio.length > MAX_BIO) throw new Error(`自己紹介は${MAX_BIO}文字以内で指定してください`);

  const header = validateHeaderImage(patch.headerImage);
  if (!header.ok) throw new Error(header.error);

  const links = validateLinks(patch.links ?? []);
  if (!links.ok) throw new Error(links.error);

  await pool.query(
    `INSERT INTO user_profiles (email, display_name, bio, header_image, links, updated_at)
     VALUES ($1, $2, $3, $4, $5, now())
     ON CONFLICT (email) DO UPDATE SET
       display_name = EXCLUDED.display_name,
       bio = EXCLUDED.bio,
       header_image = EXCLUDED.header_image,
       links = EXCLUDED.links,
       updated_at = now()`,
    [email, displayName || null, bio || null, header.value, JSON.stringify(links.links)]
  );
  return (await getProfile(email))!;
}
