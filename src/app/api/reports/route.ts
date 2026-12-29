/* POST /api/reports — 通報（Web）。中身は /api/agent/reports と同じ（lib/reports.ts）。 */
import { NextRequest, NextResponse } from "next/server";
import { createReport } from "@/lib/reports";
import { readJsonCapped } from "@/lib/request-guards";
import { getSessionEmail } from "@/lib/session";
import { sameOrigin } from "../auth/_lib";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate" };

export async function POST(req: NextRequest) {
  const email = await getSessionEmail();
  if (!email) return NextResponse.json({ error: "ログインが必要です" }, { status: 401, headers: NO_STORE });
  if (!sameOrigin(req)) return NextResponse.json({ error: "オリジンが不正です" }, { status: 403, headers: NO_STORE });
  const body = (await readJsonCapped(req).catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  try {
    const out = await createReport(email, body);
    return NextResponse.json(out.body, { status: out.status, headers: NO_STORE });
  } catch (e) {
    console.error("[reports]", (e as Error)?.message);
    return NextResponse.json({ error: "通報を送れませんでした。もう一度お試しください" }, { status: 500, headers: NO_STORE });
  }
}
