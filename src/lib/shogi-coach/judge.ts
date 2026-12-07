/* ☗ コーチの判定 — 人がビーグルと指した 1 手を見て、言うべきことがあれば 1 つだけ選ぶ（純関数）。
 *
 *   言う順（大事な順に 1 つ）: 詰みを逃した → 大きな損（タダで取られる駒つき）→ 囲いの完成 → 戦法の名前
 *   → 最善手を指した（大事な場面だけ）。何もなければ null（いつもの実況のまま）。
 *   閾値は段階（1〜10）で変える: 入門者には大きな損だけ、上達するほど細かい損も言う。
 *   一度覚えたこと（囲い・戦法の説明）は 3 回までで言わなくなる（seen）。 */
import type { Side } from "../shogi-rules";
import { parseSfen, squareName, type Board } from "./board";
import { detectCastle } from "./castles";
import { detectStrategy } from "./openings";

export const COACH_MAX_CHARS = 64;
/** 同じ説明を繰り返す上限（覚えたら言わない）。 */
export const SEEN_LIMIT = 3;
/** 詰みの評価（commentary の EVAL_MATE と同じ桁）。これ以上は詰み筋。 */
export const MATE_CP = 9000;

export type CoachGrade = "best" | "good" | "inaccuracy" | "mistake" | "blunder";

export type CoachInput = {
  level: number;
  /** 人の側。 */
  side: Side;
  ply: number;
  sfenBefore: string;
  sfenAfter: string;
  moveLabel: string;
  /** 指す前の評価（人の側から見た cp）。null = わからない。 */
  evalBefore: number | null;
  /** 指したあとの評価（人の側から見た cp）。 */
  evalAfter: number | null;
  /** 指す前の局面の最善手（人の手として）と、その読み。 */
  bestLabel: string | null;
  bestUsi: string | null;
  playedUsi: string;
  /** 指したあと、相手（ビーグル）の最善の応手（usi）。 */
  replyUsi: string | null;
  /** 今までに言った説明の回数（key → 回数）。 */
  seen: Record<string, number>;
};

export type CoachNote = {
  kind: "missed_mate" | "blunder" | "mistake" | "castle" | "strategy" | "best";
  text: string;
  /** 言ったら seen を 1 つ増やす key。 */
  seenKey: string | null;
  grade: CoachGrade | null;
};

/** 損の閾値（cp）。段階が上がるほど小さい損も言う。 */
export function thresholds(level: number): { blunder: number; mistake: number | null } {
  const L = Math.max(1, Math.min(10, Math.round(level)));
  const blunder = Math.max(250, 900 - 65 * (L - 1)); // 1: 900 … 10: 315
  const mistake = L >= 4 ? Math.max(120, 420 - 30 * (L - 4)) : null; // 4: 420 … 10: 240
  return { blunder, mistake };
}

export function gradeOf(loss: number, level: number, playedBest: boolean): CoachGrade {
  if (playedBest) return "best";
  const t = thresholds(level);
  if (loss >= t.blunder) return "blunder";
  if (t.mistake != null && loss >= t.mistake) return "mistake";
  if (loss >= 80) return "inaccuracy";
  return "good";
}

const PIECE_NAME: Record<string, string> = {
  P: "歩", L: "香", N: "桂", S: "銀", G: "金", B: "角", R: "飛車", K: "玉",
  "+P": "と金", "+L": "成香", "+N": "成桂", "+S": "成銀", "+B": "馬", "+R": "龍",
};

/** usi の行き先の升（76 など）。打つ手も同じ。 */
function usiTo(usi: string): number | null {
  const m = /([1-9])([a-i])\+?$/.exec(usi);
  if (!m) return null;
  return Number(m[1]) * 10 + ("abcdefghi".indexOf(m[2]) + 1);
}

/** 相手の応手がこちらの駒を取るなら、その駒の名前と升。 */
function capturedBy(after: Board, side: Side, replyUsi: string | null): { name: string; at: number } | null {
  if (!replyUsi) return null;
  const to = usiTo(replyUsi);
  if (to == null) return null;
  const p = after.at.get(to);
  if (!p || p.side !== side || p.code === "K") return null;
  return { name: PIECE_NAME[p.code] ?? "駒", at: to };
}

