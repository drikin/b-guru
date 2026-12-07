/**
 * ☗ ビーグルの頭の新しい道具（lib/shogi-engine.ts）。
 *  - analyze: 詰みを見つける・ただで取られる手は悪く出る・multiPv の並び・読み筋が合法・指定の手だけ読む
 *  - level（1〜10）: 範囲・時間の上限・見落とし
 *  - 置換表の鍵（Zobrist）が差分で正しく保たれる・評価が先後で対称
 */
import { describe, it, expect } from "vitest";
import { Position } from "tsshogi";
import { INITIAL_SFEN, legalUsi, legalMovesOf } from "../shogi-rules";
import { analyze, beagleSearch, levelConfig, BEAGLE_LEVELS, MATE_BOUND, Pos, parseUsi, clearEngineCache } from "../shogi-engine";

const HANG = "lnsgkgsnl/1r5b1/ppppppppp/9/7R1/9/PPPPPPPP1/1B7/LNSGKGSNL b - 1";
/** 後手玉 2a・香 1a、先手の歩 3c、持ち駒の金銀: 3 手詰め（1 手では詰まない）。 */
const MATE3 = "7kl/9/6P2/9/9/9/9/9/K8 b GS 1";
const MID = "l2gk2nl/1r1s2g2/p1np1pspp/2p1p1p2/1p5P1/2PPP1P2/PPSG1P2P/2G1K2R1/LN6L b BNPbsp 1";

function rng(seed: number) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return ((x >>> 0) % 1_000_000) / 1_000_000;
  };
}

/** 盤を 180 度回して先後を入れ替えた SFEN（評価の対称を見る）。 */
function flip(sfen: string): string {
  const [b, side, hand] = sfen.split(" ");
  const swap = (ch: string) => (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase());
  const rows = b.split("/").reverse().map((row) => {
    const cells: string[] = [];
    let promo = false;
    for (const ch of row) {
      if (ch === "+") {
        promo = true;
        continue;
      }
      if (/[1-9]/.test(ch)) for (let i = 0; i < +ch; i++) cells.push("1");
      else cells.push((promo ? "+" : "") + swap(ch));
      promo = false;
    }
    return cells.reverse().join("").replace(/1+/g, (m) => String(m.length));
  });
  const h = hand === "-" ? "-" : hand.replace(/[A-Za-z]/g, swap);
  return `${rows.join("/")} ${side === "b" ? "w" : "b"} ${h} 1`;
}

