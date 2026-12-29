/* GET /api/admin/reports/media/[name] — 通報の写しの写真（管理者だけ）。lib/reports.ts */
import { NextResponse } from "next/server";
import { readReportImage } from "@/lib/reports";
import { getSessionEmail } from "@/lib/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
  const email = await getSessionEmail();
  const buf = email ? await readReportImage(email, (await params).name).catch(() => null) : null;
  if (!buf) return NextResponse.json({ error: "見つかりません" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  return new NextResponse(new Uint8Array(buf), {
    headers: { "Content-Type": "image/webp", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}
