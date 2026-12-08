/* ☗ 🔍 盤で振り返り — 終わった対局の「分かれ目」（損の大きかった自分の手）を盤で見せるための場面を作る（純関数）。
 *   材料は対局中・終局後にコーチが残した手ごとの記録（shogi_coach_moves の損と最善手）と指し手の局面。読み直さない。
 *   場面ごとに 指す前・指した手のあと・良かった手のあと の 3 つの局面を返し、盤で切り替えて見せる。 */
import { INITIAL_SFEN, sideToMove, type Side } from "../shogi-rules";
import { moveFacts } from "../shogi-commentary-core";
import { REVIEW_MIN_LOSS } from "./review";

/** 盤で見せる場面の数の上限（損の大きい順に選んで手の順に並べる）。 */
export const REVIEW_BOARD_MAX = 5;
/** この損（cp）より大きいときは数字でなく「大損」と言う（詰みがからむ評価は数字に意味がない）。 */
const HUGE_LOSS = 2500;

export type ReviewMoveRow = { ply: number; usi: string; label: string; sfen_after: string };
export type ReviewCoachRow = { ply: number; loss: number | null; kind: string | null; text: string | null; best_usi: string | null; best_label: string | null };

export type ReviewMoment = {
  ply: number;
  /** この手を指した側（盤の向きに使う）。 */
  side: Side;
  loss: number;
  why: "missed_mate" | "hung" | null;
  played: { usi: string; label: string };
  best: { usi: string; label: string } | null;
  /** 指す前の局面と、その直前の手（盤の印）。 */
  sfen_before: string;
  last_before: { usi: string; label: string } | null;
  sfen_played: string;
  /** 良かった手を指したあとの局面。手が当てられなければ null。 */
  sfen_best: string | null;
  /** 帯に出す一言（指した手を見ているとき / 良かった手を見ているとき）。 */
  text_played: string;
  text_best: string | null;
};

const pawns = (cp: number) => (cp / 100).toFixed(1);

function lossText(loss: number, why: ReviewMoment["why"]): string {
  if (why === "missed_mate") return "詰みを逃した";
  if (loss >= HUGE_LOSS) return "大損";
  return `−${pawns(loss)}`;
}

/** 自分の手の記録 → 盤で見せる場面（損の大きい順に REVIEW_BOARD_MAX まで、手の順）。 */
export function reviewMoments(moves: ReviewMoveRow[], rows: ReviewCoachRow[], max = REVIEW_BOARD_MAX): ReviewMoment[] {
  const byPly = new Map(moves.map((m) => [m.ply, m]));
  const picked = rows
    .filter((r) => r.loss != null && r.loss >= REVIEW_MIN_LOSS && !!r.best_usi && byPly.get(r.ply)?.usi !== r.best_usi)
    .sort((a, b) => (b.loss as number) - (a.loss as number) || a.ply - b.ply)
    .slice(0, max)
    .sort((a, b) => a.ply - b.ply);
  const out: ReviewMoment[] = [];
  for (const r of picked) {
    const m = byPly.get(r.ply);
    if (!m) continue;
    const prev = byPly.get(r.ply - 1);
    const sfenBefore = r.ply === 1 ? INITIAL_SFEN : prev?.sfen_after;
    if (!sfenBefore) continue;
    const loss = Math.min(3000, Number(r.loss));
    // kind: ビーグル戦は対局中のコーチの判定（タダの駒は blunder＋文）、人どうしは感想戦が付ける hung。
    const why: ReviewMoment["why"] =
      r.kind === "missed_mate" ? "missed_mate" : r.kind === "hung" || (r.kind === "blunder" && !!r.text?.includes("タダ")) ? "hung" : null;
    const bestAfter = r.best_usi ? moveFacts(sfenBefore, r.best_usi) : null;
    const best = r.best_usi && r.best_label && bestAfter ? { usi: r.best_usi, label: r.best_label } : null;
    const reason = why === "missed_mate" ? "ここは詰みがあったわん。" : why === "hung" ? "駒をタダで取られる形になったわん。" : "";
    out.push({
      ply: r.ply,
      side: sideToMove(r.ply - 1),
      loss,
      why,
      played: { usi: m.usi, label: m.label },
      best,
      sfen_before: sfenBefore,
      last_before: prev ? { usi: prev.usi, label: prev.label } : null,
      sfen_played: m.sfen_after,
      sfen_best: bestAfter?.afterSfen ?? null,
      text_played: `📍 ${r.ply}手目 ${m.label}（${lossText(loss, why)}）。${reason}${best ? `「良かった手」で${best.label}を見てみよう` : ""}`,
      text_best: best ? `💡 ${r.ply}手目は ${best.label} が良かったわん（指したのは ${m.label}）` : null,
    });
  }
  return out;
}

/** 場面がないときの一言。rows = 自分の手の記録のうち、損が読めた数（読めなかった行は数えない）。 */
export function reviewSummary(moments: number, rows: number, pending: boolean): string {
  if (pending) return "振り返りを作っているところだわん。少し待ってから開き直してね";
  if (rows === 0) return "この対局には振り返りの記録がないわん（短い対局や、コーチより前の対局は振り返らないわん）";
  if (moments === 0) return "大きなミスはなかったわん 👍 この調子！";
  return `分かれ目は ${moments} か所だわん。「次の場面」で順に見よう`;
}
