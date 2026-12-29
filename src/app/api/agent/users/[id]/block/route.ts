/* POST / DELETE /api/agent/users/:user_id/block — この人をブロックする・外す → { apiVersion, blocked }。
 * アプリのログインで発行した鍵（app_issued）＋ post だけ。枠は post_light。一覧は GET /api/agent/muted-words の blocked。
 * 投稿・チャット・DM が出なくなり、1 対 1 の DM は両方向とも止まる（lib/blocks.ts）。相手には知らせない。 */
import { NextRequest } from "next/server";
import { requireAppIssued, withAgent } from "@/lib/agent-auth";
import { setUserBlockedApi } from "@/lib/blocks";
import { agentJson } from "../../../_lib";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

async function handle(req: NextRequest, blocked: boolean, { params }: Ctx) {
  const { id } = await params;
  const out = await withAgent(req, `${blocked ? "POST" : "DELETE"} /api/agent/users/:id/block`, "post", async (ctx) => {
    requireAppIssued(ctx);
    return setUserBlockedApi(ctx.email, id, blocked);
  }, { lightPost: true });
  return agentJson(out);
}

export const POST = (req: NextRequest, ctx: Ctx) => handle(req, true, ctx);
export const DELETE = (req: NextRequest, ctx: Ctx) => handle(req, false, ctx);
