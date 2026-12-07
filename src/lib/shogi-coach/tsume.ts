/* ☗ 詰将棋を解く（練習問題の作成と答え合わせ）。純関数・DB なし。
 *
 * 攻め方（手番側）は王手だけ、玉方は何でも指せる。「n 手以内に詰む」を深さ優先で調べる（n は奇数、攻め方の手で終わる）。
 * 局面の鍵と残り手数で結果を覚える。読む局面の数に上限（nodes）があり、超えたら TsumeBudget を投げる。
 * 合法手は src/lib/shogi-engine.ts の Pos（打ち歩詰め・二歩・行き所のない駒はそこで弾く）。 */
import { Pos, moveUsi, parseUsi } from "../shogi-engine";

export class TsumeBudget extends Error {
  constructor() {
    super("tsume: node budget exceeded");
  }
}

export const TSUME_DEFAULT_NODES = 400_000;

type Ctx = { nodes: number; limit: number; memo: Map<string, boolean> };

function newCtx(limit: number): Ctx {
  return { nodes: 0, limit, memo: new Map() };
}

function key(p: Pos, n: number): string {
  return `${p.keyLo},${p.keyHi},${n}`;
}

function tick(c: Ctx): void {
  if (++c.nodes > c.limit) throw new TsumeBudget();
}

/** 手番側（攻め方）の王手になる合法手（成・不成とも）。 */
export function checkMoves(p: Pos): number[] {
  const out: number[] = [];
  for (const m of p.legalMoves(true)) {
    p.make(m);
    if (p.inCheck(p.side)) out.push(m);
    p.unmake(m);
  }
  return out;
}

/** 攻め方の番: n 手（奇数）以内に詰ませられるか。 */
function attack(p: Pos, n: number, c: Ctx): boolean {
  const k = key(p, n);
  const hit = c.memo.get(k);
  if (hit !== undefined) return hit;
  let ok = false;
  for (const m of checkMoves(p)) {
    tick(c);
    p.make(m);
    const mated = !p.hasLegal();
    const r = mated || (n >= 3 && defend(p, n - 1, c));
    p.unmake(m);
    if (r) {
      ok = true;
      break;
    }
  }
  c.memo.set(k, ok);
  return ok;
}

/** 玉方の番（王手をかけられている）: どう応じても n - 1 手以内に詰むか。 */
function defend(p: Pos, n: number, c: Ctx): boolean {
  const replies = p.legalMoves(true);
  if (replies.length === 0) return true;
  // 玉が逃げる手・駒を取る手を先に（詰まない手が早く見つかる）
  replies.sort((a, b) => (moveUsi(a).includes("*") ? 1 : 0) - (moveUsi(b).includes("*") ? 1 : 0));
  for (const r of replies) {
    tick(c);
    p.make(r);
    const ok = attack(p, n - 1, c);
    p.unmake(r);
    if (!ok) return false;
  }
  return true;
}

function posOf(sfen: string): Pos {
  const p = Pos.fromSfen(sfen);
  if (!p) throw new Error("tsume: bad sfen");
  return p;
}

/** 手番側が n 手以内に詰ませられるか（王手の連続）。 */
export function mateWithin(sfen: string, n: number, limit = TSUME_DEFAULT_NODES): boolean {
  if (n < 1) return false;
  return attack(posOf(sfen), n % 2 === 0 ? n - 1 : n, newCtx(limit));
}

/** いちばん短い詰みの手数（max 手まで調べる）。詰まなければ null。 */
export function mateLength(sfen: string, max: number, limit = TSUME_DEFAULT_NODES): number | null {
  const p = posOf(sfen);
  const c = newCtx(limit);
  for (let n = 1; n <= max; n += 2) if (attack(p, n, c)) return n;
  return null;
}

/** n 手以内に詰む初手（USI）を全部。 */
export function mateFirstMoves(sfen: string, n: number, limit = TSUME_DEFAULT_NODES): string[] {
  const p = posOf(sfen);
  const c = newCtx(limit);
  const out: string[] = [];
  for (const m of checkMoves(p)) {
    p.make(m);
    const ok = !p.hasLegal() || (n >= 3 && defend(p, n - 1, c));
    p.unmake(m);
    if (ok) out.push(moveUsi(m));
  }
  return out;
}

