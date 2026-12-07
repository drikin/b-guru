/* ☗ ヒント（ビーグル戦の自分の番、押すたびに 1 段ずつ詳しく）— 純関数の部分。
 *   1 回目: 考え方（詰み・狙われている駒・取れる駒・王手・持ち駒・囲い）
 *   2 回目: 動かす駒（どの升の何か、持ち駒なら何を打つか）
 *   3 回目: 指す手（最善手そのもの）
 *   どれも帯（64 字）に収める。 */
import type { Side } from "../shogi-rules";
import { parseSfen, squareName, type Board } from "./board";
import { detectCastle } from "./castles";
import { detectStrategy } from "./openings";
import { clipText } from "./judge";

export const HINT_TIERS = 3;

const NAME: Record<string, string> = {
  P: "歩", L: "香", N: "桂", S: "銀", G: "金", B: "角", R: "飛車", K: "玉",
  "+P": "と金", "+L": "成香", "+N": "成桂", "+S": "成銀", "+B": "馬", "+R": "龍",
};

export type HintFacts = {
  sfen: string;
  side: Side;
  ply: number;
  /** 最善手（usi）と、その手の読み（詰みの手数は正 = こちらが詰ます）。 */
  bestUsi: string | null;
  bestLabel: string | null;
  mate: number | null;
  /** 何もしなければ相手に取られる駒（相手の手番にしたときの最善手が取る駒）。 */
  threatUsi: string | null;
};

function usiSquare(usi: string, part: "from" | "to"): number | null {
  const drop = /^([PLNSGBR])\*([1-9])([a-i])$/.exec(usi);
  if (drop) return part === "to" ? Number(drop[2]) * 10 + ("abcdefghi".indexOf(drop[3]) + 1) : null;
  const m = /^([1-9])([a-i])([1-9])([a-i])\+?$/.exec(usi);
  if (!m) return null;
  const f = part === "from" ? [m[1], m[2]] : [m[3], m[4]];
  return Number(f[0]) * 10 + ("abcdefghi".indexOf(f[1]) + 1);
}

function dropPiece(usi: string): string | null {
  const d = /^([PLNSGBR])\*/.exec(usi);
  return d ? d[1] : null;
}

function threatened(b: Board, side: Side, threatUsi: string | null): { name: string; at: number } | null {
  if (!threatUsi) return null;
  const to = usiSquare(threatUsi, "to");
  if (to == null) return null;
  const p = b.at.get(to);
  if (!p || p.side !== side || p.code === "P") return null; // 歩 1 枚のことは言わない
  return { name: NAME[p.code] ?? "駒", at: to };
}

/** 1 回目: 考え方。 */
export function ideaHint(f: HintFacts): string {
  const b = parseSfen(f.sfen);
  if (!b) return "落ち着いて、相手の狙いと自分の狙いを考えてみよう";
  if (f.mate != null && f.mate > 0) return clipText(`詰みがあるわん！王手を続けて、玉の逃げ道をふさいでみよう`);
  const t = threatened(b, f.side, f.threatUsi);
  const best = f.bestUsi;
  const to = best ? usiSquare(best, "to") : null;
  const target = to != null ? b.at.get(to) : undefined;
  if (t && !(best && usiSquare(best, "from") === t.at)) {
    if (target && target.side !== f.side) return clipText(`${squareName(t.at)}の${t.name}が狙われているけど、先に取れる駒もあるわん`);
    return clipText(`${squareName(t.at)}の${t.name}が狙われているわん。逃げるか守る手を考えよう`);
  }
  if (t) return clipText(`${squareName(t.at)}の${t.name}が狙われているわん。どこに逃げるといいかな`);
  if (target && target.side !== f.side) return clipText(`相手の${NAME[target.code] ?? "駒"}をタダで取れるチャンスがあるわん`);
  if (best && dropPiece(best)) return clipText(`持ち駒の使いどころだわん。打って相手を困らせる場所を探そう`);
  if (f.ply <= 40 && !detectCastle(b, f.side)) {
    const s = detectStrategy(b, f.side);
    if (s && s.id !== "ibisha") return clipText(`まだ玉が薄いわん。${s.name}なら${s.castle}`);
    return clipText(`まだ玉が薄いわん。攻める前に、金銀で玉を囲うのが先だわん`);
  }
  return clipText(`駒の働きを考えよう。いちばん遊んでいる駒を使う手はないかな`);
}

/** 2 回目: 動かす駒。 */
export function pieceHint(f: HintFacts): string {
  const b = parseSfen(f.sfen);
  if (!b || !f.bestUsi) return ideaHint(f);
  const drop = dropPiece(f.bestUsi);
  if (drop) return clipText(`持ち駒の${NAME[drop]}を打つ手を考えてみよう`);
  const from = usiSquare(f.bestUsi, "from");
  const p = from != null ? b.at.get(from) : undefined;
  if (from == null || !p) return ideaHint(f);
  return clipText(`${squareName(from)}の${NAME[p.code] ?? "駒"}を動かす手がいいわん`);
}

/** 3 回目: 指す手。 */
export function moveHint(f: HintFacts): string {
  if (!f.bestLabel) return pieceHint(f);
  if (f.mate != null && f.mate > 0) return clipText(`${f.bestLabel}！ここから${f.mate}手で詰むわん`);
  return clipText(`${f.bestLabel}が最善だわん。指したら、相手の次の狙いも考えよう`);
}

/** 押した回数（1〜）→ 文。3 回目より後は指す手のまま。 */
export function hintFor(tier: number, f: HintFacts): string {
  if (tier <= 1) return ideaHint(f);
  if (tier === 2) return pieceHint(f);
  return moveHint(f);
}

/** 相手の手番にした SFEN（「何もしなければ取られる駒」を調べる）。手数はそのまま。 */
export function passSfen(sfen: string): string {
  const parts = sfen.trim().split(/\s+/);
  if (parts.length < 3) return sfen;
  parts[1] = parts[1] === "b" ? "w" : "b";
  return parts.join(" ");
}
