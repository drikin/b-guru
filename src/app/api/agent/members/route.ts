/* GET /api/agent/members — 会員を名前で探す（@ 補完・新規 DM・グループに足す人。スコープ read）。
 * Web の /api/members と同じ lib（メールアドレスは含めない）。
 *   ?q=<名前の一部>&limit=<1..50, 既定 20>  → 合う人だけ（q が空なら 0 件）
 *   ?ids=<user_id,…>（100 件まで）          → その人たち
 *   ?names=<名前\n名前…>（100 件まで）       → 本文の @名前 のうち会員のもの
 * 会員の総数は出さない（オーナー決定 2026-12-07「全員の一覧を最初から出さない（補完は可）」）。
 *
 * q・ids・names のどれも無い呼び方（全員の一覧）は、配布済みのアプリ（この変更より前の版）のために
 * アプリのログインで発行した鍵（app_issued）だけ今は通す。外部の AI エージェントの鍵は 400「q が必要です」。
 * TODO(2026-12-07): この変更を入れたアプリ（Mac・iOS・Android・Windows）が最低の版になったら、
 * 全員の一覧の道を消して、アプリの鍵にも 400 を返す。 */
import { NextRequest } from "next/server";
import { withAgent } from "@/lib/agent-auth";
import { lookupMentionMembers, mentionMembers, parseMemberQuery, type MentionMember } from "@/lib/members";
import { AGENT_API_VERSION } from "@/lib/agent-chat";
import { agentJson } from "../_lib";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const dto = (m: MentionMember) => ({ user_id: m.userId, name: m.name, avatar: m.avatar });

export async function GET(req: NextRequest) {
  const query = parseMemberQuery(req.nextUrl.searchParams);
  const out = await withAgent(req, "GET /api/agent/members", "read", async (ctx) => {
    if (query.kind === "bad") {
      return { status: 400, body: { error: query.error, code: "invalid_request" }, headers: {} };
    }
    if (query.kind === "all" && !ctx.appIssued) {
      return {
        status: 400,
        body: {
          error: "q が必要です",
          code: "invalid_request",
          hint: "?q=<名前の一部>&limit=<1..50> で探してください（?ids=<user_id,…> でも引けます）",
        },
        headers: {},
      };
    }
    const list = query.kind === "all" ? await mentionMembers() : await lookupMentionMembers(query);
    return { status: 200, body: { apiVersion: AGENT_API_VERSION, members: list.map(dto) }, headers: {} };
  });
  return agentJson(out, req);
}
