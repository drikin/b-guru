/**
 * 解約した会員の Web のログインを終える（オーナー 2026-12-25）。
 *
 * ログインは使うたびに 90 日延びる（lib/login.ts slideSession）が、有料かどうかは入るときにしか見ていなかったので、
 * 解約しても使い続けられた。アプリの鍵は前から 1 日ごとに確かめている（lib/agent-auth.ts）ので、Web もそろえる。
 *  - 1 時間ごと（lib/housekeeping.ts）。有料かどうかの決まりはログインと同じ isPaidMember
 *  - 一覧に居ない人は、1 人ずつ Ghost に確かめてから終える。Ghost に届かない間は誰も終えない
 *  - 半分より多くの人が「会員でない」と出たら、Ghost 側の異常とみて何もしない
 *  - 管理者（出演者）は対象外
 * もう一度入会すれば、いつものログインで戻れる（投稿や設定は消さない）。
 * lib/session.ts は触らない（別の作業の持ち物）。
 */
import { isAdmin } from "./admin";
import { pool } from "./db";
import { findMemberByEmail, isPaidMember, listMembers } from "./ghost";

export interface SweepResult {
  /** ログイン中の人数 */
  people: number;
  /** 会員でなくなっていた人数（dryRun でも数える） */
  lapsed: number;
  /** 終えたログインの数 */
  ended: number;
  /** 何もしなかった理由 */
  skipped?: "ghost" | "too_many";
}

export async function endLapsedSessions(opts: { dryRun: boolean }): Promise<SweepResult> {
  const startedAt = new Date();
  const people = (await pool.query(`SELECT DISTINCT lower(email) AS email FROM sessions WHERE expires_at > now()`)).rows.map(
    (r) => r.email as string
  );
  const out: SweepResult = { people: people.length, lapsed: 0, ended: 0 };
  if (!people.length) return out;

  const lapsed: string[] = [];
  try {
    const paid = new Set((await listMembers()).filter(isPaidMember).map((m) => m.email.trim().toLowerCase()));
    if (!paid.size) return { ...out, skipped: "ghost" };
    const suspects = people.filter((e) => !paid.has(e) && !isAdmin(e));
    if (suspects.length > people.length / 2) return { ...out, lapsed: suspects.length, skipped: "too_many" };
    for (const e of suspects) {
      const m = await findMemberByEmail(e);
      if (!m || !isPaidMember(m)) lapsed.push(e);
    }
    // 戻ってきた人の印を消す
    if (!opts.dryRun) await pool.query(`DELETE FROM lapsed_members WHERE email = ANY($1::text[])`, [[...paid]]);
  } catch (e) {
    console.error("[membership] Ghost:", (e as Error)?.message);
    return { ...out, skipped: "ghost" };
  }
  out.lapsed = lapsed.length;
  if (opts.dryRun || !lapsed.length) return out;

  await pool.query(`INSERT INTO lapsed_members (email) SELECT unnest($1::text[]) ON CONFLICT (email) DO UPDATE SET at = now()`, [lapsed]);
  // 確かめている間に入り直した人のログインは残す
  const del = await pool.query(`DELETE FROM sessions WHERE lower(email) = ANY($1::text[]) AND created_at < $2`, [lapsed, startedAt]);
  out.ended = del.rowCount ?? 0;
  return out;
}
