import { describe, expect, it } from "vitest";
import { INITIAL_SFEN } from "../shogi-rules";
import { moveFacts } from "../shogi-commentary-core";
import { reviewMoments, reviewSummary, REVIEW_BOARD_MAX, type ReviewCoachRow, type ReviewMoveRow } from "./review-board";

/** USI の並び → 指し手の行（局面つき）。 */
function game(usis: string[]): ReviewMoveRow[] {
  let sfen = INITIAL_SFEN;
  return usis.map((usi, i) => {
    const f = moveFacts(sfen, usi);
    if (!f) throw new Error(`illegal ${usi}`);
    sfen = f.afterSfen;
    return { ply: i + 1, usi, label: `#${usi}`, sfen_after: sfen };
  });
}
const row = (o: Partial<ReviewCoachRow> & { ply: number }): ReviewCoachRow => ({ loss: 0, kind: null, text: null, best_usi: null, best_label: null, ...o });

const MOVES = game(["7g7f", "3c3d", "8h2b+", "3a2b", "2g2f", "8c8d", "2f2e", "8d8e", "6i7h", "4a3b"]);

describe("🔍 盤で振り返り", () => {
  it("損の大きい自分の手だけを、手の順に。3 つの局面と一言", () => {
    const ms = reviewMoments(MOVES, [
      row({ ply: 1, loss: 20, best_usi: "2g2f", best_label: "☗2六歩" }),
      row({ ply: 3, loss: 400, best_usi: "2g2f", best_label: "☗2六歩" }),
      row({ ply: 5, loss: 900, kind: "blunder", text: "飛車をタダで取られる", best_usi: "7i6h", best_label: "☗6八銀" }),
    ]);
    expect(ms.map((m) => m.ply)).toEqual([3, 5]);
    const m = ms[0];
    expect(m.side).toBe("black");
    expect(m.played).toEqual({ usi: "8h2b+", label: "#8h2b+" });
    expect(m.best).toEqual({ usi: "2g2f", label: "☗2六歩" });
    expect(m.sfen_before).toBe(MOVES[1].sfen_after);
    expect(m.last_before).toEqual({ usi: "3c3d", label: "#3c3d" });
    expect(m.sfen_played).toBe(MOVES[2].sfen_after);
    expect(m.sfen_best).toBe(moveFacts(MOVES[1].sfen_after, "2g2f")!.afterSfen);
    expect(m.text_played).toContain("3手目 #8h2b+（−4.0）");
    expect(m.text_best).toContain("☗2六歩 が良かった");
    expect(ms[1].why).toBe("hung");
    expect(ms[1].text_played).toContain("タダで取られる形");
  });

  it("最善を指した手・損の小さい手・最善手のない記録は出さない", () => {
    const ms = reviewMoments(MOVES, [
      row({ ply: 1, loss: 500, best_usi: "7g7f", best_label: "☗7六歩" }),
      row({ ply: 3, loss: 199, best_usi: "2g2f", best_label: "☗2六歩" }),
      row({ ply: 5, loss: 800, best_usi: null }),
      row({ ply: 7, loss: null, best_usi: "6i7h" }),
    ]);
    expect(ms).toEqual([]);
  });

  it("1 手目は初期局面から。詰み逃しと大損の言い方", () => {
    const ms = reviewMoments(MOVES, [
      row({ ply: 1, loss: 3000, kind: "missed_mate", best_usi: "2g2f", best_label: "☗2六歩" }),
      row({ ply: 9, loss: 2800, best_usi: "2e2d", best_label: "☗2四歩" }),
    ]);
    expect(ms[0].sfen_before).toBe(INITIAL_SFEN);
    expect(ms[0].last_before).toBeNull();
    expect(ms[0].text_played).toContain("詰みを逃した");
    expect(ms[1].text_played).toContain("大損");
  });

  it("人どうしの対局の記録（kind = hung）もタダで取られる形と言う。前の手がなければ出さない", () => {
    const ms = reviewMoments(MOVES, [row({ ply: 5, loss: 600, kind: "hung", best_usi: "7i6h", best_label: "☗6八銀" })]);
    expect(ms[0].why).toBe("hung");
    expect(reviewMoments(MOVES.filter((m) => m.ply !== 4), [row({ ply: 5, loss: 600, best_usi: "7i6h", best_label: "☗6八銀" })])).toEqual([]);
  });

  it("当てられない最善手は良かった手の局面なし", () => {
    const ms = reviewMoments(MOVES, [row({ ply: 3, loss: 400, best_usi: "5a5b", best_label: "☗5二玉" })]);
    expect(ms[0].best).toBeNull();
    expect(ms[0].sfen_best).toBeNull();
    expect(ms[0].text_best).toBeNull();
  });

  it(`場面は ${REVIEW_BOARD_MAX} つまで（損の大きい順に選ぶ）`, () => {
    const rows = [1, 3, 5, 7, 9].map((ply, i) => row({ ply, loss: 300 + i * 100, best_usi: "x", best_label: "x" }));
    rows.push(row({ ply: 2, loss: 250, best_usi: "x", best_label: "x" }));
    const ms = reviewMoments(MOVES, rows);
    expect(ms.map((m) => m.ply)).toEqual([1, 3, 5, 7, 9]);
  });

  it("場面がないときの一言", () => {
    expect(reviewSummary(0, 0, true)).toContain("作っている");
    expect(reviewSummary(0, 0, false)).toContain("記録がない");
    expect(reviewSummary(0, 12, false)).toContain("大きなミスはなかった");
    expect(reviewSummary(2, 12, false)).toContain("2 か所");
  });
});