export type TsumeStep =
  | { ok: false; reason: "illegal" | "not_check" | "no_mate" }
  /** 詰んだ（mated）か、玉方の応手（reply）と残りの手数。 */
  | { ok: true; mated: true; sfenAfter: string }
  | { ok: true; mated: false; sfenAfter: string; reply: string; sfenReply: string; left: number };

/** 攻め方が usi を指したときの答え合わせ。left = この手を含めて残りの手数（奇数）。
 *  正しければ、玉方はいちばん長く逃げられる応手を返す（同じなら駒を打たない手 → 玉が動く手）。 */
export function tsumeStep(sfen: string, usi: string, left: number, limit = TSUME_DEFAULT_NODES): TsumeStep {
  const p = posOf(sfen);
  const m = parseUsi(usi);
  if (m < 0 || !p.legalMoves(true).includes(m)) return { ok: false, reason: "illegal" };
  p.make(m);
  if (!p.inCheck(p.side)) return { ok: false, reason: "not_check" };
  if (!p.hasLegal()) return { ok: true, mated: true, sfenAfter: sfenOf(p) };
  const c = newCtx(limit);
  if (left < 3 || !defend(p, left - 1, c)) return { ok: false, reason: "no_mate" };
  const after = sfenOf(p);
  let best: { r: number; len: number; drop: boolean; king: boolean } | null = null;
  for (const r of p.legalMoves(true)) {
    p.make(r);
    let len = left - 2;
    for (let k = 1; k <= left - 2; k += 2) {
      if (attack(p, k, c)) {
        len = k;
        break;
      }
    }
    p.unmake(r);
    const u = moveUsi(r);
    const drop = u.includes("*");
    const king = !drop && Math.abs(p.board[sqIndex(u.slice(0, 2))]) === KING_CODE;
    const better =
      !best || len > best.len || (len === best.len && ((best.drop && !drop) || (best.drop === drop && !best.king && king)));
    if (better) best = { r, len, drop, king };
  }
  if (!best) return { ok: true, mated: true, sfenAfter: after };
  p.make(best.r);
  const sfenReply = sfenOf(p);
  return { ok: true, mated: false, sfenAfter: after, reply: moveUsi(best.r), sfenReply, left: left - 2 };
}

// ───────────── 盤の升目と SFEN（engine の並び: 升目 = 段 * 9 + 列、列 0 = 9 筋。駒 1 歩…7 飛 8 玉、+8 で成り、先手が正）
const KING_CODE = 8;
const FILES = "987654321";
const RANKS = "abcdefghi";
const SFEN_CH = ["", "p", "l", "n", "s", "g", "b", "r", "k"];
const HAND_ORDER = [7, 6, 5, 4, 3, 2, 1]; // 飛 角 金 銀 桂 香 歩（SFEN の慣例）

function sqIndex(s: string): number {
  return RANKS.indexOf(s[1]) * 9 + FILES.indexOf(s[0]);
}

/** Pos → SFEN（手数は 1 と書く）。 */
export function sfenOf(p: Pos): string {
  const rows: string[] = [];
  for (let r = 0; r < 9; r++) {
    let row = "";
    let empty = 0;
    for (let c = 0; c < 9; c++) {
      const v = p.board[r * 9 + c];
      if (v === 0) {
        empty++;
        continue;
      }
      if (empty) row += String(empty);
      empty = 0;
      const code = Math.abs(v);
      const base = code > KING_CODE ? code - KING_CODE : code;
      const ch = SFEN_CH[base];
      row += (code > KING_CODE ? "+" : "") + (v > 0 ? ch.toUpperCase() : ch);
    }
    if (empty) row += String(empty);
    rows.push(row);
  }
  let hand = "";
  for (const side of [0, 1]) {
    for (const t of HAND_ORDER) {
      const n = p.hand[side * 8 + t];
      if (n > 0) hand += (n > 1 ? String(n) : "") + (side === 0 ? SFEN_CH[t].toUpperCase() : SFEN_CH[t]);
    }
  }
  return `${rows.join("/")} ${p.side === 0 ? "b" : "w"} ${hand || "-"} 1`;
}
