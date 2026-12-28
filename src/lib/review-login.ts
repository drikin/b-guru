/* Apple などのアプリ審査の人が入るための、期限つきのログイン（オーナー 2026-12-28「おすすめで」、docs/testflight-external.md）。
 * ふだんのログインはメールに届くコードだけなので、審査の人は入れない。管理者が /settings/review で発行する。
 *   - アドレスもコードも乱数。発行したときに 1 回だけ画面に出し、サーバはハッシュだけを持つ
 *   - 使えるのは期限まで（最長 30 日）で、一度に 1 つだけ。期限の間は同じコードで何度でも入れる（審査の人は何度も入り直す）
 *   - 総当たり: ふつうの IP ごとの制限に加え、このアドレスを試せるのは全体で 1 時間 20 回まで
 *   - 期限切れ・「止める」・作り直しで、ログイン中の端末もアプリの鍵も切る（期限切れは 1 時間ごとの後始末で）
 *   - 会員としての扱いは Ghost に作らず、findMemberByEmail がこのアドレスのときだけ答える。会員の一覧には出ない
 * そのアドレスにメールは送らない（受け取る人がいない）。 */
import crypto from "crypto";
import { pool } from "./db";

export const REVIEW_NAME = "Apple 審査（テスト）";
export const REVIEW_MAX_DAYS = 30;
export const REVIEW_TRIES_PER_HOUR = 20;
const REVIEW_EMAIL_RE = /^review-[a-z0-9]{12}@bsm\.backspace\.fm$/;

export function isReviewEmail(email: string | null | undefined): boolean {
  return REVIEW_EMAIL_RE.test((email ?? "").trim().toLowerCase());
}

const hash = (email: string, code: string) => crypto.createHash("sha256").update(`review:${email}:${code}`).digest("hex");

export type ReviewAccess = { email: string; until: string; lastUsedAt: string | null };

/** いま使えるもの（無ければ null）。 */
export async function activeReview(): Promise<ReviewAccess | null> {
  const r = await pool.query(
    `SELECT email, until, last_used_at FROM review_access WHERE stopped_at IS NULL AND until > now() ORDER BY id DESC LIMIT 1`
  );
  const x = r.rows[0];
  return x ? { email: x.email, until: new Date(x.until).toISOString(), lastUsedAt: x.last_used_at ? new Date(x.last_used_at).toISOString() : null } : null;
}

export async function reviewEmailActive(email: string): Promise<boolean> {
  if (!isReviewEmail(email)) return false;
  const r = await pool.query(`SELECT 1 FROM review_access WHERE email = $1 AND stopped_at IS NULL AND until > now()`, [email.trim().toLowerCase()]);
  return r.rows.length > 0;
}

/** コードが合っているか。合えば使った時刻を残す。 */
export async function checkReviewCode(email: string, code: string): Promise<boolean> {
  const r = await pool.query(`SELECT id, code_hash FROM review_access WHERE email = $1 AND stopped_at IS NULL AND until > now()`, [email]);
  const row = r.rows[0];
  if (!row) return false;
  const a = Buffer.from(String(row.code_hash), "hex");
  const b = Buffer.from(hash(email, code), "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  await pool.query(`UPDATE review_access SET last_used_at = now() WHERE id = $1`, [row.id]);
  return true;
}

/** 発行する（前のものは止める）。コードはここで 1 回だけ返す。 */
export async function issueReview(admin: string, days: number): Promise<{ email: string; code: string; until: string }> {
  const d = Math.min(REVIEW_MAX_DAYS, Math.max(1, Math.floor(days)));
  await stopReview();
  const abc = "abcdefghijkmnpqrstuvwxyz23456789";
  const email = `review-${Array.from({ length: 12 }, () => abc[crypto.randomInt(abc.length)]).join("")}@bsm.backspace.fm`;
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  const r = await pool.query(
    `INSERT INTO review_access (email, code_hash, until, created_by) VALUES ($1, $2, now() + make_interval(days => $3), $4) RETURNING until`,
    [email, hash(email, code), d, admin]
  );
  // 名前: 無いとアドレスの前半が会員に見える。updated_at を昔にして、ビーグルの「新しい人の紹介」に載せない。
  await pool.query(
    `INSERT INTO user_profiles (email, display_name, updated_at) VALUES ($1, $2, '2000-01-01') ON CONFLICT (email) DO NOTHING`,
    [email, REVIEW_NAME]
  );
  return { email, code, until: new Date(r.rows[0].until).toISOString() };
}

/** 止める: 使えるもの（と期限の過ぎたもの）を全部止め、入っている端末を切る。止めた数を返す。 */
export async function stopReview(opts: { expiredOnly?: boolean } = {}): Promise<number> {
  const r = await pool.query(
    `UPDATE review_access SET stopped_at = now() WHERE stopped_at IS NULL${opts.expiredOnly ? " AND until <= now()" : ""} RETURNING email`
  );
  await cutStaleReviewLogins();
  return r.rows.length;
}

/** 使えなくなった審査用のアドレスで、まだ入っている端末を切る。「止める」のときと 1 時間ごとの後始末で、止めた印に関係なく見る
 *  （止めるのと同時に入った端末や、途中で失敗した分も、次の回で切れるように。security-reviewer 2026-12-28）。 */
export async function cutStaleReviewLogins(): Promise<number> {
  const r = await pool.query(
    `SELECT DISTINCT x.email FROM (
       SELECT lower(email) AS email FROM sessions
       UNION SELECT lower(email) FROM agent_tokens WHERE revoked_at IS NULL
       UNION SELECT lower(email) FROM push_subscriptions) x
      WHERE x.email ~ '^review-[a-z0-9]{12}@bsm\\.backspace\\.fm$'
        AND NOT EXISTS (SELECT 1 FROM review_access a WHERE a.email = x.email AND a.stopped_at IS NULL AND a.until > now())`
  );
  if (r.rows.length === 0) return 0;
  const { destroyAllSessionsFor } = await import("./login");
  const { emitLapsed } = await import("./personal-live");
  for (const { email } of r.rows as { email: string }[]) {
    await destroyAllSessionsFor(email);
    await pool.query(`DELETE FROM push_subscriptions WHERE lower(email) = $1`, [email]);
    emitLapsed(email); // 開いたままの画面
    // 部室・ボイスに入ったままなら出す（いなければ何も起きない）。
    try {
      const { livekitConfig } = await import("./livekit");
      const { removeParticipant } = await import("./voice");
      const { emailToUserId } = await import("./user");
      const cfg = livekitConfig();
      const id = cfg && (await emailToUserId(email));
      if (cfg && id) await removeParticipant(cfg, id);
    } catch {
      /* 入っていない */
    }
  }
  return r.rows.length;
}
