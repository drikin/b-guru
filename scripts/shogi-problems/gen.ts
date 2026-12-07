/* ☗ 練習問題を作る（scripts/shogi-problems.mjs から束ねて worker で動かす。本番では使わない）。
 * ビーグルどうしの自己対局（段階をいろいろに混ぜて、ミスの出る対局にする）の局面から:
 *  - 詰将棋: 手番側が 1・3・5・7 手で詰ませられ、初手がひとつだけの局面（王手の連続、玉方は最善の抵抗）。
 *  - 手筋: 互角に近い局面から相手がミスした直後で、最善手だけが大きく得をする局面（2 番目の手と 350 点以上の差）。 */
import { Pos, analyze, beagleSearch, MATE_BOUND, parseUsi } from "../../src/lib/shogi-engine";
import { mateFirstMoves, mateLength, sfenOf, tsumeStep, TsumeBudget } from "../../src/lib/shogi-coach/tsume";

export type GenProblem =
  | { kind: "tsume"; sfen: string; n: number; answer: string; line: string[] }
  | { kind: "tesuji"; sfen: string; answer: string; score: number; gap: number; line: string[] };

const OPENINGS = [
  ["7g7f", "3c3d"], ["2g2f", "8c8d"], ["7g7f", "8c8d"], ["2g2f", "3c3d"], ["5g5f", "3c3d"], ["6g6f", "3c3d"],
  ["7g7f", "4c4d"], ["2g2f", "4c4d"], ["7g7f", "5c5d"], ["3g3f", "8c8d"], ["1g1f", "3c3d"], ["9g9f", "8c8d"],
];
const INITIAL = "lnsgkgsnl/1r5b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL b - 1";

function tsumeLine(sfen: string, n: number, first: string): string[] | null {
  const line: string[] = [];
  let s = sfen;
  let left = n;
  let mv = first;
  for (;;) {
    const st = tsumeStep(s, mv, left, 300_000);
    if (!st.ok) return null;
    line.push(mv);
    if (st.mated) return line;
    line.push(st.reply);
    s = st.sfenReply;
    left = st.left;
    const next = mateFirstMoves(s, left, 300_000);
    if (next.length === 0) return null;
    mv = next[0];
  }
}

export function playGame(seed: number, emit: (p: GenProblem) => void, rand: () => number): void {
  const pos = Pos.fromSfen(INITIAL)!;
  const opening = OPENINGS[seed % OPENINGS.length];
  for (const u of opening) pos.make(parseUsi(u));
  // 先手・後手それぞれの段階（2〜8）。弱い側がミスをして、強い側に手筋・詰みが生まれる。
  const lv = [2 + Math.floor(rand() * 7), 2 + Math.floor(rand() * 7)];
  let prevBest: number | null = null; // 1 手前の局面の最善（その時の手番側から）
  let lastTsumePly = -99;
  const seenN = new Set<number>();
  for (let ply = opening.length; ply < 220; ply++) {
    const sfen = sfenOf(pos);
    if (pos.legalMoves(false).length === 0) return;
    let foundTsume = false;
    if (ply >= 24 && ply - lastTsumePly > 6) {
      try {
        const n = mateLength(sfen, 7, 300_000);
        if (n != null && !seenN.has(n)) {
          const firsts = mateFirstMoves(sfen, n, 300_000);
          if (firsts.length === 1) {
            const line = tsumeLine(sfen, n, firsts[0]);
            if (line) {
              emit({ kind: "tsume", sfen, n, answer: firsts[0], line });
              seenN.add(n);
              lastTsumePly = ply;
              foundTsume = true;
            }
          }
        }
      } catch (e) {
        if (!(e instanceof TsumeBudget)) throw e;
      }
    }
    let best: number | null = null;
    if (ply >= 16 && !foundTsume) {
      const a = analyze(sfen, { timeMs: 1500, maxDepth: 5, multiPv: 2 });
      const l0 = a.lines[0];
      const l1 = a.lines[1];
      if (l0) {
        best = l0.score;
        const gap = l1 ? l0.score - l1.score : 9999;
        // 王手から逃げるだけの局面・指せる手がほとんどない局面は手筋にしない
        const free = !pos.inCheck(pos.side) && pos.legalMoves(false).length >= 15;
        if (free && prevBest != null && Math.abs(prevBest) <= 250 && l0.score >= 400 && l0.score < MATE_BOUND && gap >= 350 && !a.timedOut) {
          emit({ kind: "tesuji", sfen, answer: l0.usi, score: l0.score, gap: Math.min(gap, 9999), line: l0.pv.slice(0, 5) });
        }
      }
    }
    prevBest = best;
    const side = pos.side;
    const r = beagleSearch(sfen, { timeMs: 400, level: lv[side], rand });
    if (!r.usi) return;
    pos.make(parseUsi(r.usi));
    if (pos.repeated()) return;
  }
}