describe("analyze", () => {
  it("1 手詰め・3 手詰めを見つける（詰みの手数と読み筋）", () => {
    const a1 = analyze("4k4/9/4P4/9/9/9/9/9/4K4 b G 1", { timeMs: 500 });
    expect(a1.lines[0].usi).toBe("G*5b");
    expect(a1.lines[0].mate).toBe(1);
    expect(a1.lines[0].score).toBeGreaterThanOrEqual(MATE_BOUND);

    const a3 = analyze(MATE3, { timeMs: 1500, multiPv: 3 });
    expect(a3.lines[0].mate).toBe(3);
    expect(a3.lines[0].pv.length).toBe(3);
    // 読み筋は合法で、最後に詰む
    const pos = Position.newBySFEN(MATE3)!;
    for (const u of a3.lines[0].pv) {
      expect(legalUsi(pos.sfen)).toContain(u);
      pos.doMove(pos.createMoveByUSI(u)!);
    }
    expect(legalUsi(pos.sfen)).toEqual([]);
    // 指す側（beagleSearch）も詰ます手を選ぶ
    const mating = new Set(a3.lines.filter((l) => l.mate === 3).map((l) => l.usi));
    for (let i = 0; i < 3; i++) {
      const r = beagleSearch(MATE3, { timeMs: 800 });
      expect(r.score).toBeGreaterThanOrEqual(MATE_BOUND);
      expect(mating.has(r.usi!)).toBe(true);
    }
  });

  it("詰まされる側は負の詰み（mate < 0）", () => {
    // 3 手詰めの 1 手目（S*3b）を指された後手: どう逃げても 2 手で詰む
    const pos = Position.newBySFEN(MATE3)!;
    pos.doMove(pos.createMoveByUSI("S*3b")!);
    const a = analyze(pos.sfen, { timeMs: 500, multiPv: 2 });
    expect(a.legalCount).toBeGreaterThan(0);
    for (const l of a.lines) {
      expect(l.mate).toBe(-2);
      expect(l.score).toBeLessThanOrEqual(-MATE_BOUND);
    }
  });

  it("ただで駒を取られる手は悪く出る（指定の手の評価）", () => {
    const best = analyze(HANG, { timeMs: 800 });
    expect(best.lines[0].usi).not.toBe("2e2d");
    const bad = analyze(HANG, { timeMs: 800, onlyMoves: ["2e2d"] });
    expect(bad.lines).toHaveLength(1);
    expect(bad.lines[0].usi).toBe("2e2d");
    expect(bad.lines[0].pv[1]).toBe("2c2d"); // 取られる
    expect(best.lines[0].score - bad.lines[0].score).toBeGreaterThan(500);
  });

  it("multiPv: 点の高い順・別々の手・読み筋は合法", () => {
    const a = analyze(MID, { timeMs: 1200, multiPv: 4 });
    expect(a.lines).toHaveLength(4);
    expect(a.depth).toBeGreaterThanOrEqual(3);
    expect(new Set(a.lines.map((l) => l.usi)).size).toBe(4);
    for (let i = 1; i < a.lines.length; i++) expect(a.lines[i - 1].score).toBeGreaterThanOrEqual(a.lines[i].score);
    for (const l of a.lines) {
      expect(l.pv[0]).toBe(l.usi);
      const pos = Position.newBySFEN(MID)!;
      for (const u of l.pv) {
        expect(legalUsi(pos.sfen), `${l.pv.join(" ")}`).toContain(u);
        pos.doMove(pos.createMoveByUSI(u)!);
      }
    }
    // 1 本目は multiPv = 1 の最善と同じくらいの点
    const one = analyze(MID, { timeMs: 1200 });
    expect(Math.abs(one.lines[0].score - a.lines[0].score)).toBeLessThan(250);
  });

  it("onlyMoves: 合法でない手は invalid に、時間の上限を守る、合法手なしは空", () => {
    const a = analyze(INITIAL_SFEN, { timeMs: 300, onlyMoves: ["7g7f", "2g2f", "5a5b", "zz"] });
    expect(a.lines.map((l) => l.usi).sort()).toEqual(["2g2f", "7g7f"]);
    expect(a.invalid).toEqual(["5a5b", "zz"]);
    expect(a.ms).toBeLessThan(300 + 150);
    const mated = analyze("8k/9/9/9/9/9/9/gg7/K8 b - 1", { timeMs: 100 });
    expect(mated.lines).toEqual([]);
    expect(mated.legalCount).toBe(0);
  });
});

