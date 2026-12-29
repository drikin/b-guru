/* 投稿を消したとき・写真を差し替えたときに、上げたファイルも消す（オーナー 2026-12-28。前は画面から消えるだけで残っていた）。
 *
 *   - 消すのは投稿用に上げた名前（<時刻>-<12 桁>.<拡張子>）だけ。chat-・dm- は期限で、offkai- はアルバムで、emoji- は絵文字で扱う。
 *   - まだどこかで使っているファイル（ほかの投稿・プロフィール・ドリ日記・本文に貼った URL など）は消さない。
 *     人の写真の URL を自分の投稿に付けて消しても、その人の写真は消えない。
 *   - 失敗しても投稿の削除は成功のまま（記録だけ）。 */
import { access, rm } from "fs/promises";
import path from "path";
import { pool } from "./db";
import { removeMediaVariants } from "./media-variants";

const OWN_FILE_RE = /^\/api\/media\/(\d{10,16}-[0-9a-f]{12}\.[a-z0-9]{2,5})$/;

/** 投稿用に上げたファイルのうち、もう無いもの（別の画面で外した・消した）。知らない形の URL は数えない。 */
export async function missingFiles(urls: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const u of new Set(urls)) {
    const n = OWN_FILE_RE.exec(u)?.[1];
    if (n && !(await access(path.join(/*turbopackIgnore: true*/ process.cwd(), "public", "uploads", n)).then(() => true, () => false))) out.add(u);
  }
  return out;
}

/** 投稿と、その返信に付いているファイルの URL。 */
export async function postFileUrls(postId: number): Promise<string[]> {
  const r = await pool.query(
    `WITH RECURSIVE t AS (
       SELECT id, video_url, audio_url FROM posts WHERE id = $1
       UNION
       SELECT p.id, p.video_url, p.audio_url FROM posts p JOIN t ON p.parent_id = t.id
     )
     SELECT url FROM post_images WHERE post_id IN (SELECT id FROM t)
     UNION SELECT video_url FROM t WHERE video_url IS NOT NULL
     UNION SELECT audio_url FROM t WHERE audio_url IS NOT NULL`,
    [postId]
  );
  return r.rows.map((x) => String(x.url));
}

/** まだどこかで使っているファイル名。 */
async function stillUsed(names: string[]): Promise<Set<string>> {
  const r = await pool.query(
    `SELECT n FROM unnest($1::text[]) AS n
      WHERE EXISTS (SELECT 1 FROM post_images WHERE strpos(url, n) > 0)
         OR EXISTS (SELECT 1 FROM posts WHERE strpos(COALESCE(video_url, ''), n) > 0 OR strpos(COALESCE(audio_url, ''), n) > 0
                      OR strpos(text, n) > 0 OR strpos(COALESCE(url_preview::text, ''), n) > 0)
         OR EXISTS (SELECT 1 FROM user_profiles WHERE strpos(COALESCE(header_image, ''), n) > 0
                      OR strpos(COALESCE(bio, ''), n) > 0 OR strpos(links::text, n) > 0)
         OR EXISTS (SELECT 1 FROM drinews_articles WHERE strpos(COALESCE(header_image, ''), n) > 0
                      OR strpos(COALESCE(body_md, ''), n) > 0 OR strpos(COALESCE(body_html, ''), n) > 0)
         OR EXISTS (SELECT 1 FROM custom_emojis WHERE strpos(image_url, n) > 0)
         OR EXISTS (SELECT 1 FROM offkai_photos WHERE strpos(path, n) > 0)`,
    [names]
  );
  return new Set(r.rows.map((x) => String(x.n)));
}

/** もう使っていないファイルだけを消す。消したファイル名を返す。 */
export async function removeUnusedFiles(urls: string[]): Promise<string[]> {
  const names = [...new Set(urls.flatMap((u) => OWN_FILE_RE.exec(u)?.[1] ?? []))];
  if (!names.length) return [];
  try {
    const used = await stillUsed(names);
    const gone = names.filter((n) => !used.has(n));
    for (const n of gone) {
      await rm(path.join(/*turbopackIgnore: true*/ process.cwd(), "public", "uploads", n), { force: true });
      await removeMediaVariants(n);
    }
    return gone;
  } catch (e) {
    console.error("[posts] files not removed:", (e as Error)?.message);
    return [];
  }
}
