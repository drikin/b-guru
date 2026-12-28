/* POST /api/chat/catchup { after_id } — 🐶 読んでいない間のまとめ（本人にだけ返す。lib/chat-catchup.ts）→ { text, count, up_to }。 */
import { NextRequest, NextResponse } from "next/server";
import { getSessionEmail } from "@/lib/session";
import { chatCatchup } from "@/lib/chat-catchup";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store, no-cache, must-revalidate" };

export async function POST(req: NextRequest) {
  const email = await getSessionEmail();
  if (!email) return NextResponse.json({ error: "ログインが必要です" }, { status: 401, headers: NO_STORE });
  const input = (await req.json().catch(() => null)) as { after_id?: unknown } | null;
  const r = await chatCatchup(email, input?.after_id);
  if (!r.ok) return NextResponse.json({ error: r.error, code: r.code }, { status: r.status, headers: NO_STORE });
  return NextResponse.json({ text: r.text, count: r.count, up_to: r.upTo }, { headers: NO_STORE });
}
