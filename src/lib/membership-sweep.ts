/**
 * 解約した会員の Web のログインを終える（オーナー 2026-12-25）。
 *
 * ログインは使うたびに 90 日延びる（lib/login.ts slideSession）が、有料かどうかは入るときにしか見ていなかったので、
 * 解約しても使い続けられた。アプリの鍵は前から 1 日ごとに確かめている（lib/agent-auth.ts）ので、Web もそろえる。
 *  - 1 時間ごと（lib/housekeeping.ts）。有料かどうかの決まりはログインと同じ isPaidMember
 *  - 一覧に居ない人は、1 人ずつ Ghost に確かめてから終える。Ghost に届かない間は誰も終えない
 *  - 終えるのは、Ghost に居て有料でない人だけ。見つからない人は数えるだけ（Ghost でメールを変えた有料会員かもしれない。
 *    終えると、新しいメールでは別の人の扱いになって戻れない）
 *  - 一度に 10 人と 1 割の多い方を超えたら、Ghost 側の異常とみて何もしない（2026-12-25 の初回は 224 人中 4 人）
 *  - 管理者（出演者）は対象外
 *  - 終えた人は lapsed_members に印を付け、ブラウザとアプリの通知も止める（開いたままの画面の接続も切る）。
 *    先にログアウトしていて通知だけ残っている人にも印を付ける
 * もう一度入会すれば、いつものログインで戻れる（投稿や設定は消さない）。
 * lib/session.ts は触らない（別の作業の持ち物）。
 */
import { isAdmin } from "./admin";
import { pool } from "./db";
import { findMemberByEmail, GhostUnavailableError, isPaidMember, listMembers } from "./ghost";
import { emitLapsed } from "./personal-live";

export interface SweepResult {
  /** ログイン中の人数 */
  people: number;
  /** そのうち、会員でなくなっていた人数（dryRun でも数える） */
  lapsed: number;
  /** ログインは無いが通知だけ届いていた、会員でない人数 */
  pushOnly: number;
  /** 終えたログインの数 */
  ended: number;
  /** Ghost に見つからない人数（終えない） */
  notFound: number;
  /** Ghost の答えが使えず、今回は決めなかった人数 */
  unsure: number;
  /** 何もしなかった理由 */
  skipped?: "ghost" | "too_many";
}

export async function endLapsedSessions(opts: { dryRun: boolean }): Promise<SweepResult> {
  // created_at と比べるので、DB の時計で取る（文字列のまま渡し、細かい桁を落とさない）
  const startedAt: string = (await pool.query(`SELECT now()::text AS t`)).rows[0].t;
  const emails = async (sql: string) => (await pool.query(sql)).rows.map((r) => r.email as string);
  const people = await emails(`SELECT DISTINCT lower(email) AS email FROM sessions WHERE expires_at > now()`);
  const pushOnly = await emails(
    `SELECT email FROM (SELECT lower(email) AS email FROM push_subscriptions UNION SELECT lower(email) FROM push_devices) p
      WHERE NOT EXISTS (SELECT 1 FROM sessions s WHERE lower(s.email) = p.email AND s.expires_at > now())
        AND NOT EXISTS (SELECT 1 FROM lapsed_members l WHERE l.email = p.email)`
  );
  const out: SweepResult = { people: people.length, lapsed: 0, pushOnly: 0, ended: 0, notFound: 0, unsure: 0 };

  const lapsed: string[] = [];
  try {
    const paid = new Set((await listMembers()).filter(isPaidMember).map((m) => m.email.trim().toLowerCase()));
    if (!paid.size) return { ...out, skipped: "ghost" };
    const suspect = (e: string) => !paid.has(e) && !isAdmin(e);
    const suspects = people.filter(suspect);
    if (suspects.length > Math.max(10, people.length / 10)) return { ...out, lapsed: suspects.length, skipped: "too_many" };
    for (const e of [...suspects, ...pushOnly.filter(suspect)]) {
      let m;
      try {
        m = await findMemberByEmail(e, { fresh: true });
      } catch (err) {
        // その人の問い合わせだけがおかしい（4xx）なら、その人を飛ばす。届かない・鍵の誤りは全体を止める
        if (!(err instanceof GhostUnavailableError) || err.unreachable || err.status === 401 || err.status === 403) throw err;
        out.unsure++;
        continue;
      }
      if (!m) out.notFound++;
      else if (!isPaidMember(m)) lapsed.push(e);
    }
    // 戻ってきた人の印を消す
    if (!opts.dryRun) await pool.query(`DELETE FROM lapsed_members WHERE email = ANY($1::text[])`, [[...paid]]);
  } catch (e) {
    console.error("[membership] Ghost:", (e as Error)?.message);
    return { ...out, skipped: "ghost" };
  }
  const online = new Set(people);
  out.lapsed = lapsed.filter((e) => online.has(e)).length;
  out.pushOnly = lapsed.length - out.lapsed;
  if (opts.dryRun || !lapsed.length) return out;

  await pool.query(`INSERT INTO lapsed_members (email) SELECT unnest($1::text[]) ON CONFLICT (email) DO UPDATE SET at = now()`, [lapsed]);
  // 確かめている間に入り直した人のログインは残す
  const del = await pool.query(`DELETE FROM sessions WHERE lower(email) = ANY($1::text[]) AND created_at < $2::timestamptz`, [lapsed, startedAt]);
  out.ended = del.rowCount ?? 0;
  for (const e of lapsed) emitLapsed(e); // 開いたままの画面。つなぎ直すとログインを見るので、残っていれば続く
  return out;
}
