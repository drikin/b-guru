import { NextRequest, NextResponse } from "next/server";
import { destroySession } from "@/lib/session";
import { endNetaSession } from "@/lib/neta-auth";
import { deletePushEndpoint } from "@/lib/push";
import { isAllowedPushEndpoint } from "@/lib/request-guards";

export const dynamic = "force-dynamic";

/** body（省略可）: { pushEndpoint } — このブラウザへの通知の届け先。ログアウトしたら届けない。 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { pushEndpoint?: unknown } | null;
  await destroySession();
  // ログインは 1 つ（ネタ帳のログインで B-guru にも入る）なので、ネタ帳のログインも一緒に切る（共用の PC で残らないように）。
  await endNetaSession().catch(() => {});
  const endpoint = typeof body?.pushEndpoint === "string" ? body.pushEndpoint.trim() : "";
  if (endpoint && isAllowedPushEndpoint(endpoint)) {
    await deletePushEndpoint(endpoint).catch((e) => console.error("[logout] push:", (e as Error)?.message));
  }
  return NextResponse.json({ ok: true });
}
