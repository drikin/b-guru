import { NextRequest, NextResponse } from "next/server";
import { getSessionEmail } from "@/lib/session";
import { deleteNavLayout, getNavLayoutRow, normalizeNavLayout, putNavLayout } from "@/lib/nav-layout-server";

const NO_CACHE = { "Cache-Control": "no-store, no-cache, must-revalidate" };

export const dynamic = "force-dynamic";

/** GET /api/nav-layout — { layout: {order, hidden} | null, updatedAt }。null = まだ覚えていない。 */
export async function GET() {
  const email = await getSessionEmail();
  if (!email) return NextResponse.json({ error: "ログインが必要です" }, { status: 401, headers: NO_CACHE });
  try {
    const row = await getNavLayoutRow(email);
    return NextResponse.json({ layout: row?.layout ?? null, updatedAt: row?.updatedAt ?? null }, { headers: NO_CACHE });
  } catch (e) {
    console.error("nav-layout GET error:", (e as Error).message);
    return NextResponse.json({ error: "取得に失敗しました" }, { status: 500, headers: NO_CACHE });
  }
}

/** PUT /api/nav-layout — { order: string[], hidden: string[] }。空の並び（既定に戻す）も覚える。 */
export async function PUT(req: NextRequest) {
  const email = await getSessionEmail();
  if (!email) return NextResponse.json({ error: "ログインが必要です" }, { status: 401, headers: NO_CACHE });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "JSON ボディが必要です" }, { status: 400, headers: NO_CACHE });
  }
  const layout = normalizeNavLayout(body);
  if (!layout) return NextResponse.json({ error: "並び順の形が正しくありません" }, { status: 400, headers: NO_CACHE });
  try {
    const updatedAt = await putNavLayout(email, layout);
    return NextResponse.json({ layout, updatedAt }, { headers: NO_CACHE });
  } catch (e) {
    console.error("nav-layout PUT error:", (e as Error).message);
    return NextResponse.json({ error: "保存に失敗しました" }, { status: 500, headers: NO_CACHE });
  }
}

/** DELETE /api/nav-layout — 覚えた並びを消す（自動確認の後片付け用。画面からは使わない）。 */
export async function DELETE() {
  const email = await getSessionEmail();
  if (!email) return NextResponse.json({ error: "ログインが必要です" }, { status: 401, headers: NO_CACHE });
  try {
    await deleteNavLayout(email);
    return NextResponse.json({ ok: true }, { headers: NO_CACHE });
  } catch (e) {
    console.error("nav-layout DELETE error:", (e as Error).message);
    return NextResponse.json({ error: "削除に失敗しました" }, { status: 500, headers: NO_CACHE });
  }
}
