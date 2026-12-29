/* GET /api/admin/reports — 通報の一覧（管理者だけ。それ以外には 404）。lib/reports.ts */
import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/admin";
import { listReports } from "@/lib/reports";
import { getSessionEmail } from "@/lib/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate" };

export async function GET() {
  const email = await getSessionEmail();
  if (!isAdmin(email)) return NextResponse.json({ error: "見つかりません" }, { status: 404, headers: NO_STORE });
  try {
    return NextResponse.json(await listReports(email!), { headers: NO_STORE });
  } catch (e) {
    console.error("[reports] list:", (e as Error)?.message);
    return NextResponse.json({ error: "読み込めませんでした" }, { status: 500, headers: NO_STORE });
  }
}
