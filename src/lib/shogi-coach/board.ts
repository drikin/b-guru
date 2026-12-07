/* ☗ コーチ用の軽い盤の読み取り（SFEN → 升ごとの駒）。純関数・tsshogi なし。
 *
 *   升は将棋の符号「筋段」（例: 7六 = file 7, rank 6）。先手の目で書いた形を、後手には 180 度回して当てる
 *   （file → 10 - file、rank → 10 - rank）。駒は大文字のコード（P L N S G B R K、成りは +P など）。 */
import type { Side } from "../shogi-rules";

export type Piece = { code: string; side: Side };
export type Board = {
  /** key = file*10 + rank（例: 76）。 */
  at: Map<number, Piece>;
  hands: Record<Side, Record<string, number>>;
  turn: Side;
  /** SFEN の手数（4 番目）。 */
  moveNumber: number;
};

export function parseSfen(sfen: string): Board | null {
  const parts = sfen.trim().split(/\s+/);
  if (parts.length < 3) return null;
  const rows = parts[0].split("/");
  if (rows.length !== 9) return null;
  const at = new Map<number, Piece>();
  for (let r = 0; r < 9; r++) {
    let col = 0;
    let promoted = false;
    for (const ch of rows[r]) {
      if (ch === "+") {
        promoted = true;
        continue;
      }
      if (/[1-9]/.test(ch)) {
        col += Number(ch);
        continue;
      }
      const upper = ch.toUpperCase();
      if (!"PLNSGBRK".includes(upper) || col > 8) return null;
      const file = 9 - col;
      const rank = r + 1;
      at.set(file * 10 + rank, { code: (promoted ? "+" : "") + upper, side: ch === upper ? "black" : "white" });
      promoted = false;
      col++;
    }
    if (col !== 9) return null;
  }
  const hands: Board["hands"] = { black: {}, white: {} };
  if (parts[2] !== "-") {
    let n = 0;
    for (const ch of parts[2]) {
      if (/[0-9]/.test(ch)) {
        n = n * 10 + Number(ch);
        continue;
      }
      const s: Side = ch === ch.toUpperCase() ? "black" : "white";
      const k = ch.toUpperCase();
      hands[s][k] = (hands[s][k] ?? 0) + (n || 1);
      n = 0;
    }
  }
  return { at, hands, turn: parts[1] === "w" ? "white" : "black", moveNumber: Number(parts[3] ?? 1) || 1 };
}

/** 先手の目の升（76 など）を、その側の目の升に直す。 */
export function sq(side: Side, blackSquare: number): number {
  if (side === "black") return blackSquare;
  const f = Math.floor(blackSquare / 10);
  const r = blackSquare % 10;
  return (10 - f) * 10 + (10 - r);
}

/** その側の目で書いた升に、その側の駒 code があるか。 */
export function has(b: Board, side: Side, blackSquare: number, code: string): boolean {
  const p = b.at.get(sq(side, blackSquare));
  return !!p && p.side === side && p.code === code;
}

/** その側の駒 code がある升（その側の目の升で返す）。 */
export function find(b: Board, side: Side, code: string): number[] {
  const out: number[] = [];
  for (const [k, p] of b.at) if (p.side === side && p.code === code) out.push(sq(side, k));
  return out;
}

/** 升の読み（76 → "7六"）。 */
const KANJI = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
export function squareName(s: number): string {
  return `${Math.floor(s / 10)}${KANJI[s % 10]}`;
}
