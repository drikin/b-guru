/* POST /api/agent/reports — 通報（lib/reports.ts）→ { apiVersion, ok }。
 *   { kind: "post" | "chat" | "dm" | "gdm", id, reason, detail? } か { kind: "user", user_id, reason, detail? }
 *   reason は capabilities の posts.report_reasons の key。アプリのログインで発行した鍵（app_issued）＋ post だけ。 */
import { NextRequest } from "next/server";
import { requireAppIssued, withAgent } from "@/lib/agent-auth";
import { createReport } from "@/lib/reports";
import { BAD_JSON, agentJson, readJson } from "../_lib";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const out = await withAgent(req, "POST /api/agent/reports", "post", async (ctx) => {
    requireAppIssued(ctx);
    const body = await readJson(req);
    if (!body) return BAD_JSON;
    return createReport(ctx.email, body);
  }, { lightPost: true });
  return agentJson(out);
}
