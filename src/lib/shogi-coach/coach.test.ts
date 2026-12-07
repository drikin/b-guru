import { describe, it, expect } from "vitest";
import { parseSfen, sq, squareName } from "./board";
import { detectCastle } from "./castles";
import { detectStrategy } from "./openings";
import { judgeMove, thresholds, gradeOf, type CoachInput } from "./judge";
import { levelFromAcpl, updateSkill, acplOf } from "./skill";
import { INITIAL_SFEN } from "../shogi-rules";

/** 升（先手の目の 76 など）→ 駒（大文字=先手、小文字=後手、+ は成り）から SFEN を作る。 */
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

const KINGS = { 51: "k" } as Record<number, string>;

describe("board", () => {
  it("初期局面を読める", () => {
    const b = parseSfen(INITIAL_SFEN)!;
    expect(b.at.get(59)).toEqual({ code: "K", side: "black" });
    expect(b.at.get(51)).toEqual({ code: "K", side: "white" });
    expect(b.at.get(28)).toEqual({ code: "R", side: "black" });
    expect(b.at.get(82)).toEqual({ code: "R", side: "white" });
  });
  it("後手の目に回す", () => {
    expect(sq("white", 28)).toBe(82);
    expect(sq("black", 28)).toBe(28);
    expect(squareName(76)).toBe("7六");
  });
});

describe("囲い", () => {
  it("先手の美濃・高美濃・銀冠・穴熊・矢倉・舟囲いを見分ける", () => {
    const cases: [Record<number, string>, string][] = [
      [{ 28: "K", 38: "S", 49: "G", 58: "G" }, "美濃囲い"],
      [{ 28: "K", 38: "S", 49: "G" }, "片美濃"],
      [{ 28: "K", 38: "S", 37: "G", 49: "G" }, "高美濃"],
      [{ 28: "K", 27: "S", 37: "G", 38: "G" }, "銀冠"],
      [{ 99: "K", 98: "L", 88: "S", 79: "G" }, "居飛車穴熊"],
      [{ 88: "K", 78: "G", 77: "S", 67: "G" }, "金矢倉"],
      [{ 78: "K", 69: "G", 58: "G" }, "舟囲い"],
    ];
    for (const [p, name] of cases) expect(detectCastle(parseSfen(sfenOf({ ...KINGS, ...p }))!, "black")?.name).toBe(name);
  });
  it("後手の美濃は回して当てる", () => {
    const b = parseSfen(sfenOf({ 59: "K", 82: "k", 72: "s", 61: "g", 52: "g" }))!;
    expect(detectCastle(b, "white")?.name).toBe("美濃囲い");
    expect(detectCastle(b, "black")).toBeNull();
  });
  it("初期局面は囲いなし", () => {
    expect(detectCastle(parseSfen(INITIAL_SFEN)!, "black")).toBeNull();
  });
});

describe("戦法", () => {
  it("飛車の筋で振り飛車を見分ける", () => {
    expect(detectStrategy(parseSfen(sfenOf({ ...KINGS, 59: "K", 68: "R" }))!, "black")?.name).toBe("四間飛車");
    expect(detectStrategy(parseSfen(sfenOf({ ...KINGS, 59: "K", 78: "R" }))!, "black")?.name).toBe("三間飛車");
    expect(detectStrategy(parseSfen(sfenOf({ ...KINGS, 59: "K", 58: "R" }))!, "black")?.name).toBe("中飛車");
    expect(detectStrategy(parseSfen(sfenOf({ ...KINGS, 59: "K", 88: "R" }))!, "black")?.name).toBe("向かい飛車");
    expect(detectStrategy(parseSfen(INITIAL_SFEN)!, "black")?.name).toBe("居飛車");
  });
  it("後手の四間飛車（4 二飛）", () => {
    expect(detectStrategy(parseSfen(sfenOf({ 59: "K", 51: "k", 42: "r" }))!, "white")?.name).toBe("四間飛車");
  });
  it("横歩取りと角換わり", () => {
    expect(detectStrategy(parseSfen(sfenOf({ ...KINGS, 59: "K", 34: "R" }))!, "black")?.name).toBe("横歩取り");
    expect(detectStrategy(parseSfen(sfenOf({ ...KINGS, 59: "K", 28: "R" }, "b", "Bb"))!, "black")?.name).toBe("角換わり");
  });
});

