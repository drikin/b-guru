/* ☗ 感想戦 — 終局後に、1 人の手を振り返る DM の文を作る（純関数）。
 *   大事な場面だけ: 損の大きかった手を 3 つまで（よかった手つき）、相手のミスをとがめた手を 1 つ、
 *   使った戦法と囲い、次に気をつけること。言うことがなければ null（送らない）。 */
import type { Side } from "../shogi-rules";

export type ReviewMove = {
  ply: number;
  label: string;
  /** 人の側から見た評価の落ち（cp）。null = 読めなかった。 */
  loss: number | null;
  bestLabel: string | null;
  /** 指した手が最善だった。 */
  best: boolean;
  /** 直前の相手の手の損（cp、相手の側から）。とがめたかどうかに使う。 */
  opponentLossBefore: number | null;
  /** この手のあと、相手にタダで駒を取られる形だった（judge の blunder の駒つき）。 */
  hung: boolean;
  /** 詰みを逃した。 */
  missedMate: boolean;
};

export type ReviewInput = {
  side: Side;
  opponentName: string;
  result: Side | "draw" | null;
  endReason: string;
  plies: number;
  moves: ReviewMove[];
  strategy: string | null;
  castle: string | null;
  /** ビーグル戦で段階が変わったら（前 → 後）。 */
  level: { before: number; after: number } | null;
};

/** 振り返る損の最小（cp）。これより小さい損は言わない。 */
export const REVIEW_MIN_LOSS = 200;
export const REVIEW_MAX_MOMENTS = 3;

const pawns = (cp: number) => (cp / 100).toFixed(1);

export function buildReview(i: ReviewInput): string | null {
  const bad = i.moves
    .filter((m) => m.loss != null && m.loss >= REVIEW_MIN_LOSS && !m.best)
    .sort((a, b) => (b.loss as number) - (a.loss as number))
    .slice(0, REVIEW_MAX_MOMENTS)
    .sort((a, b) => a.ply - b.ply);
  const good = i.moves.find((m) => m.best && (m.opponentLossBefore ?? 0) >= 300);
  if (bad.length === 0 && !good && !i.strategy && !i.castle && !i.level) return null;

  const outcome =
    i.result === "draw" ? "引き分け" : i.result == null ? "中断" : i.result === i.side ? "勝ち" : "負け";
  const lines: string[] = [`☗ 感想戦だわん（${i.opponentName}さんと ${i.plies} 手で${outcome}）`];
  const style = [i.strategy ? `戦法: ${i.strategy}` : null, i.castle ? `囲い: ${i.castle}` : null].filter(Boolean).join(" ／ ");
  if (style) lines.push(style);
  if (bad.length > 0) {
    lines.push("");
    lines.push("ここが分かれ目だったわん");
    for (const m of bad) {
      const fix = m.bestLabel ? ` → ${m.bestLabel}が良かった` : "";
      const why = m.missedMate ? "（詰みを逃した）" : m.hung ? "（駒をタダで取られる形）" : "";
      lines.push(`📍 ${m.ply}手目 ${m.label}${why}${fix}（−${pawns(m.loss as number)}）`);
    }
    if (bad.some((m) => m.bestLabel)) lines.push("🔍 対局の画面の「振り返り」で、盤に並べて見られるわん");
  }
  if (good) {
    lines.push("");
    lines.push(`👍 ${good.ply}手目 ${good.label}は、相手のミスをきっちりとがめたナイスな手だわん`);
  }
  // 次に気をつけること（いちばん多かった失敗から 1 つ）。
  const missed = bad.some((m) => m.missedMate);
  const hung = bad.filter((m) => m.hung).length;
  let next: string | null = null;
  if (missed) next = "王手から詰みを探すクセをつけよう。詰将棋が効くわん";
  else if (hung > 0) next = "指す前に「動かした駒・浮いた駒がタダで取られないか」を確かめよう";
  else if (bad.length > 0) next = "形勢が動いた場面で、相手の一番いい手を先に考えてみよう";
  else if (outcome === "勝ち") next = "大きなミスなし！この調子だわん";
  if (next) {
    lines.push("");
    lines.push(`次は: ${next}`);
  }
  if (i.level && i.level.after !== i.level.before) {
    lines.push(
      i.level.after > i.level.before
        ? `🎓 段階が ${i.level.before} → ${i.level.after} に上がったわん。ビーグルも少し強くなるわん`
        : `🎓 段階を ${i.level.before} → ${i.level.after} にしたわん。じっくり慣れていこう`
    );
  }
  return lines.join("\n");
}
