import { describe, expect, it } from "vitest";
import { allProblems, pickProblem, problemId, puzzleHint, puzzleTier, tierFromLevel, tierOf, type Problem, type ProblemRaw } from "./puzzles";
import { mateFirstMoves, mateLength } from "./tsume";
import { legalUsi } from "../shogi-rules";

const mk = (p: ProblemRaw): Problem => ({ ...p, id: problemId(p.sfen), tier: tierOf(p) }) as Problem;

describe("練習問題（純関数）", () => {
  it("tier: 手数と差で決まる", () => {
    expect(tierOf({ kind: "tsume", sfen: "", n: 1, answer: "", line: [] })).toBe(1);
    expect(tierOf({ kind: "tsume", sfen: "", n: 7, answer: "", line: [] })).toBe(4);
    expect(tierOf({ kind: "tesuji", sfen: "", answer: "", score: 900, gap: 900, line: [] })).toBe(2);
    expect(tierOf({ kind: "tesuji", sfen: "", answer: "", score: 400, gap: 360, line: [] })).toBe(4);
    expect([1, 3, 4, 5, 6, 7, 8, 10].map(tierFromLevel)).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
  });

  it("続けて解けたら上がり、続けてつまずいたら下がる", () => {
    const ok = { tier: 2, solved: true, clean: true, gaveUp: false };
    const bad = { tier: 2, solved: false, clean: false, gaveUp: true };
    expect(puzzleTier(4, [])).toBe(2);
    expect(puzzleTier(4, [ok, ok])).toBe(2);
    expect(puzzleTier(4, [ok, ok, ok])).toBe(3);
    expect(puzzleTier(4, [bad, bad])).toBe(1);
    // 下の tier の問題を解いても上がらない
    expect(puzzleTier(6, [ok, ok, ok])).toBe(3);
    expect(puzzleTier(1, [bad, bad, bad, bad])).toBe(1);
  });

  it("まだ開いていない → 解いていない → どれでも、tier に無ければ近い tier", () => {
    const a = mk({ kind: "tsume", sfen: "4k4/9/4P4/9/9/9/9/9/K8 b G 1", n: 1, answer: "G*5b", line: ["G*5b"] });
    const b = mk({ kind: "tsume", sfen: "4k4/9/4P4/9/9/9/9/9/1K7 b G 1", n: 1, answer: "G*5b", line: ["G*5b"] });
    const list = [a, b];
    expect(pickProblem(1, { solved: new Set(), seen: new Set([a.id]) }, () => 0, list)?.id).toBe(b.id);
    expect(pickProblem(1, { solved: new Set([a.id]), seen: new Set([a.id, b.id]) }, () => 0, list)?.id).toBe(b.id);
    expect(pickProblem(1, { solved: new Set([a.id, b.id]), seen: new Set([a.id, b.id]) }, () => 0.99, list)?.id).toBe(b.id);
    expect(pickProblem(3, { solved: new Set(), seen: new Set() }, () => 0, list)?.tier).toBe(1);
    expect(pickProblem(1, { solved: new Set(), seen: new Set() }, () => 0, [])).toBeNull();
  });

  it("ヒントは 3 段で詳しく", () => {
    const a = mk({ kind: "tsume", sfen: "4k4/9/4P4/9/9/9/9/9/K8 b G 1", n: 1, answer: "G*5b", line: ["G*5b"] });
    const cur = { sfen: a.sfen, answer: "G*5b", answerLabel: "▲5二金打" };
    expect(puzzleHint(a, 1, cur)).toContain("持ち駒の金");
    expect(puzzleHint(a, 2, cur)).toContain("金");
    expect(puzzleHint(a, 3, cur)).toContain("▲5二金打");
  });

  it("problems.json: 局面は合法・答えは合法手・詰将棋の手数と初手が正しい（先頭の一部を読み直す）", () => {
    const list = allProblems();
    expect(list.length).toBeGreaterThan(50);
    expect(new Set(list.map((p) => p.id)).size).toBe(list.length);
    for (const t of [1, 2, 3, 4]) expect(list.some((p) => p.tier === t)).toBe(true);
    const tsume = list.filter((p) => p.kind === "tsume" && p.n <= 3).slice(0, 12);
    for (const p of tsume) {
      if (p.kind !== "tsume") continue;
      expect(legalUsi(p.sfen)).toContain(p.answer);
      expect(mateLength(p.sfen, p.n)).toBe(p.n);
      expect(mateFirstMoves(p.sfen, p.n)).toEqual([p.answer]);
      expect(p.line.length).toBe(p.n);
      expect(p.line[0]).toBe(p.answer);
    }
    for (const p of list.filter((p) => p.kind === "tesuji").slice(0, 20)) expect(legalUsi(p.sfen)).toContain(p.answer);
  });
});
