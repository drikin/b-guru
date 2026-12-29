/* ビーグルエージェント: タイムライン観測（空気を読むための信号） */
import { pool } from "../db";
import { SYSTEM_EMAIL } from "./store";
import { cleanDisplayName } from "../display-name";
import { emailToUserIds } from "../user";
import { PROFILE_INTRO_GRACE } from "./types";
import type { BeagleTimelineSignal } from "./types";

/** AI に渡す名前。名前の欄にメールアドレスが入っている人がいても、アドレスのままでは渡さない。 */
function aiName(name: string | null): string {
  return cleanDisplayName(name) ?? "名前なしの会員";
}

/** 賑わい・孤立ポスト・ホットスレッド・ビーグルへの言及を取得。
 *  responded: ビーグルが既に返信/反応した投稿ID（重複返信防止）。 */
export async function buildTimelineSignal(responded: Set<number>): Promise<BeagleTimelineSignal> {
  // 直近60分の投稿数
  const act = await pool.query(
    `SELECT COUNT(*)::int AS n FROM posts WHERE created_at >= now() - interval '60 minutes'`
  );
  const activityLastHour = (act.rows[0] as { n: number }).n ?? 0;

  // 直近7日・時間帯ごとの平均（JST でなくても比としては一応使える）
  const avg = await pool.query(
    `SELECT COALESCE(AVG(c), 0)::float AS a FROM (
       SELECT date_trunc('hour', created_at) AS h, COUNT(*)::int AS c
       FROM posts WHERE created_at >= now() - interval '7 days'
       GROUP BY date_trunc('hour', created_at)
     ) x`
  );
  const activityAvgHour = (avg.rows[0] as { a: number }).a ?? 0;
  const trajectory: "up" | "flat" | "down" =
    activityLastHour > activityAvgHour * 1.5
      ? "up"
      : activityLastHour < activityAvgHour * 0.5
      ? "down"
      : "flat";

  // 孤立ポスト: 直近24h・返信0・ビーグル除く
  const orphan = await pool.query(
    `SELECT p.id, COALESCE(p.author_name,'') AS author, left(p.text, 160) AS text
       FROM posts p
      WHERE p.parent_id IS NULL
        AND p.created_at >= now() - interval '24 hours'
        AND p.author_email <> $1
        AND NOT EXISTS (SELECT 1 FROM posts r WHERE r.parent_id = p.id)
      ORDER BY p.created_at DESC LIMIT 5`,
    [SYSTEM_EMAIL]
  );

  // ホットスレッド: 直近48h・コメント>=2
  const hot = await pool.query(
    `SELECT p.id, COALESCE(p.author_name,'') AS author, left(p.text,160) AS text,
            (SELECT COUNT(*) FROM posts r WHERE r.parent_id = p.id)::int AS cc
       FROM posts p
      WHERE p.parent_id IS NULL
        AND p.created_at >= now() - interval '48 hours'
        AND (SELECT COUNT(*) FROM posts r WHERE r.parent_id = p.id) >= 2
      ORDER BY cc DESC LIMIT 5`
  );

  // 言及: 直近24h・「ビーグル」を含む / ビーグル投稿への返信
  const men = await pool.query(
    `SELECT p.id, p.parent_id, COALESCE(p.author_name,'') AS author, left(p.text,200) AS text
       FROM posts p
      WHERE p.created_at >= now() - interval '24 hours'
        AND p.author_email <> $1
        AND (p.text ILIKE '%ビーグル%' OR p.parent_id IN (
               SELECT id FROM posts WHERE author_email = $1
             ))
      ORDER BY p.created_at DESC LIMIT 10`,
    [SYSTEM_EMAIL]
  );

  // 未紹介のプロフィール更新（ビーグルがまだ紹介していない人）
  const prof = await getAwaitingProfileUpdates(5);

  // 言及は「既に返信済みの投稿」だけ除外（新しい言及には必ず対応）
  return {
    activityLastHour,
    activityAvgHour,
    trajectory,
    profileUpdates: prof,
    // 既に反応済みの投稿/スレッドは除外（重複返信防止）
    orphanPosts: (orphan.rows as { id: number; author: string; text: string }[])
      .filter((r) => !responded.has(r.id))
      .map((r) => ({ id: r.id, author: aiName(r.author), text: r.text })),
    hotThreads: (hot.rows as { id: number; author: string; text: string; cc: number }[])
      .filter((r) => !responded.has(r.id))
      .map((r) => ({ id: r.id, author: aiName(r.author), text: r.text, commentCount: r.cc })),
    mentions: (
      men.rows as { id: number; parent_id: number | null; author: string; text: string }[]
    )
      .filter((r) => !responded.has(r.id))
      .map((r) => ({
        id: r.id,
        parentId: r.parent_id,
        author: aiName(r.author),
        text: r.text,
        explicit: isExplicitMention(r.text),
      })),
  };
}

