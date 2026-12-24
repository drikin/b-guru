/* GET /api/download/android — B-guru Chat for Android（ベータ）の APK を配る。会員（ログイン中）のみ。
 * 本体はリポジトリ外（lib/app-downloads.ts の DOWNLOADS_DIR）に置き、android.json で版を切り替える。 */
import { NextResponse } from "next/server";
import { streamFile } from "@/lib/file-stream";
import { downloadAuthEmail } from "@/lib/download-auth";
import { getAndroidRelease } from "@/lib/app-downloads";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request) {
  const email = await downloadAuthEmail(req);
  if (!email) {
    return NextResponse.json({ error: "ログインが必要です" }, { status: 401 });
  }
  const rel = await getAndroidRelease();
  if (!rel) {
    return NextResponse.json({ error: "配布中のバージョンがありません" }, { status: 404 });
  }
  const body = streamFile(req, rel.path);
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.android.package-archive",
      "Content-Length": String(rel.size),
      "Content-Disposition": `attachment; filename="${rel.file}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
