/* GET /api/admin/reports/media/[name] — 通報の写しの写真・動画（管理者だけ）。lib/reports.ts */
import { stat } from "node:fs/promises";
import { NextResponse } from "next/server";
import { serveRange } from "@/lib/file-stream";
import { reportMediaFile } from "@/lib/reports";
import { getSessionEmail } from "@/lib/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }) {
  const email = await getSessionEmail();
  const file = email ? await reportMediaFile(email, (await params).name).catch(() => null) : null;
  const size = file && (await stat(/*turbopackIgnore: true*/ file.path).then((s) => s.size, () => null));
  if (!file || !size) return NextResponse.json({ error: "見つかりません" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  return serveRange(req, file.path, size, { "Content-Type": file.type, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
}
