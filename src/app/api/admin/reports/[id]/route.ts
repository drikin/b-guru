/* POST /api/admin/reports/[id] { action } — 通報への対応（管理者だけ）。
 * action: "handled" | "reopen" | "delete"（中身を消す）| "suspend" / "unsuspend"（利用停止・戻す）。lib/reports.ts */
import { NextRequest, NextResponse } from "next/server";
import { isAdmin } from "@/lib/admin";
import { actOnReport } from "@/lib/reports";
import { getSessionEmail } from "@/lib/session";
import { sameOrigin } from "../../../auth/_lib";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate" };

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const email = await getSessionEmail();
  if (!isAdmin(email)) return NextResponse.json({ error: "見つかりません" }, { status: 404, headers: NO_STORE });
  if (!sameOrigin(req)) return NextResponse.json({ error: "オリジンが不正です" }, { status: 403, headers: NO_STORE });
  const body = (await req.json().catch(() => null)) as { action?: unknown } | null;
  try {
    const out = await actOnReport(email!, (await params).id, body?.action);
    return NextResponse.json(out.body, { status: out.status, headers: NO_STORE });
  } catch (e) {
    console.error("[reports] act:", (e as Error)?.message);
    return NextResponse.json({ error: "処理に失敗しました" }, { status: 500, headers: NO_STORE });
  }
}
