/* 利用停止（オーナー 2026-12-28）: 通報を見た管理者が、その人を B-guru に入れなくする。BSM の会員登録や会費には触らない。
 * 入る所（ログインの確認・ネタ帳からの B-guru ログイン・アプリの鍵の発行）で断り、いま入っている端末は切る。
 * 同時に入った端末が残らないように、1 時間ごとの後始末でも見る。管理者は止められない。
 * 止まるのは B-guru だけ: ネタ帳だけのログイン・西田カメラ（別のアプリ、lib/camera.ts）・外のアプリの会員確認は止まらない。 */
import { isAdmin } from "./admin";
import { pool } from "./db";

export const SUSPENDED_MESSAGE = "このアカウントは B-guru の利用を止めています。心当たりがなければ backspace.fm にお問い合わせください";
const norm = (e: string) => (e || "").trim().toLowerCase();

export async function isSuspended(email: string): Promise<boolean> {
  const r = await pool.query(`SELECT 1 FROM suspended_members WHERE email = $1`, [norm(email)]);
  return r.rows.length > 0;
}

export async function setSuspended(admin: string, target: string, on: boolean): Promise<{ ok: true } | { error: string }> {
  const t = norm(target);
  if (!isAdmin(admin)) return { error: "この操作はできません" };
  if (isAdmin(t)) return { error: "管理者は止められません" };
  const { SYSTEM_EMAIL } = await import("./posts");
  if (!t || t === norm(SYSTEM_EMAIL)) return { error: "この人は止められません" };
  if (!on) {
    await pool.query(`DELETE FROM suspended_members WHERE email = $1`, [t]);
    return { ok: true };
  }
  await pool.query(`INSERT INTO suspended_members (email, by_email) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING`, [t, norm(admin)]);
  await cutLogins(t);
  return { ok: true };
}

/** 入っている端末を切る（Web・アプリの鍵・ブラウザの通知・開いたままの画面・部室）。 */
async function cutLogins(email: string): Promise<void> {
  const { destroyAllSessionsFor } = await import("./login");
  const { emitLapsed } = await import("./personal-live");
  await destroyAllSessionsFor(email);
  // 保存の形がそろっていない古い行も（destroyAllSessionsFor は小文字で比べる）。
  await pool.query(`DELETE FROM sessions WHERE lower(email) = $1`, [email]);
  await pool.query(`UPDATE agent_tokens SET revoked_at = now() WHERE lower(email) = $1 AND revoked_at IS NULL`, [email]);
  await pool.query(`DELETE FROM push_subscriptions WHERE lower(email) = $1`, [email]);
  emitLapsed(email);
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
  const { dropFromOffkai } = await import("./offkai");
  await dropFromOffkai(email).catch((e) => console.error("[suspend] offkai:", (e as Error)?.message));
}

/** ログインや鍵を作った直後に: 確かめてから作るまでの間に止められていたら、作ったものごと切る。止まっていれば true。 */
export async function cutIfSuspended(email: string): Promise<boolean> {
  if (!(await isSuspended(email))) return false;
  await cutLogins(norm(email));
  return true;
}

/** 止めたのにまだ入っている端末を切る（1 時間ごと）。 */
export async function cutSuspendedLogins(): Promise<number> {
  const r = await pool.query(
    `SELECT s.email FROM suspended_members s
      WHERE EXISTS (SELECT 1 FROM sessions x WHERE lower(x.email) = s.email)
         OR EXISTS (SELECT 1 FROM agent_tokens x WHERE lower(x.email) = s.email AND x.revoked_at IS NULL)`
  );
  for (const x of r.rows) await cutLogins(x.email as string);
  return r.rows.length;
}
