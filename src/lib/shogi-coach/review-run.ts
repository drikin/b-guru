/* ☗ 🔍 盤で振り返り — GET games/{id}/review。終わった対局の、自分の分かれ目の場面（本人だけ）。
 *   コーチの記録（shogi_coach_moves）を読むだけで、ここでは読み直さない。 */
import { pool } from "../db";
import { beagleSide, loadGame, playerSide, ShogiError, type Actor } from "../shogi";
import { REVIEW_MAX_POSITIONS, REVIEW_MIN_PLY } from "../shogi-commentary";
import { reviewMoments, reviewSummary, type ReviewCoachRow, type ReviewMoment, type ReviewMoveRow } from "./review-board";
import { sideToMove, type Side } from "../shogi-rules";

/** 終局からこの時間までは「まだ作っている」とみなす（人どうしの対局は終局後に全部の局面を読む）。 */
const PENDING_MS = 30 * 60_000;

export type GameReviewDto = { game_id: number; side: Side; moments: ReviewMoment[]; summary: string; pending: boolean };

export async function gameReview(actor: Actor, id: number): Promise<GameReviewDto> {
  const r = await loadGame(id);
  if (!r) throw new ShogiError(404, "not_found", "見つかりません");
  const side = playerSide(r, actor.userId);
  if (!side) throw new ShogiError(403, "forbidden", "対局した人だけ振り返れます");
  if (r.status !== "ended") throw new ShogiError(409, "not_ended", "振り返りは対局が終わってから使えます");

  const [mv, rows] = await Promise.all([
    pool.query(`SELECT ply, usi, label, sfen_after FROM shogi_moves WHERE game_id = $1 ORDER BY ply`, [id]),
    pool.query(`SELECT ply, loss, kind, text, best_usi, best_label FROM shogi_coach_moves WHERE game_id = $1 AND uid = $2`, [id, actor.userId]),
  ]);
  const coachRows = rows.rows.map((x) => ({ ...x, loss: x.loss == null ? null : Number(x.loss) })) as ReviewCoachRow[];
  const moves = mv.rows as ReviewMoveRow[];
  const moments = reviewMoments(moves, coachRows);
  // 人どうしの対局は終局後の感想戦が自分の手を全部記録する（1 手ずつ入る）。揃うまでは「作っているところ」。
  // ビーグル戦は対局中に入るので待たない。感想戦が走らなかった対局は 30 分で「記録がない」に変わる。
  const endedAt = r.ended_at ? new Date(r.ended_at).getTime() : 0;
  // 感想戦が読むのは最初の REVIEW_MAX_POSITIONS 局面まで（それより後の手には記録が付かない）
  const mine = moves.filter((m) => m.ply <= REVIEW_MAX_POSITIONS && playerSide({ ...r, ply: m.ply - 1 }, actor.userId) === sideToMove(m.ply - 1)).length;
  const pending =
    !beagleSide(r) &&
    r.end_reason !== "aborted" &&
    r.ply >= REVIEW_MIN_PLY &&
    coachRows.length < mine &&
    Date.now() - endedAt < PENDING_MS;
  const read = coachRows.filter((x) => x.loss != null).length;
  return { game_id: id, side, moments, summary: reviewSummary(moments.length, read, pending), pending };
}