describe("level", () => {
  it("範囲は 1〜10（外は丸める）、上がるほど深く・乱れが小さい", () => {
    expect(levelConfig(0).level).toBe(1);
    expect(levelConfig(11).level).toBe(10);
    expect(levelConfig(Number.NaN).level).toBe(10);
    expect(levelConfig(4.6).level).toBe(5);
    for (let i = 1; i < BEAGLE_LEVELS.length; i++) {
      expect(BEAGLE_LEVELS[i].depth).toBeGreaterThanOrEqual(BEAGLE_LEVELS[i - 1].depth);
      expect(BEAGLE_LEVELS[i].noise).toBeLessThanOrEqual(BEAGLE_LEVELS[i - 1].noise);
      expect(BEAGLE_LEVELS[i].blunder).toBeLessThanOrEqual(BEAGLE_LEVELS[i - 1].blunder);
    }
    expect(BEAGLE_LEVELS[9].blunder).toBe(0);
  });

  it("どの段階でも合法手を返し、時間の上限を守る", () => {
    for (let level = 1; level <= 10; level++) {
      const t0 = Date.now();
      const r = beagleSearch(MID, { timeMs: 400, level });
      expect(legalUsi(MID)).toContain(r.usi);
      expect(Date.now() - t0).toBeLessThan(Math.min(400, BEAGLE_LEVELS[level - 1].timeCap) + 150);
      expect(r.depth).toBeLessThanOrEqual(BEAGLE_LEVELS[level - 1].depth);
    }
  });

  it("level 1 はときどき読みを捨てる（見落とし）、level 10 はしない", () => {
    let blunders = 0;
    const r = rng(5);
    for (let i = 0; i < 40; i++) if (beagleSearch(MID, { timeMs: 100, level: 1, rand: r }).blunder) blunders++;
    expect(blunders).toBeGreaterThan(3);
    expect(blunders).toBeLessThan(30);
    for (let i = 0; i < 5; i++) expect(beagleSearch(MID, { timeMs: 100, level: 10 }).blunder).toBeFalsy();
  });

  it("level 10 はただの駒を取り、ただで取られる手を指さない", () => {
    const free = "lnsgkgsnl/9/ppppppppp/9/9/2P6/PP1PPPPPP/1B5r1/LNSGKGSNL b - 1";
    expect(beagleSearch(free, { timeMs: 500, level: 10 }).usi?.slice(2, 4)).toBe("2h");
    for (let i = 0; i < 3; i++) expect(beagleSearch(HANG, { timeMs: 500, level: 10 }).usi).not.toBe("2e2d");
  });
});

describe("局面の鍵と評価", () => {
  it("差分で保つ Zobrist の鍵が、作り直した鍵と一致する（ランダムな対局）", () => {
    const r = rng(17);
    for (let g = 0; g < 6; g++) {
      const ts = Position.newBySFEN(INITIAL_SFEN)!;
      const pos = Pos.fromSfen(INITIAL_SFEN)!;
      for (let i = 0; i < 80; i++) {
        const ms = legalMovesOf(ts);
        if (!ms.length) break;
        const caps = ms.filter((m) => ts.board.at(m.to));
        const pick = caps.length && r() < 0.6 ? caps[Math.floor(r() * caps.length)] : ms[Math.floor(r() * ms.length)];
        ts.doMove(pick);
        pos.make(parseUsi(pick.usi));
        const fresh = Pos.fromSfen(ts.sfen)!;
        expect([pos.keyLo, pos.keyHi]).toEqual([fresh.keyLo, fresh.keyHi]);
        expect(pos.evaluate()).toBe(fresh.evaluate());
      }
    }
  });

  it("評価は先後で対称（盤を回して手番を入れ替えると同じ点）", () => {
    const sfens = [INITIAL_SFEN, MID, HANG, MATE3, "ln1g3nl/1r2gk1s1/p1sppp1pp/2p3p2/1p5P1/2P1P1P2/PPSP1PN1P/2G2S1R1/LN2KG2L b Bb 1"];
    for (const s of sfens) {
      expect(Pos.fromSfen(flip(s))!.evaluate(), s).toBe(Pos.fromSfen(s)!.evaluate());
    }
  });

  it("置換表を空にしても同じ手（乱れなし）を読む", () => {
    clearEngineCache();
    const a = analyze(MID, { timeMs: 2000, maxDepth: 4 });
    clearEngineCache();
    const b = analyze(MID, { timeMs: 2000, maxDepth: 4 });
    expect(a.depth).toBe(4);
    expect(b.lines[0].usi).toBe(a.lines[0].usi);
    expect(b.lines[0].score).toBe(a.lines[0].score);
  });
});
