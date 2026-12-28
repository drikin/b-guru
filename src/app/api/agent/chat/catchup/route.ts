/* POST /api/agent/chat/catchup { after_id } — 🐶 読んでいない間のまとめ（本人にだけ返す。lib/chat-catchup.ts）
 * → { apiVersion, text, count, up_to }。409 too_few / 429 / 502。
 * アプリのログインで発行した鍵（app_issued）＋ スコープ chat だけ（外部の AI エージェントの鍵は不可）。 */
import { NextRequest } from "next/server";
import { requireAppIssued, withAgent } from "@/lib/agent-auth";
import { AGENT_API_VERSION } from "@/lib/agent-chat";
import { chatCatchup } from "@/lib/chat-catchup";
import { agentJson } from "../../_lib";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const out = await withAgent(req, "POST /api/agent/chat/catchup", "chat", async (ctx) => {
    requireAppIssued(ctx);
    const input = (await req.json().catch(() => null)) as { after_id?: unknown } | null;
    const r = await chatCatchup(ctx.email, input?.after_id);
    if (!r.ok) return { status: r.status, body: { error: r.error, code: r.code }, headers: {} };
    return { status: 200, body: { apiVersion: AGENT_API_VERSION, text: r.text, count: r.count, up_to: r.upTo }, headers: {} };
  });
  return agentJson(out);
}
