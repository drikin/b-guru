/* ☗ 戦法の見分け（飛車の位置・角交換・横歩）。序盤（30 手まで）だけで見る。 */
import type { Side } from "../shogi-rules";
import { find, has, type Board } from "./board";

export type StrategyId =
  | "shikenbisha"
  | "sangenbisha"
  | "nakabisha"
  | "mukaibisha"
  | "kakugawari"
  | "yokofudori"
  | "ibisha";

export type Strategy = { id: StrategyId; name: string; tip: string; castle: string };

export const STRATEGIES: Record<StrategyId, Strategy> = {
  shikenbisha: { id: "shikenbisha", name: "四間飛車", tip: "飛車を 6 筋に振る、守りやすい振り飛車の代表です", castle: "玉は右へ。美濃囲いを目指しましょう" },
  sangenbisha: { id: "sangenbisha", name: "三間飛車", tip: "飛車を 7 筋に振る、攻めの形が作りやすい振り飛車です", castle: "玉は右へ。美濃囲いが相性よし" },
  nakabisha: { id: "nakabisha", name: "中飛車", tip: "飛車を真ん中 5 筋に振る、攻めの強い戦法です", castle: "玉は右へ。美濃囲いで守りましょう" },
  mukaibisha: { id: "mukaibisha", name: "向かい飛車", tip: "相手の飛車と向かい合う 8 筋に振る戦法です", castle: "玉は右へ。美濃囲いが基本" },
  kakugawari: { id: "kakugawari", name: "角換わり", tip: "序盤に角を交換する居飛車。角の打ち込みのすきに注意です", castle: "角打ちに強い低い囲い（矢倉・カニ囲い）を" },
  yokofudori: { id: "yokofudori", name: "横歩取り", tip: "飛車で 3 筋の歩を取る激しい居飛車。一手のミスが命取りです", castle: "玉は中住まいで素早く" },
  ibisha: { id: "ibisha", name: "居飛車", tip: "飛車を最初の 2 筋のまま使う戦い方です", castle: "対振り飛車なら舟囲い・穴熊、相居飛車なら矢倉" },
};

/** 盤の上の飛車（成っていない）の筋。持ち駒だけなら null。 */
function rookFile(b: Board, side: Side): number | null {
  const at = find(b, side, "R");
  if (at.length !== 1) return null;
  return Math.floor(at[0] / 10);
}

export function detectStrategy(b: Board, side: Side): Strategy | null {
  const file = rookFile(b, side);
  const rank = (() => {
    const at = find(b, side, "R");
    return at.length === 1 ? at[0] % 10 : null;
  })();
  // 振り飛車: 飛車が自陣（7〜9 段）で 3〜8 筋に。
  if (file != null && rank != null && rank >= 7) {
    if (file === 6) return STRATEGIES.shikenbisha;
    if (file === 7) return STRATEGIES.sangenbisha;
    if (file === 5) return STRATEGIES.nakabisha;
    if (file === 8) return STRATEGIES.mukaibisha;
  }
  // 横歩取り: 先手の目で 3 四に飛車。
  if (has(b, side, 34, "R")) return STRATEGIES.yokofudori;
  // 角換わり: お互いの角が持ち駒（盤上に角も馬もない）。
  const bishopsOnBoard = [...b.at.values()].filter((p) => p.code === "B" || p.code === "+B").length;
  if (bishopsOnBoard === 0 && (b.hands[side].B ?? 0) >= 1) return STRATEGIES.kakugawari;
  if (file === 2) return STRATEGIES.ibisha;
  return null;
}
