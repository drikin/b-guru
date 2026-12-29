/* POST / DELETE /api/user/[id]/block — この人をブロックする・外す（本人の設定、2026-12-28）。
 * [id] は公開の user_id。相手には知らせない。lib/blocks.ts。 */
import { NextRequest, NextResponse } from "next/server";
import { getSessionEmail } from "@/lib/session";
import { setUserBlockedApi } from "@/lib/blocks";
import { sameOrigin } from "../../../auth/_lib";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_CACHE = { "Cache-Control": "no-store, no-cache, must-revalidate" };
type Ctx = { params: Promise<{ id: string }> };

async function handle(req: NextRequest, blocked: boolean, { params }: Ctx) {
  const email = await getSessionEmail();
  if (!email) return NextResponse.json({ error: "ログインが必要です" }, { status: 401, headers: NO_CACHE });
  if (!sameOrigin(req)) return NextResponse.json({ error: "オリジンが不正です" }, { status: 403, headers: NO_CACHE });
  try {
    const out = await setUserBlockedApi(email, (await params).id, blocked);
    return NextResponse.json(out.body, { status: out.status, headers: NO_CACHE });
  } catch (e) {
    console.error("user block error:", (e as Error).message);
    return NextResponse.json({ error: "保存に失敗しました" }, { status: 500, headers: NO_CACHE });
  }
}

export const POST = (req: NextRequest, ctx: Ctx) => handle(req, true, ctx);
export const DELETE = (req: NextRequest, ctx: Ctx) => handle(req, false, ctx);
