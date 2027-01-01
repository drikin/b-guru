/* POST /api/agent/chat/upload — チャットに付ける写真（スコープ chat）。
 *   multipart: images[]（最大 4 枚・1 枚 4MB まで。アプリが長辺 1280px に縮めて送る）
 *   → { urls: ["/api/media/chat-…"] }。チャットと一緒に 24 時間で消える。
 *   multipart: video（1 本、mp4 / webm / mov・100MB まで。アプリの鍵だけ）→ { video_url } */
import { NextRequest } from "next/server";
import { isAppToken, withAgent } from "@/lib/agent-auth";
import { handleUpload } from "@/lib/upload";
import { NO_CACHE } from "../../_lib";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const out = await withAgent(req, "POST /api/agent/chat/upload", "chat", async (ctx) => {
    const res = await handleUpload(req, ctx.email, { chat: true, chatVideo: isAppToken(ctx) });
    let body: Record<string, unknown> | null = null;
    try {
      body = (await res.json()) as Record<string, unknown>;
      if (typeof body?.videoUrl === "string") body = { video_url: body.videoUrl };
    } catch {
      body = { error: "アップロードに失敗しました" };
    }
    // 混み合い（503）の Retry-After はそのまま渡す。
    const retry = res.headers.get("Retry-After");
    const headers: Record<string, string> = retry ? { "Retry-After": retry } : {};
    return { status: res.status, body, headers };
  });
  return new Response(JSON.stringify(out.body), {
    status: out.status,
    headers: { "Content-Type": "application/json", ...NO_CACHE, ...out.headers },
  });
}
