/* ☗ 練習問題（詰将棋・手筋）— 純関数。問題は problems.json（scripts/shogi-problems.mjs で作る）。
 *
 * 難しさ（tier）: 1 = 1 手詰、2 = 3 手詰・やさしい手筋、3 = 5 手詰・手筋、4 = 7 手詰・むずかしい手筋。
 * 出す tier はコーチの段階から決め、最近の結果で上げ下げする（続けて解けたら上、続けてつまずいたら下）。 */
import { createHash } from "node:crypto";
import type { Side } from "../shogi-rules";
import { parseSfen, squareName } from "./board";
import RAW from "./problems.json";

export type ProblemRaw =
  | { kind: "tsume"; sfen: string; n: number; answer: string; line: string[] }
  | { kind: "tesuji"; sfen: string; answer: string; score: number; gap: number; line: string[] };

export type Problem = ProblemRaw & { id: string; tier: number };

export const PUZZLE_TIERS = 4;
export const PUZZLE_HINT_TIERS = 3;

export function tierOf(p: ProblemRaw): number {
  if (p.kind === "tsume") return p.n <= 1 ? 1 : p.n <= 3 ? 2 : p.n <= 5 ? 3 : 4;
  return p.gap >= 800 ? 2 : p.gap >= 500 ? 3 : 4;
}

/** 問題の ID: 局面（盤・手番・持ち駒）から作る（作り直しても同じ問題は同じ ID）。 */
export function problemId(sfen: string): string {
  return createHash("sha1").update(sfen.split(" ").slice(0, 3).join(" ")).digest("hex").slice(0, 10);
}

let cache: { list: Problem[]; byId: Map<string, Problem> } | null = null;

export function allProblems(): Problem[] {
  return load().list;
}

export function problemById(id: string): Problem | null {
  return load().byId.get(id) ?? null;
}

function load() {
  if (cache) return cache;
  const list = (RAW as ProblemRaw[]).map((p) => ({ ...p, id: problemId(p.sfen), tier: tierOf(p) }) as Problem);
  cache = { list, byId: new Map(list.map((p) => [p.id, p])) };
  return cache;
}

/** テスト用: 問題を差し替える（null で元に戻す）。 */
export function _setProblems(list: ProblemRaw[] | null): void {
  cache = list ? { list: list.map((p) => ({ ...p, id: problemId(p.sfen), tier: tierOf(p) }) as Problem), byId: new Map() } : null;
  if (cache) for (const p of cache.list) cache.byId.set(p.id, p);
}

export function sideToMoveOf(sfen: string): Side {
  return sfen.split(" ")[1] === "w" ? "white" : "black";
}

/** コーチの段階（1〜10）→ 最初の tier。 */
export function tierFromLevel(level: number): number {
  return level <= 3 ? 1 : level <= 5 ? 2 : level <= 7 ? 3 : 4;
}

export type PuzzleRecord = { tier: number; solved: boolean; clean: boolean; gaveUp: boolean };

/** 出す tier: 段階から始め、最近の結果（古い順）で動かす。その tier 以上をヒントなし・一発で 3 回解くと +1、
 *  2 回つまずく（答えを見た・解けずにやめた）と −1。 */
export function puzzleTier(level: number, recent: PuzzleRecord[]): number {
  let t = tierFromLevel(level);
  let clean = 0;
  let fail = 0;
  for (const r of recent) {
    if (r.solved && r.clean && r.tier >= t) {
      clean++;
      fail = 0;
      if (clean >= 3) {
        t = Math.min(PUZZLE_TIERS, t + 1);
        clean = 0;
      }
    } else if (r.gaveUp || !r.solved) {
      fail++;
      clean = 0;
      if (fail >= 2) {
        t = Math.max(1, t - 1);
        fail = 0;
      }
    }
  }
  return t;
}

/** その tier から 1 問選ぶ: まだ開いていない問題 → 解いていない問題 → どれでも。tier に問題がなければ近い tier から。 */
export function pickProblem(
  tier: number,
  done: { solved: Set<string>; seen: Set<string> },
  rand: () => number = Math.random,
  list: Problem[] = allProblems()
): Problem | null {
  const order = [tier, tier - 1, tier + 1, tier - 2, tier + 2, tier - 3, tier + 3].filter((t) => t >= 1 && t <= PUZZLE_TIERS);
  for (const t of order) {
    const inTier = list.filter((p) => p.tier === t);
    if (inTier.length === 0) continue;
    for (const pool of [inTier.filter((p) => !done.seen.has(p.id)), inTier.filter((p) => !done.solved.has(p.id)), inTier]) {
      if (pool.length > 0) return pool[Math.floor(rand() * pool.length)];
    }
  }
  return null;
}