export function clipText(s: string, max = COACH_MAX_CHARS): string {
  const chars = [...s];
  return chars.length <= max ? s : chars.slice(0, max - 1).join("") + "…";
}

export function judgeMove(i: CoachInput): CoachNote | null {
  const before = parseSfen(i.sfenBefore);
  const after = parseSfen(i.sfenAfter);
  if (!before || !after) return null;
  const playedBest = !!i.bestUsi && i.bestUsi === i.playedUsi;
  const hasEval = i.evalBefore != null && i.evalAfter != null;
  const loss = hasEval ? Math.max(0, (i.evalBefore as number) - (i.evalAfter as number)) : 0;
  const grade = hasEval ? gradeOf(loss, i.level, playedBest) : null;
  const t = thresholds(i.level);

  // 1. 詰みを逃した（詰み筋があったのに、指したあとは詰み筋でない）。
  if (hasEval && (i.evalBefore as number) >= MATE_CP && (i.evalAfter as number) < MATE_CP && !playedBest && i.bestLabel) {
    return { kind: "missed_mate", text: clipText(`惜しい！${i.bestLabel}から詰みがあったわん。王手を続けて玉の逃げ道を探してみよう`), seenKey: null, grade };
  }

  // 2. 大きな損（段階に合わせて）。相手がタダで取れる駒があれば、それを言う。
  if (hasEval && grade === "blunder") {
    const cap = capturedBy(after, i.side, i.replyUsi);
    const better = i.bestLabel ? `${i.bestLabel}が良かったわん` : "ほかの手を考えよう";
    const text = cap
      ? `${squareName(cap.at)}の${cap.name}がタダで取られそう。${better}`
      : `${i.moveLabel}は大きく損したわん。${better}`;
    return { kind: "blunder", text: clipText(text), seenKey: null, grade };
  }
  if (hasEval && grade === "mistake" && t.mistake != null) {
    const cap = capturedBy(after, i.side, i.replyUsi);
    const text = cap
      ? `${squareName(cap.at)}の${cap.name}が狙われているわん。${i.bestLabel ? `${i.bestLabel}なら安全だったわん` : "守りを確かめよう"}`
      : `${i.moveLabel}は少し損。${i.bestLabel ? `${i.bestLabel}の方が良かったわん` : "形勢を確かめよう"}`;
    return { kind: "mistake", text: clipText(text), seenKey: null, grade };
  }

  // 3. 囲いの完成（この手で新しく組めた）。
  const cAfter = detectCastle(after, i.side);
  const cBefore = detectCastle(before, i.side);
  if (cAfter && cAfter.id !== cBefore?.id) {
    const key = `castle:${cAfter.id}`;
    if ((i.seen[key] ?? 0) < SEEN_LIMIT) {
      const text = `${cAfter.name}の完成だわん！${cAfter.tip}`;
      return { kind: "castle", text: clipText(text), seenKey: key, grade };
    }
  }

  // 4. 戦法の名前（序盤だけ、はじめてその形になったとき）。
  if (i.ply <= 30) {
    const sAfter = detectStrategy(after, i.side);
    const sBefore = detectStrategy(before, i.side);
    if (sAfter && sAfter.id !== sBefore?.id && sAfter.id !== "ibisha") {
      const key = `strategy:${sAfter.id}`;
      if ((i.seen[key] ?? 0) < SEEN_LIMIT) {
        return { kind: "strategy", text: clipText(`${sAfter.name}ですね。${sAfter.castle}`), seenKey: key, grade };
      }
    }
  }

  // 5. 最善手（形勢が動く大事な場面だけ褒める: 相手が直前に損をした・駒を取った手）。
  if (hasEval && playedBest && (i.evalAfter as number) - (i.evalBefore as number) > -50 && Math.abs(i.evalAfter as number) < MATE_CP) {
    const capture = before.at.get(usiTo(i.playedUsi) ?? -1);
    if (capture && capture.side !== i.side) {
      return { kind: "best", text: clipText(`${i.moveLabel}、ナイス！${PIECE_NAME[capture.code] ?? "駒"}を取る最善手だわん`), seenKey: null, grade };
    }
  }
  return null;
}
