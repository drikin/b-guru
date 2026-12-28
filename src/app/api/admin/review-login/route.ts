/* 審査用ログイン（lib/review-login.ts）の発行・確認・停止。管理者だけ（それ以外には 404）。
 *   GET → { active: { email, until, lastUsedAt } | null }   POST { days } → { email, code, until }（コードはこの 1 回だけ）   DELETE → { stopped } */
import { NextRequest, NextResponse } from "next/server";
import { getSessionEmail } from "@/lib/session";
import { isAdmin } from "@/lib/admin";
import { activeReview, issueReview, stopReview } from "@/lib/review-login";
import { sameOrigin } from "../../auth/_lib";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

async function run(req: NextRequest, write: boolean, f: (admin: string) => Promise<NextResponse>): Promise<NextResponse> {
  const email = await getSessionEmail();
  if (!isAdmin(email)) return json({ error: "見つかりません" }, 404);
  if (write && !sameOrigin(req)) return json({ error: "オリジンが不正です" }, 403);
  try {
    return await f(email!);
  } catch (e) {
    console.error("[review-login]", (e as Error)?.message);
    return json({ error: "処理に失敗しました" }, 500);
  }
}

export async function GET(req: NextRequest) {
  return run(req, false, async () => json({ active: await activeReview() }));
}

export async function POST(req: NextRequest) {
  return run(req, true, async (admin) => {
    const b = (await req.json().catch(() => null)) as { days?: unknown } | null;
    const days = typeof b?.days === "number" && Number.isFinite(b.days) ? b.days : 14;
    return json(await issueReview(admin, days));
  });
}

export async function DELETE(req: NextRequest) {
  return run(req, true, async () => json({ stopped: await stopReview() }));
}
