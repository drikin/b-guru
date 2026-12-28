/* POST / DELETE /api/agent/posts/:id/mute — 🔕 この投稿の続き（返信）を知らせない・戻す → { apiVersion, muted }。
 * アプリのログインで発行した鍵（app_issued）＋ post だけ。枠は post_light。今の状態は GET /api/agent/posts/:id の notify { following, muted }。
 * [id] は最初の投稿。相手には知らせない。@ で呼ばれた知らせは止めない。lib/thread-follow.ts。 */
import { NextRequest } from "next/server";
import { requireAppIssued, withAgent } from "@/lib/agent-auth";
import { setThreadMutedApi } from "@/lib/thread-follow";
import { agentJson } from "../../../_lib";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

async function handle(req: NextRequest, muted: boolean, { params }: Ctx) {
  const { id } = await params;
  const out = await withAgent(req, `${muted ? "POST" : "DELETE"} /api/agent/posts/:id/mute`, "post", async (ctx) => {
    requireAppIssued(ctx);
    return setThreadMutedApi(ctx.email, id, muted);
  }, { lightPost: true });
  return agentJson(out);
}

export async function POST(req: NextRequest, ctx: Ctx) {
  return handle(req, true, ctx);
}

export async function DELETE(req: NextRequest, ctx: Ctx) {
  return handle(req, false, ctx);
}