describe("閾値と評価", () => {
  it("段階が上がるほど小さい損も言う", () => {
    expect(thresholds(1)).toEqual({ blunder: 900, mistake: null });
    expect(thresholds(10).blunder).toBeLessThan(thresholds(5).blunder);
    expect(thresholds(4).mistake).toBe(420);
    expect(gradeOf(1000, 1, false)).toBe("blunder");
    expect(gradeOf(500, 1, false)).toBe("inaccuracy");
    expect(gradeOf(500, 8, false)).toBe("blunder");
    expect(gradeOf(0, 1, true)).toBe("best");
  });
});

describe("judgeMove", () => {
  const base = (over: Partial<CoachInput>): CoachInput => ({
    level: 3, side: "black", ply: 21, sfenBefore: INITIAL_SFEN, sfenAfter: INITIAL_SFEN, moveLabel: "☗7六歩",
    evalBefore: 0, evalAfter: 0, bestLabel: "☗2六歩", bestUsi: "2g2f", playedUsi: "7g7f", replyUsi: null, seen: {}, ...over,
  });

  it("詰みを逃したら最優先で言う", () => {
    const n = judgeMove(base({ evalBefore: 9999, evalAfter: 200, bestLabel: "☗5二金" }));
    expect(n?.kind).toBe("missed_mate");
    expect(n?.text).toContain("☗5二金");
  });

  it("タダで取られる駒を名指しする", () => {
    // 先手の飛車が 2 四、後手の銀が 2 三 → 応手 2三2四 で飛車を取られる
    const after = sfenOf({ 59: "K", 51: "k", 24: "R", 23: "s" }, "w");
    const n = judgeMove(base({ sfenAfter: after, evalBefore: 0, evalAfter: -1000, replyUsi: "2c2d" }));
    expect(n?.kind).toBe("blunder");
    expect(n?.text).toContain("2四の飛車");
  });

  it("入門者には小さな損を言わない", () => {
    expect(judgeMove(base({ level: 1, evalBefore: 0, evalAfter: -300 }))).toBeNull();
    expect(judgeMove(base({ level: 8, evalBefore: 0, evalAfter: -300 }))?.kind).toBe("mistake");
  });

  it("囲いが完成したら褒めて、3 回で言わなくなる", () => {
    const before = sfenOf({ 51: "k", 28: "K", 38: "S", 49: "G", 69: "G" });
    const after = sfenOf({ 51: "k", 28: "K", 38: "S", 49: "G", 58: "G" }, "w");
    const n = judgeMove(base({ sfenBefore: before, sfenAfter: after, moveLabel: "☗5八金" }));
    expect(n?.kind).toBe("castle");
    expect(n?.text).toContain("美濃囲い");
    expect(n?.seenKey).toBe("castle:honmino");
    expect(judgeMove(base({ sfenBefore: before, sfenAfter: after, seen: { "castle:honmino": 3 } }))).toBeNull();
  });

  it("振り飛車にしたら戦法の名前と囲いの方針", () => {
    const before = sfenOf({ 51: "k", 59: "K", 28: "R" });
    const after = sfenOf({ 51: "k", 59: "K", 68: "R" }, "w");
    const n = judgeMove(base({ ply: 5, sfenBefore: before, sfenAfter: after }));
    expect(n?.kind).toBe("strategy");
    expect(n?.text).toContain("四間飛車");
  });

  it("文は帯の長さに収まる", () => {
    const n = judgeMove(base({ evalBefore: 0, evalAfter: -2000, moveLabel: "☗1一角成", bestLabel: "☗9九香" }));
    expect([...(n?.text ?? "")].length).toBeLessThanOrEqual(64);
  });
});

describe("腕前", () => {
  it("ACPL から段階", () => {
    expect(levelFromAcpl(800)).toBe(1);
    expect(levelFromAcpl(300)).toBe(4);
    expect(levelFromAcpl(40)).toBe(10);
  });
  it("1 局で ±1 まで、勝てば +2 まで上がる", () => {
    expect(updateSkill({ level: 3, acplEma: 100, games: 3 }, { acpl: 60, won: true, moves: 60 }).level).toBe(5);
    expect(updateSkill({ level: 1, acplEma: null, games: 0 }, { acpl: 40, won: false, moves: 60 }).level).toBe(2);
    expect(updateSkill({ level: 5, acplEma: 200, games: 5 }, { acpl: 900, won: false, moves: 60 }).level).toBe(4);
    expect(updateSkill({ level: 5, acplEma: 200, games: 5 }, { acpl: 210, won: true, moves: 60 }).level).toBe(6);
    expect(updateSkill({ level: 5, acplEma: 200, games: 5 }, { acpl: 210, won: true, moves: 4 }).level).toBe(5);
  });
  it("ACPL は極端な損を丸める", () => {
    expect(acplOf([0, 100, 99999])).toBe(Math.round(1600 / 3));
    expect(acplOf([])).toBeNull();
  });
});
