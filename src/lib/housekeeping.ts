/**
 * Periodic DB housekeeping: delete rows that can never be read again.
 *
 * - sessions: getSessionEmail() only accepts `expires_at > now()`, so expired
 *   rows are dead weight (738 of 1,055 on 2026-09-28) that nothing removed.
 * - otp_codes: the old OTP login flow is gone (no reader since 2026-09-01); expired
 *   codes are likewise unreadable.
 * - login_requests (lib/login.ts): a login mail is dead once its "sign out
 *   everywhere" link (30 days after use) can no longer be used.
 *
 * Deliberately NOT in lib/session.ts (another workstream owns that file).
 * One process-wide timer, started from instrumentation.ts. Idempotent, like
 * ensureChatSweeper / ensurePresenceSweeper.
 */
import { pool } from "./db";
import { purgeOldVoiceLog } from "./voice";
import { purgeCameraRows } from "./camera";
import { endLapsedSessions } from "./membership-sweep";
import { stopReview } from "./review-login";
import { cutSuspendedLogins } from "./suspend";
import { purgeOldReports } from "./reports";

/** true にすると、解約した会員を数えるだけでログインを終えない（様子がおかしいとき用）。2026-12-25 に人数を見て false に。 */
const LAPSED_DRY_RUN = false;

const INTERVAL_MS = 60 * 60 * 1000; // hourly — expired rows are harmless, just clutter

export async function purgeExpiredAuthRows(): Promise<{
  sessions: number;
  otp: number;
  agentTokens: number;
  agentAudit: number;
}> {
  const s = await pool.query(`DELETE FROM sessions WHERE expires_at < now()`);
  const o = await pool.query(`DELETE FROM otp_codes WHERE expires_at < now()`);
  // 📝 ネタ帳のログイン（lib/neta-auth.ts）: 期限切れのセッションと 2 日より前のログインメール。
  await pool.query(`DELETE FROM neta_sessions WHERE expires_at < now()`);
  await pool.query(`DELETE FROM neta_login_requests WHERE created_at < now() - interval '2 days'`);
  const lr = await pool.query(
    `DELETE FROM login_requests WHERE created_at < now() - interval '31 days'`
  );
  // エージェントトークン: 期限切れ OR 失効から 90 日経過。監査ログは 90 日保持。
  const at = await pool.query(
    `DELETE FROM agent_tokens WHERE expires_at < now()
        OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '90 days')`
  );
  const aa = await pool.query(
    `DELETE FROM agent_audit_log WHERE created_at < now() - interval '90 days'`
  );
  return {
    sessions: s.rowCount ?? 0,
    otp: (o.rowCount ?? 0) + (lr.rowCount ?? 0),
    agentTokens: at.rowCount ?? 0,
    agentAudit: aa.rowCount ?? 0,
  };
}

let started = false;
export function ensureHousekeeping(): void {
  if (started) return;
  started = true;
  const run = () =>
    purgeExpiredAuthRows()
      .then((r) => {
        if (r.sessions || r.otp || r.agentTokens || r.agentAudit)
          console.log(
            `[bsm] housekeeping: -${r.sessions} sessions, -${r.otp} otp, -${r.agentTokens} agent tokens, -${r.agentAudit} agent audit`
          );
      })
      .catch((e) => console.error("[bsm] housekeeping error:", (e as Error)?.message))
      .then(() => purgeOldVoiceLog())
      .catch((e) => console.error("[bsm] voice log purge error:", (e as Error)?.message))
      .then(() => purgeCameraRows())
      .catch((e) => console.error("[bsm] camera housekeeping error:", (e as Error)?.message))
      .then(() => stopReview({ expiredOnly: true }))
      .catch((e) => console.error("[bsm] review login error:", (e as Error)?.message))
      .then(() => cutSuspendedLogins())
      .catch((e) => console.error("[bsm] suspended logins error:", (e as Error)?.message))
      .then(() => purgeOldReports())
      .catch((e) => console.error("[bsm] reports purge error:", (e as Error)?.message))
      .then(() => endLapsedSessions({ dryRun: LAPSED_DRY_RUN }))
      .then((r) => {
        if (LAPSED_DRY_RUN || r.lapsed || r.pushOnly || r.notFound || r.unsure || r.skipped)
          console.log(`[bsm] lapsed members${LAPSED_DRY_RUN ? " (count only)" : ""}: ${r.lapsed} of ${r.people} people (+${r.pushOnly} push only, ${r.notFound} not found, ${r.unsure} unsure), ended ${r.ended} sessions${r.skipped ? `, skipped: ${r.skipped}` : ""}`);
      })
      .catch((e) => console.error("[bsm] membership sweep error:", (e as Error)?.message));
  run();
  setInterval(run, INTERVAL_MS).unref?.();
}
