import { NextRequest, NextResponse } from "next/server";
import { getSessionEmail } from "@/lib/session";
import { lookupMentionMembers, mentionMembers, parseMemberQuery } from "@/lib/members";
import { ensureUserId } from "@/lib/user";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/* GET /api/members — 会員を名前で探す（@ 補完・✉️ 新規 DM・👥 グループに足す人・部長の選択）。lib/members.ts
 *   ?q=<名前の一部>&limit=<1..50, 既定 20>  → 合う人だけ（q が空なら 0 件）
 *   ?ids=<user_id,…>（100 件まで）          → その人たち（自分の名前を知る など）
 *   ?names=<名前\n名前…>（100 件まで）       → 本文の @名前 のうち会員のもの（メンションの見た目）
 * 会員の総数は出さない（オーナー決定 2026-12-07「全員の一覧を最初から出さない（補完は可）」）。
 *
 * TODO(2026-12-07): q も ids も names も無い呼び方（全員の一覧）は、この変更より前の Web の画面を開いたままの
 * タブのためだけに残している。この変更を出した後の Web が行き渡ったら（数日）、400 にして消す。 */
export async function GET(req: NextRequest) {
  const email = await getSessionEmail();
  if (!email) {
    return NextResponse.json({ error: "ログインが必要です" }, { status: 401 });
  }
  const query = parseMemberQuery(req.nextUrl.searchParams);
  if (query.kind === "bad") {
    return NextResponse.json({ error: query.error }, { status: 400 });
  }
  try {
    // me: 自分の user_id（✉️ 新規 DM の候補から自分を外すため）。
    const [members, me] = await Promise.all([
      query.kind === "all" ? mentionMembers() : lookupMentionMembers(query),
      ensureUserId(email),
    ]);
    return NextResponse.json({ members, me });
  } catch (e: any) {
    console.error("members list error:", e.message);
    return NextResponse.json(
      { error: "メンバー情報の取得に失敗しました" },
      { status: 500 }
    );
  }
}
