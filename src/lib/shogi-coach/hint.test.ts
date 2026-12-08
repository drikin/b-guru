import { describe, it, expect } from "vitest";
import { hintFor, ideaHint, pieceHint, moveHint, passSfen, type HintFacts } from "./hint";
import { INITIAL_SFEN } from "../shogi-rules";

function sfenOf(pieces: Record<number, string>, turn: "b" | "w" = "b", hands = "-"): string {
  const rows: string[] = [];
  for (let rank = 1; rank <= 9; rank++) {
    let row = "";
    let empty = 0;
    for (let file = 9; file >= 1; file--) {
      const p = pieces[file * 10 + rank];
      if (!p) { empty++; continue; }
      if (empty) { row += empty; empty = 0; }
      row += p;
    }
    if (empty) row += empty;
    rows.push(row);
  }
  return `${rows.join("/")} ${turn} ${hands} 1`;
}

const f = (o: Partial<HintFacts>): HintFacts => ({
  sfen: INITIAL_SFEN, side: "black", ply: 0, bestUsi: "7g7f", bestLabel: "☗7六歩", mate: null, threatUsi: null, ...o,
});

describe("ヒント", () => {
  it("詰みがあれば最初にそれを言う（手は言わない）", () => {
    const t = ideaHint(f({ mate: 3, bestLabel: "☗5二金" }));
    expect(t).toContain("詰み");
    expect(t).not.toContain("5二");
    expect(moveHint(f({ mate: 3, bestLabel: "☗5二金" }))).toContain("☗5二金");
  });

  it("狙われている駒を名指し（歩は言わない）", () => {
    const s = sfenOf({ 59: "K", 51: "k", 24: "R", 23: "s" });
    expect(ideaHint(f({ sfen: s, bestUsi: "2d2h", threatUsi: "2c2d" }))).toContain("2四の飛車が狙われている");
    const p = sfenOf({ 59: "K", 51: "k", 24: "P", 23: "s" });
    expect(ideaHint(f({ sfen: p, bestUsi: "5i4h", threatUsi: "2c2d" }))).not.toContain("狙われている");
  });

  it("タダで取れる駒・持ち駒・囲い", () => {
    const s = sfenOf({ 59: "K", 51: "k", 28: "R", 24: "b" });
    expect(ideaHint(f({ sfen: s, ply: 50, bestUsi: "2h2d" }))).toContain("角をタダで取れる");
    const d = sfenOf({ 59: "K", 51: "k" }, "b", "G");
    expect(ideaHint(f({ sfen: d, ply: 50, bestUsi: "G*5b" }))).toContain("持ち駒");
    expect(ideaHint(f({ ply: 2 }))).toContain("玉");
  });

  it("2 回目は動かす駒、3 回目は指す手", () => {
    expect(pieceHint(f({}))).toContain("7七の歩");
    expect(pieceHint(f({ sfen: sfenOf({ 59: "K", 51: "k" }, "b", "G"), bestUsi: "G*5b" }))).toContain("持ち駒の金");
    expect(hintFor(3, f({}))).toContain("☗7六歩");
    expect(hintFor(9, f({}))).toContain("☗7六歩");
  });

  it("どれも帯に収まる", () => {
    for (let t = 1; t <= 3; t++) expect([...hintFor(t, f({}))].length).toBeLessThanOrEqual(64);
  });

  it("相手の番にする", () => {
    expect(passSfen(INITIAL_SFEN).split(" ")[1]).toBe("w");
  });
});

import { buildReview, type ReviewMove } from "./review";

describe("感想戦", () => {
  const mv = (o: Partial<ReviewMove>): ReviewMove => ({ ply: 1, label: "☗7六歩", loss: 0, bestLabel: null, best: false, opponentLossBefore: null, hung: false, missedMate: false, ...o });
  const base = { side: "black" as const, opponentName: "ねこ", result: "white" as const, endReason: "resign", plies: 61, strategy: null, castle: null, level: null };

  it("損の大きい手を 3 つまで、手数の順に。直し方と次の一言", () => {
    const t = buildReview({ ...base, moves: [
      mv({ ply: 11, label: "☗4五歩", loss: 250, bestLabel: "☗3八銀" }),
      mv({ ply: 21, label: "☗2四飛", loss: 900, bestLabel: "☗2八飛", hung: true }),
      mv({ ply: 31, label: "☗5五角", loss: 300 }),
      mv({ ply: 41, label: "☗1一角成", loss: 210 }),
      mv({ ply: 51, label: "☗9九香", loss: 100 }),
    ] })!;
    expect(t).toContain("ねこさんと 61 手で負け");
    const pins = t.split("\n").filter((l) => l.startsWith("📍"));
    expect(pins.map((l) => l.split(" ")[1])).toEqual(["11手目", "21手目", "31手目"]);
    expect(t).toContain("☗2四飛（駒をタダで取られる形） → ☗2八飛が良かった（−9.0）");
    expect(t).toContain("タダで取られないか");
    expect(t).toContain("🔍 対局の画面の「振り返り」");
  });

  it("とがめた手・戦法・囲い・段階", () => {
    const t = buildReview({ ...base, result: "black", strategy: "四間飛車", castle: "美濃囲い", level: { before: 3, after: 5 },
      moves: [mv({ ply: 25, label: "☗3三角成", best: true, opponentLossBefore: 600 })] })!;
    expect(t).toContain("戦法: 四間飛車 ／ 囲い: 美濃囲い");
    expect(t).toContain("25手目 ☗3三角成");
    expect(t).toContain("3 → 5 に上がった");
    expect(t).toContain("大きなミスなし");
    expect(t).not.toContain("🔍");
  });

  it("言うことがなければ送らない", () => {
    expect(buildReview({ ...base, moves: [mv({ loss: 50 })] })).toBeNull();
  });
});
