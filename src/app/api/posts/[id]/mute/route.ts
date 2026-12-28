/* POST / DELETE /api/posts/[id]/mute — 🔕 この投稿の続き（返信）を知らせない・戻す（本人の設定、オーナー 2026-12-28）。
 * [id] は最初の投稿。相手には知らせない。@ で呼ばれた知らせは止めない。lib/thread-follow.ts。 */
import { NextRequest, NextResponse } from "next/server";
import { getSessionEmail } from "@/lib/session";
import { setThreadMutedApi } from "@/lib/thread-follow";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_CACHE = { "Cache-Control": "no-store, no-cache, must-revalidate" };
type Ctx = { params: Promise<{ id: string }> };

async function handle(muted: boolean, { params }: Ctx) {
  const email = await getSessionEmail();
  if (!email) return NextResponse.json({ error: "ログインが必要です" }, { status: 401, headers: NO_CACHE });
  try {
    const out = await setThreadMutedApi(email, (await params).id, muted);
    return NextResponse.json(out.body, { status: out.status, headers: NO_CACHE });
  } catch (e) {
    console.error("thread mute error:", (e as Error).message);
    return NextResponse.json({ error: "保存に失敗しました" }, { status: 500, headers: NO_CACHE });
  }
}

export async function POST(_req: NextRequest, ctx: Ctx) {
  return handle(true, ctx);
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  return handle(false, ctx);
}