/** 明示的 @ビーグル メンションかどうか（@ビーグル または @[ビーグル]）。 */
export function isExplicitMention(text: string): boolean {
  return /@\s*\[?\s*ビーグル\s*\]?/.test(text);
}

/** プロフィールを更新したが、ビーグルがまだ紹介していない人（紹介対象）を取得。
 * 「最後の紹介時刻」より新しい更新 (updated_at) があれば再紹介対象。 */
export async function getAwaitingProfileUpdates(limit = 5): Promise<
  { userId: string; name: string; bio: string; headerImage: string | null; updatedAt: string }[]
> {
  const res = await pool.query(
    `SELECT u.email,
            COALESCE(
              u.display_name,
              (SELECT p.author_name FROM posts p
                WHERE p.author_email = u.email
                  AND p.author_name IS NOT NULL AND p.author_name <> ''
                ORDER BY p.created_at DESC LIMIT 1),
              ''
            ) AS name,
            u.bio, u.header_image, u.updated_at
       FROM user_profiles u
      WHERE u.updated_at > now() - interval '30 days'
        AND (
          NOT EXISTS (SELECT 1 FROM beagle_profile_intros b WHERE b.email = u.email)
          OR (
            u.updated_at > (SELECT MAX(b.introduced_at)
                             FROM beagle_profile_intros b WHERE b.email = u.email)
            AND (SELECT MAX(b.introduced_at)
                  FROM beagle_profile_intros b WHERE b.email = u.email)
                < now() - interval '${PROFILE_INTRO_GRACE}'
          )
        )
      ORDER BY u.updated_at DESC
      LIMIT $1`,
    [limit]
  );
  const rows = res.rows as {
    email: string;
    name: string;
    bio: string | null;
    header_image: string | null;
    updated_at: Date;
  }[];
  // メールは AI にも記録（beagle_log）にも出さない。相手は users.user_id で指す（act.ts がメールに戻す）。
  const ids = await emailToUserIds(rows.map((r) => r.email));
  return rows.flatMap((r) => {
    const userId = ids.get(r.email) ?? ids.get(r.email.trim().toLowerCase());
    return userId ? [{ r, userId }] : [];
  }).map(({ r, userId }) => ({
    userId,
    name: aiName(r.name),
    bio: r.bio || "",
    headerImage: r.header_image,
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
}

/** 直近のタイムライン本文（決定の文脈用）。root+reply を新しい順。 */
export async function getRecentTimeline(limit = 8): Promise<string[]> {
  const res = await pool.query(
    `SELECT COALESCE(author_name,'') AS author, text, created_at
       FROM posts
      WHERE length(trim(text)) > 0
      ORDER BY created_at DESC LIMIT $1`,
    [limit]
  );
  return (res.rows as { author: string; text: string; created_at: Date }[]).map(
    (r) => `${aiName(r.author)}: ${r.text.slice(0, 140)}`
  );
}

/** lastTickAt 以降の「ビーグルへの新規言及」数（メンション高速レスポンス判定用）。
 *  ビーグル自身の投稿は除外し、自己発火を防ぐ。 */
export async function countNewMentions(sinceIso: string | null): Promise<number> {
  const since = sinceIso ? new Date(sinceIso) : new Date(0);
  const res = await pool.query(
    `SELECT COUNT(*)::int AS n FROM posts
      WHERE created_at > $1 AND author_email <> $2
        AND (text ILIKE '%ビーグル%'
             OR parent_id IN (SELECT id FROM posts WHERE author_email = $2))`,
    [since, SYSTEM_EMAIL]
  );
  return (res.rows[0] as { n: number }).n ?? 0;
}
