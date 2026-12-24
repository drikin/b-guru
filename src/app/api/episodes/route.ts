import { NextResponse } from "next/server";
import { fetchBsmEpisodes } from "@/lib/bsm";
import { getSessionEmail } from "@/lib/session";

export const dynamic = "force-dynamic";

// 会員だけ（2026-12-24）: 有料回の題名と概要が入り、呼ばれるたびに Ghost の管理 API から 50 件取る。
export async function GET() {
  if (!(await getSessionEmail())) {
    return NextResponse.json({ error: "ログインが必要です" }, { status: 401 });
  }
  try {
    const episodes = await fetchBsmEpisodes();
    return NextResponse.json({ episodes });
  } catch (e: any) {
    console.error("episodes error:", e.message);
    return NextResponse.json(
      { error: "エピソード一覧の取得に失敗しました" },
      { status: 502 }
    );
  }
}