const SIDE_NAME: Record<Side, string> = { black: "先手", white: "後手" };

export function promptOf(p: Problem): string {
  const side = SIDE_NAME[sideToMoveOf(p.sfen)];
  if (p.kind === "tsume") return `🧩 ${p.n}手詰め（${side}）。王手の連続で玉を詰ませるわん`;
  return `🧩 手筋（${side}）。いちばん得をする一手を探すわん`;
}

export function wrongText(kind: Problem["kind"], reason: "illegal" | "not_check" | "no_mate" | "weak" | "unknown"): string {
  switch (reason) {
    case "illegal":
      return "その手は指せないわん";
    case "not_check":
      return "詰将棋は王手の連続だわん。王手になる手を探してね";
    case "no_mate":
      return "その王手だと逃げられてしまうわん。もう一度";
    case "weak":
      return "惜しい！その手だと大きな得にならないわん。もう一度";
    default:
      return kind === "tsume" ? "うまく確かめられなかったわん。もう一度指してみてね" : "うまく確かめられなかったわん";
  }
}

const PIECE_NAME: Record<string, string> = {
  P: "歩", L: "香", N: "桂", S: "銀", G: "金", B: "角", R: "飛車", K: "玉",
  "+P": "と金", "+L": "成香", "+N": "成桂", "+S": "成銀", "+B": "馬", "+R": "龍",
};

/** 指す手の駒の名前と、打つ手か。 */
export function movePiece(sfen: string, usi: string): { name: string; drop: boolean } | null {
  if (usi[1] === "*") return { name: PIECE_NAME[usi[0]] ?? "駒", drop: true };
  const b = parseSfen(sfen);
  if (!b) return null;
  const file = Number(usi[0]);
  const rank = "abcdefghi".indexOf(usi[1]) + 1;
  const pc = b.at.get(file * 10 + rank);
  return pc ? { name: PIECE_NAME[pc.code] ?? "駒", drop: false } : null;
}

/** usi が駒を取る手か。 */
export function isCapture(sfen: string, usi: string): boolean {
  if (usi[1] === "*") return false;
  const b = parseSfen(sfen);
  if (!b) return false;
  const file = Number(usi[2]);
  const rank = "abcdefghi".indexOf(usi[3]) + 1;
  return b.at.has(file * 10 + rank);
}

/** ヒント（押すたびに詳しく）: 1 = 考え方（どの駒を使うか / 何を狙うか）、2 = 行き先の升、3 = 指す手。 */
export function puzzleHint(p: Problem, tier: number, cur: { sfen: string; answer: string | null; answerLabel: string | null }): string {
  const t = Math.max(1, Math.min(PUZZLE_HINT_TIERS, tier));
  if (!cur.answer) return "王手をかけられる手を全部ならべて、玉の逃げ道を数えてみるわん";
  const pc = movePiece(cur.sfen, cur.answer);
  const where = squareName(Number(cur.answer[2]) * 10 + "abcdefghi".indexOf(cur.answer[3]) + 1);
  if (t === 1) {
    if (p.kind === "tesuji") {
      if (isCapture(cur.sfen, cur.answer)) return "💡 取れる駒があるわん。どれを取るといちばん得かな";
      return `💡 ${pc ? (pc.drop ? `持ち駒の${pc.name}を打つ` : `${pc.name}を動かす`) : "駒を動かす"}手だわん。次に何が取れるか考えてね`;
    }
    if (!pc) return "💡 玉の逃げ道をふさぐ王手を考えるわん";
    return pc.drop ? `💡 持ち駒の${pc.name}を打つ王手から始めるわん` : `💡 盤の${pc.name}を動かす王手から始めるわん`;
  }
  if (t === 2) return `💡 ${pc ? pc.name : "駒"}を ${where} へ`;
  return `💡 答えは ${cur.answerLabel ?? where} だわん`;
}
