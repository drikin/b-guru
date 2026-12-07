import { describe, expect, it } from "vitest";
import { Pos } from "../shogi-engine";
import { INITIAL_SFEN } from "../shogi-rules";
import { mateFirstMoves, mateLength, mateWithin, sfenOf, tsumeStep, TsumeBudget } from "./tsume";

// 5 一玉・5 三歩、持ち駒 金: ▲5二金打 で詰み（1 手詰）
const ONE = "4k4/9/4P4/9/9/9/9/9/K8 b G 1";

describe("詰将棋を解く", () => {
  it("SFEN を書き戻せる", () => {
    expect(sfenOf(Pos.fromSfen(INITIAL_SFEN)!)).toBe(INITIAL_SFEN);
    const s = "l6nl/4g1k2/2+P1p1sp1/p4pp1p/9/P1P1PP2P/3+b2P2/2G1G1K2/L6NL w RBGS2N2Prs3p 1";
    expect(sfenOf(Pos.fromSfen(s)!)).toBe(s);
  });

  it("1 手詰を見つける・答えは 1 つ", () => {
    expect(mateLength(ONE, 5)).toBe(1);
    expect(mateFirstMoves(ONE, 1)).toEqual(["G*5b"]);
    expect(mateWithin(ONE, 1)).toBe(true);
    expect(mateLength(INITIAL_SFEN, 3)).toBeNull();
  });

  it("答え合わせ: 詰み・王手でない・反則・詰まない", () => {
    const ok = tsumeStep(ONE, "G*5b", 1);
    expect(ok).toMatchObject({ ok: true, mated: true });
    expect(tsumeStep(ONE, "G*1i", 1)).toEqual({ ok: false, reason: "not_check" });
    expect(tsumeStep(ONE, "5c5a", 1)).toEqual({ ok: false, reason: "illegal" });
    // 5 二歩成は王手だが逃げられる（2 手では詰まない）
    const r = tsumeStep(ONE, "G*4b", 1);
    expect(r.ok).toBe(false);
  });

  it("3 手詰: 玉方は応手を返し、続きで詰む", () => {
    // 1 一玉・1 三歩、持ち駒 飛 金（▲2一飛 △同玉… など。どれでも 3 手以内に詰めば正解）
    const s = "8k/9/8P/9/9/9/9/9/K8 b RG 1";
    const n = mateLength(s, 5);
    expect(n).not.toBeNull();
    const first = mateFirstMoves(s, n!)[0];
    const step = tsumeStep(s, first, n!);
    expect(step.ok).toBe(true);
    if (step.ok && !step.mated) {
      const next = mateFirstMoves(step.sfenReply, step.left)[0];
      expect(tsumeStep(step.sfenReply, next, step.left)).toMatchObject({ ok: true });
    }
  });

  it("読む数の上限を超えたら投げる", () => {
    expect(() => mateWithin("4k4/9/9/9/9/9/9/9/4K4 b R2B2G2S 1", 9, 50)).toThrow(TsumeBudget);
  });
});
