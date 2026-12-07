/* ☗ ビーグルの将棋の頭（練習相手・コーチの判定役）。純関数だけ・import なし（worker_threads の中でも動く）。
 *
 * 探索の間だけ使う軽い独自の合法手生成（盤の配列）。指す手は呼び出し側が必ず tsshogi（shogi-rules.ts）で
 * 合法か確かめてから指す（docs/shogi-spec.md「ビーグル戦」）。
 *
 *   評価: 駒の価値（成駒・持ち駒を含む）＋駒の位置（歩・桂・銀・金・玉の段）
 *         ＋玉の守り（周りの金銀・成駒）と玉の危なさ（近くの相手の駒・相手の持ち駒・玉の周りの相手の利き）
 *         ＋飛車角（龍馬）の利きの数＋手番。
 *   探索: 反復深化の PVS（根はアスピレーション）＋置換表（Zobrist、worker の中で持ち越す）
 *         ＋null move・LMR・浅い所の futility / late move pruning ＋王手の延長＋取り合いの静止探索
 *         （損な取り合いは省く。王手されていれば全部の逃げ方）。
 *         並べ替え: 置換表の手 → 取る手（MVV-LVA）→ 成る手 → キラー手 → ヒストリ。
 *         探索の中の同一局面の繰り返しは 0 点（千日手の手前で別の手を探す）。入玉は考えない。
 *   API:  beagleSearch（1 手を選ぶ。level 1〜10 で強さを変える）・analyze（上位の手と評価と読み筋。コーチ用）・
 *         beagleQuickMove・engineLegalUsi。
 *   時間の上限（timeMs）を超えたら、読み切った深さの結果を返す（読みかけの深さで最善手が先に読めていればそれも使う）。 */

// 駒: 歩1 香2 桂3 銀4 金5 角6 飛7 玉8、成り = +8（と9 成香10 成桂11 成銀12 馬14 龍15）。先手は正、後手は負。
const P = 1, L = 2, N = 3, S = 4, G = 5, B = 6, R = 7, K = 8;
const PROMO = 8;
const MATE = 100000;
const INF = 1_000_000;
const MAX_PLY = 96;
const MOVE_BUF = 700;
const MAX_DEPTH = 40;

const VALUE: number[] = [0, 100, 300, 360, 480, 540, 760, 900, 0, 530, 520, 520, 540, 0, 1000, 1150];
/** 持ち駒は打てるぶん少し高め。 */
const HAND_VALUE: number[] = [0, 112, 320, 390, 515, 575, 820, 980];

type Dir = [number, number];
const ORTH: Dir[] = [[-1, 0], [1, 0], [0, -1], [0, 1]];
const DIAG: Dir[] = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const GOLD_STEPS: Dir[] = [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, 0]];
const ALL8: Dir[] = [...ORTH, ...DIAG];

/** 先手から見た 1 マスの動き（steps）と走り（slides）。後手は dr を反転する。 */
const STEPS: Dir[][] = [];
const SLIDES: Dir[][] = [];
for (let code = 0; code < 16; code++) {
  STEPS[code] = [];
  SLIDES[code] = [];
}
STEPS[P] = [[-1, 0]];
SLIDES[L] = [[-1, 0]];
STEPS[S] = [[-1, -1], [-1, 0], [-1, 1], [1, -1], [1, 1]];
for (const c of [G, P + PROMO, L + PROMO, N + PROMO, S + PROMO]) STEPS[c] = GOLD_STEPS;
SLIDES[B] = DIAG;
SLIDES[R] = ORTH;
STEPS[K] = ALL8;
SLIDES[B + PROMO] = DIAG;
STEPS[B + PROMO] = ORTH;
SLIDES[R + PROMO] = ORTH;
STEPS[R + PROMO] = DIAG;

/** 先手から見て、駒 code が (dr, dc) に 1 マスで利くか（走り駒の 1 マス目を含む）。 */
const STEP_ATTACK: boolean[][] = [];
/** 先手から見て、駒 code が (dr, dc) の方向に走って利くか。 */
const SLIDE_ATTACK: boolean[][] = [];
const dirKey = (dr: number, dc: number) => (dr + 1) * 3 + (dc + 1);
for (let code = 0; code < 16; code++) {
  STEP_ATTACK[code] = new Array(9).fill(false);
  SLIDE_ATTACK[code] = new Array(9).fill(false);
  for (const [dr, dc] of STEPS[code]) STEP_ATTACK[code][dirKey(dr, dc)] = true;
  for (const [dr, dc] of SLIDES[code]) {
    STEP_ATTACK[code][dirKey(dr, dc)] = true;
    SLIDE_ATTACK[code][dirKey(dr, dc)] = true;
  }
}

/** 升ごとの行き先（先に計算しておく）: STEP_TO[side][code][sq] = 1 マス（桂を含む）、RAYS[side][code][sq] = 走り。 */
const STEP_TO: Int8Array[][][] = [[], []];
const RAYS: Int8Array[][][][] = [[], []];
for (let side = 0; side < 2; side++) {
  const sign = side === 0 ? 1 : -1;
  for (let code = 0; code < 16; code++) {
    STEP_TO[side][code] = [];
    RAYS[side][code] = [];
    for (let sq = 0; sq < 81; sq++) {
      const r0 = Math.floor(sq / 9), c0 = sq % 9;
      const steps: number[] = [];
      for (const [dr, dc] of STEPS[code]) {
        const r = r0 + dr * sign, c = c0 + dc;
        if (r >= 0 && r < 9 && c >= 0 && c < 9) steps.push(r * 9 + c);
      }
      if (code === N) {
        const r = r0 - 2 * sign;
        for (const dc of [-1, 1]) {
          const c = c0 + dc;
          if (r >= 0 && r < 9 && c >= 0 && c < 9) steps.push(r * 9 + c);
        }
      }
      STEP_TO[side][code][sq] = Int8Array.from(steps);
      const rays: Int8Array[] = [];
      for (const [dr, dc] of SLIDES[code]) {
        const ray: number[] = [];
        let r = r0 + dr * sign, c = c0 + dc;
        while (r >= 0 && r < 9 && c >= 0 && c < 9) {
          ray.push(r * 9 + c);
          r += dr * sign;
          c += dc;
        }
        if (ray.length) rays.push(Int8Array.from(ray));
      }
      RAYS[side][code][sq] = rays;
    }
  }
}

/** 玉の周り 8 マス。 */
const NEIGHBORS: Int8Array[] = [];
/** 2 升の間のチェビシェフ距離。 */
const DIST = new Int8Array(81 * 81);
for (let a = 0; a < 81; a++) {
  const ra = Math.floor(a / 9), ca = a % 9;
  const nb: number[] = [];
  for (let b = 0; b < 81; b++) {
    const d = Math.max(Math.abs(ra - Math.floor(b / 9)), Math.abs(ca - (b % 9)));
    DIST[a * 81 + b] = d;
    if (d === 1) nb.push(b);
  }
  NEIGHBORS[a] = Int8Array.from(nb);
}

// ───────────────────────────────── 評価の表（先手から見た升。後手の駒は 80 - 升 で引く）

/** PST[code * 81 + sq]: 駒の位置の点（段 0 = 相手陣の一番奥）。 */
const PST = new Int16Array(16 * 81);
{
  const row = (code: number, vals: number[]) => {
    for (let sq = 0; sq < 81; sq++) PST[code * 81 + sq] += vals[Math.floor(sq / 9)];
  };
  row(P, [0, 30, 24, 14, 8, 3, 0, 0, 0]);
  row(N, [0, 0, 8, 10, 8, 5, 0, -3, -6]);
  row(S, [0, 2, 6, 9, 12, 12, 8, 0, -10]);
  row(G, [0, -10, -20, -20, -15, -10, 0, 8, 2]);
  row(K, [-220, -200, -180, -150, -120, -80, -35, -6, 0]);
  for (let sq = 0; sq < 81; sq++) {
    const r = Math.floor(sq / 9), c = sq % 9;
    const edge = c === 0 || c === 8;
    if (edge && r <= 5) PST[N * 81 + sq] -= 15; // 端の桂は跳ねても働きにくい
    if (edge) PST[G * 81 + sq] -= 8;
    if (r >= 7) {
      const off = Math.abs(c - 4);
      PST[K * 81 + sq] += off >= 2 ? 22 : off === 1 ? 10 : 0; // 玉は中央から囲いへ
    }
  }
}
/** 自玉の近くにいる守り駒（金・銀・成駒）の点。距離 1 / 2。 */
const DEF_NEAR = 30, DEF_MID = 12;
/** 相手玉の 2 升以内にいる駒の攻めの重さ。 */
const ATT_BOARD: number[] = [0, 1, 2, 3, 3, 3, 3, 4, 0, 3, 3, 3, 3, 0, 5, 6];
/** 持ち駒の攻めの重さ（1 枚目）。 */
const ATT_HAND: number[] = [0, 1, 1, 2, 3, 3, 3, 4];
const MOB_W = 2;
const TEMPO = 12;

const isGuard = (code: number) => code === G || code === S || (code > PROMO && code <= S + PROMO);

// ───────────────────────────────── Zobrist

const Z_PIECE_LO = new Int32Array(31 * 81);
const Z_PIECE_HI = new Int32Array(31 * 81);
const Z_HAND_LO = new Int32Array(16 * 20);
const Z_HAND_HI = new Int32Array(16 * 20);
let Z_SIDE_LO = 0, Z_SIDE_HI = 0;
{
  let x = 0x9e3779b9 | 0;
  const next = () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x | 0;
  };
  for (let i = 0; i < Z_PIECE_LO.length; i++) {
    Z_PIECE_LO[i] = next();
    Z_PIECE_HI[i] = next();
  }
  for (let i = 0; i < Z_HAND_LO.length; i++) {
    // 0 枚の鍵は 0（持っていない駒は鍵に入らない）
    Z_HAND_LO[i] = i % 20 === 0 ? 0 : next();
    Z_HAND_HI[i] = i % 20 === 0 ? 0 : next();
  }
  Z_SIDE_LO = next();
  Z_SIDE_HI = next();
}
const zp = (p: number, sq: number) => (p + 15) * 81 + sq;
const zh = (hi: number, count: number) => hi * 20 + (count < 19 ? count : 19);

const FILES = "987654321";
const RANKS = "abcdefghi";
const SFEN_PIECE: Record<string, number> = { p: P, l: L, n: N, s: S, g: G, b: B, r: R, k: K };
const USI_PIECE = ["", "P", "L", "N", "S", "G", "B", "R"];
const USI_DROP: Record<string, number> = { P, L, N, S, G, B, R };

/** 手の整数: from（0..80 = 盤、81+種類 = 打つ）| to << 7 | 成り << 14。 */
const mFrom = (m: number) => m & 127;
const mTo = (m: number) => (m >> 7) & 127;
const mPromo = (m: number) => (m >> 14) & 1;
const mk = (from: number, to: number, promo: number) => from | (to << 7) | (promo << 14);

export function sqUsi(i: number): string {
  return `${FILES[i % 9]}${RANKS[Math.floor(i / 9)]}`;
}

export function moveUsi(m: number): string {
  const from = mFrom(m);
  const to = mTo(m);
  if (from >= 81) return `${USI_PIECE[from - 81]}*${sqUsi(to)}`;
  return `${sqUsi(from)}${sqUsi(to)}${mPromo(m) ? "+" : ""}`;
}

function usiSq(s: string): number {
  const f = FILES.indexOf(s[0]);
  const r = RANKS.indexOf(s[1]);
  return f < 0 || r < 0 ? -1 : r * 9 + f;
}

/** USI の文字列を手の整数に（形だけ。合法かは見ない）。読めなければ -1。 */
export function parseUsi(usi: string): number {
  if (/^[PLNSGBR]\*[1-9][a-i]$/.test(usi)) return mk(81 + USI_DROP[usi[0]], usiSq(usi.slice(2, 4)), 0);
  if (/^[1-9][a-i][1-9][a-i]\+?$/.test(usi)) return mk(usiSq(usi.slice(0, 2)), usiSq(usi.slice(2, 4)), usi.length === 5 ? 1 : 0);
  return -1;
}

function addMove(buf: Int32Array, n: number, from: number, to: number, code: number, side: number, full: boolean): number {
  if (code < K && code !== G) {
    const tr = (to / 9) | 0;
    const fr = (from / 9) | 0;
    const rel = side === 0 ? tr : 8 - tr; // 先手から見た段（0 = 敵陣の一番奥）
    const relFrom = side === 0 ? fr : 8 - fr;
    if (rel <= 2 || relFrom <= 2) {
      const mustPromo = code === P || code === L ? rel === 0 : code === N ? rel <= 1 : false;
      n = pushMove(buf, n, mk(from, to, 1));
      if (!mustPromo && (full || (code !== P && code !== B && code !== R))) n = pushMove(buf, n, mk(from, to, 0));
      return n;
    }
    if (code === N && rel <= 1) return n; // 行き所のない桂（ここには来ないが念のため）
  }
  return pushMove(buf, n, mk(from, to, 0));
}

export class Pos {
  board = new Int8Array(81);
  /** hand[side * 8 + 種類]（side 0 = 先手、1 = 後手）。 */
  hand = new Int8Array(16);
  side = 0;
  king = [-1, -1];
  /** Zobrist の鍵（下位・上位の 32 ビット）。 */
  keyLo = 0;
  keyHi = 0;
  private capStack = new Int8Array(MAX_PLY * 2 + 64);
  /** 手を指すごとの鍵（histLo[sp] = 今の局面）。探索の中の繰り返しを見る。 */
  private histLo = new Int32Array(MAX_PLY * 2 + 65);
  private histHi = new Int32Array(MAX_PLY * 2 + 65);
  private sp = 0;

  static fromSfen(sfen: string): Pos | null {
    const parts = sfen.trim().split(/\s+/);
    if (parts.length < 3) return null;
    const pos = new Pos();
    const rows = parts[0].split("/");
    if (rows.length !== 9) return null;
    for (let r = 0; r < 9; r++) {
      let c = 0;
      let promoted = false;
      for (const ch of rows[r]) {
        if (ch === "+") {
          promoted = true;
          continue;
        }
        if (/[1-9]/.test(ch)) {
          c += Number(ch);
          continue;
        }
        const t = SFEN_PIECE[ch.toLowerCase()];
        if (!t || c > 8) return null;
        const code = promoted ? t + PROMO : t;
        const black = ch === ch.toUpperCase();
        pos.board[r * 9 + c] = black ? code : -code;
        if (t === K) pos.king[black ? 0 : 1] = r * 9 + c;
        promoted = false;
        c++;
      }
      if (c !== 9) return null;
    }
    pos.side = parts[1] === "w" ? 1 : 0;
    if (parts[2] !== "-") {
      let n = 0;
      for (const ch of parts[2]) {
        if (/[0-9]/.test(ch)) {
          n = n * 10 + Number(ch);
          continue;
        }
        const t = SFEN_PIECE[ch.toLowerCase()];
        if (!t || t === K) return null;
        pos.hand[(ch === ch.toUpperCase() ? 0 : 8) + t] += n || 1;
        n = 0;
      }
    }
    if (pos.king[0] < 0 || pos.king[1] < 0) return null;
    pos.computeKey();
    return pos;
  }

  private computeKey(): void {
    let lo = 0, hi = 0;
    for (let i = 0; i < 81; i++) {
      const p = this.board[i];
      if (p !== 0) {
        lo ^= Z_PIECE_LO[zp(p, i)];
        hi ^= Z_PIECE_HI[zp(p, i)];
      }
    }
    for (let i = 0; i < 16; i++) {
      lo ^= Z_HAND_LO[zh(i, this.hand[i])];
      hi ^= Z_HAND_HI[zh(i, this.hand[i])];
    }
    if (this.side === 1) {
      lo ^= Z_SIDE_LO;
      hi ^= Z_SIDE_HI;
    }
    this.keyLo = lo;
    this.keyHi = hi;
    this.histLo[this.sp] = lo;
    this.histHi[this.sp] = hi;
  }

  private handInc(i: number, d: number): void {
    const c = this.hand[i];
    this.keyLo ^= Z_HAND_LO[zh(i, c)] ^ Z_HAND_LO[zh(i, c + d)];
    this.keyHi ^= Z_HAND_HI[zh(i, c)] ^ Z_HAND_HI[zh(i, c + d)];
    this.hand[i] = c + d;
  }

  private setSq(sq: number, p: number): void {
    const old = this.board[sq];
    if (old !== 0) {
      this.keyLo ^= Z_PIECE_LO[zp(old, sq)];
      this.keyHi ^= Z_PIECE_HI[zp(old, sq)];
    }
    if (p !== 0) {
      this.keyLo ^= Z_PIECE_LO[zp(p, sq)];
      this.keyHi ^= Z_PIECE_HI[zp(p, sq)];
    }
    this.board[sq] = p;
  }

  make(m: number): void {
    const from = mFrom(m);
    const to = mTo(m);
    const sign = this.side === 0 ? 1 : -1;
    if (from >= 81) {
      const t = from - 81;
      this.setSq(to, sign * t);
      this.handInc(this.side * 8 + t, -1);
      this.capStack[this.sp] = 0;
    } else {
      const p = this.board[from];
      const cap = this.board[to];
      this.capStack[this.sp] = cap;
      if (cap !== 0) {
        const ct = cap > 0 ? cap : -cap;
        this.handInc(this.side * 8 + (ct > PROMO ? ct - PROMO : ct), 1);
      }
      this.setSq(to, mPromo(m) ? p + sign * PROMO : p);
      this.setSq(from, 0);
      if (p * sign === K) this.king[this.side] = to;
    }
    this.side ^= 1;
    this.keyLo ^= Z_SIDE_LO;
    this.keyHi ^= Z_SIDE_HI;
    this.sp++;
    this.histLo[this.sp] = this.keyLo;
    this.histHi[this.sp] = this.keyHi;
  }

  unmake(m: number): void {
    this.sp--;
    this.side ^= 1;
    const from = mFrom(m);
    const to = mTo(m);
    const sign = this.side === 0 ? 1 : -1;
    const cap = this.capStack[this.sp];
    if (from >= 81) {
      this.board[to] = 0;
      this.hand[this.side * 8 + (from - 81)]++;
    } else {
      const p = this.board[to];
      this.board[from] = mPromo(m) ? p - sign * PROMO : p;
      this.board[to] = cap;
      if (cap !== 0) {
        const ct = cap > 0 ? cap : -cap;
        this.hand[this.side * 8 + (ct > PROMO ? ct - PROMO : ct)]--;
      }
      if (p * sign === K) this.king[this.side] = from;
    }
    this.keyLo = this.histLo[this.sp];
    this.keyHi = this.histHi[this.sp];
  }

  /** パス（null move。探索の枝刈りだけに使う）。 */
  makeNull(): void {
    this.side ^= 1;
    this.keyLo ^= Z_SIDE_LO;
    this.keyHi ^= Z_SIDE_HI;
    this.capStack[this.sp] = 0;
    this.sp++;
    this.histLo[this.sp] = this.keyLo;
    this.histHi[this.sp] = this.keyHi;
  }

  unmakeNull(): void {
    this.sp--;
    this.side ^= 1;
    this.keyLo = this.histLo[this.sp];
    this.keyHi = this.histHi[this.sp];
  }

  /** 探索の中で同じ局面（同じ手番）が前に出たか。 */
  repeated(): boolean {
    const lo = this.keyLo, hi = this.keyHi;
    for (let k = this.sp - 4; k >= 0; k -= 2) if (this.histLo[k] === lo && this.histHi[k] === hi) return true;
    return false;
  }

  /** side の駒が升 sq に利いているか。 */
  attacked(sq: number, side: number): boolean {
    const r0 = (sq / 9) | 0;
    const c0 = sq % 9;
    const sign = side === 0 ? 1 : -1;
    const board = this.board;
    // 8 方向: 隣の駒の 1 マスの利き、その先の走り駒
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        let r = r0 + dr;
        let c = c0 + dc;
        let dist = 1;
        while (r >= 0 && r < 9 && c >= 0 && c < 9) {
          const p = board[r * 9 + c];
          if (p !== 0) {
            if (p * sign > 0) {
              const code = p * sign;
              // 駒から升へ向かう方向（先手の向きに直す）
              const key = (-dr * sign + 1) * 3 + (-dc + 1);
              if (dist === 1 ? STEP_ATTACK[code][key] : SLIDE_ATTACK[code][key]) return true;
            }
            break;
          }
          r += dr;
          c += dc;
          dist++;
        }
      }
    }
    // 桂: 先手の桂は (r+2, c±1) から (r, c) に利く
    const kr = r0 + 2 * sign;
    if (kr >= 0 && kr < 9) {
      if (c0 > 0 && board[kr * 9 + c0 - 1] === sign * N) return true;
      if (c0 < 8 && board[kr * 9 + c0 + 1] === sign * N) return true;
    }
    return false;
  }

  inCheck(side = this.side): boolean {
    return this.attacked(this.king[side], side ^ 1);
  }

  /** 疑似合法手（王手放置は見ない）を buf に入れて数を返す。
   *  full = false のときは、成れる歩・角・飛の不成を省く（探索用。弱くなる手だけ）。 */
  genPseudo(buf: Int32Array, capturesOnly: boolean, full: boolean): number {
    let n = 0;
    const side = this.side;
    const sign = side === 0 ? 1 : -1;
    const board = this.board;
    const stepTo = STEP_TO[side];
    const raysOf = RAYS[side];
    for (let from = 0; from < 81; from++) {
      const p = board[from];
      if (p * sign <= 0) continue;
      const code = p * sign;
      const st = stepTo[code][from];
      for (let k = 0; k < st.length; k++) {
        const to = st[k];
        const t = board[to];
        if (t * sign > 0) continue;
        if (capturesOnly && t === 0) continue;
        n = addMove(buf, n, from, to, code, side, full);
      }
      const rays = raysOf[code][from];
      for (let j = 0; j < rays.length; j++) {
        const ray = rays[j];
        for (let k = 0; k < ray.length; k++) {
          const to = ray[k];
          const t = board[to];
          if (t * sign > 0) break;
          if (!capturesOnly || t !== 0) n = addMove(buf, n, from, to, code, side, full);
          if (t !== 0) break;
        }
      }
    }
    if (capturesOnly) return n;
    // 打つ手
    const hb = side * 8;
    let pawnFiles = 0;
    if (this.hand[hb + P] > 0) {
      for (let i = 0; i < 81; i++) if (board[i] === sign * P) pawnFiles |= 1 << (i % 9);
    }
    for (let t = R; t >= P; t--) {
      if (this.hand[hb + t] <= 0) continue;
      for (let to = 0; to < 81; to++) {
        if (board[to] !== 0) continue;
        const rel = side === 0 ? (to / 9) | 0 : 8 - ((to / 9) | 0);
        if ((t === P || t === L) && rel === 0) continue;
        if (t === N && rel <= 1) continue;
        if (t === P && pawnFiles & (1 << (to % 9))) continue; // 二歩
        n = pushMove(buf, n, mk(81 + t, to, 0));
      }
    }
    return n;
  }

  /** 指した直後（手番は相手）に、指した側の玉が取られないか・打ち歩詰めでないか。 */
  legalAfterMake(m: number): boolean {
    const mover = this.side ^ 1;
    if (this.attacked(this.king[mover], this.side)) return false;
    if (mFrom(m) === 81 + P) {
      // 打ち歩詰め: 歩で玉に王手し、相手に逃げ方がない
      const ahead = mTo(m) + (mover === 0 ? -9 : 9);
      if (ahead === this.king[this.side] && !this.hasLegal()) return false;
    }
    return true;
  }

  isLegal(m: number): boolean {
    this.make(m);
    const ok = this.legalAfterMake(m);
    this.unmake(m);
    return ok;
  }

  /** 手番側に合法手が 1 つでもあるか。 */
  hasLegal(): boolean {
    const buf = scratchBuf();
    const n = this.genPseudo(buf, false, false);
    for (let i = 0; i < n; i++) {
      const m = buf[i];
      this.make(m);
      // ここでは打ち歩詰めの判定はしない（再帰を避ける。歩以外の逃げ方があれば十分）
      const ok = !this.attacked(this.king[this.side ^ 1], this.side);
      this.unmake(m);
      if (ok) {
        releaseBuf();
        return true;
      }
    }
    releaseBuf();
    return false;
  }

  legalMoves(full = false): number[] {
    const buf = new Int32Array(MOVE_BUF);
    const n = this.genPseudo(buf, false, full);
    const out: number[] = [];
    for (let i = 0; i < n; i++) if (this.isLegal(buf[i])) out.push(buf[i]);
    return out;
  }

  /** 飛車角（龍馬）の利きの数。 */
  private mobility(sq: number, code: number, side: number): number {
    const rays = RAYS[side][code][sq];
    const sign = side === 0 ? 1 : -1;
    let m = 0;
    for (let j = 0; j < rays.length; j++) {
      const ray = rays[j];
      for (let k = 0; k < ray.length; k++) {
        const t = this.board[ray[k]];
        if (t * sign > 0) break;
        m++;
        if (t !== 0) break;
      }
    }
    return m;
  }

  /** 手番側から見た評価（歩 = 100）。 */
  evaluate(): number {
    let score = 0; // 先手から見た値
    const board = this.board;
    const kb = this.king[0];
    const kw = this.king[1];
    let defB = 0, defW = 0; // 玉の隣の守り駒
    let attOnB = 0, attOnW = 0; // 玉の近くの相手の攻め駒の重さ
    for (let i = 0; i < 81; i++) {
      const p = board[i];
      if (p === 0) continue;
      if (p > 0) {
        const code = p;
        let v = VALUE[code] + PST[code * 81 + i];
        if (code !== K) {
          if (isGuard(code)) {
            const d = DIST[i * 81 + kb];
            if (d === 1) {
              v += DEF_NEAR;
              defB++;
            } else if (d === 2) v += DEF_MID;
          }
          if (DIST[i * 81 + kw] <= 2) attOnW += ATT_BOARD[code];
          if (code === B || code === R || code === B + PROMO || code === R + PROMO) v += MOB_W * this.mobility(i, code, 0);
        }
        score += v;
      } else {
        const code = -p;
        let v = VALUE[code] + PST[code * 81 + (80 - i)];
        if (code !== K) {
          if (isGuard(code)) {
            const d = DIST[i * 81 + kw];
            if (d === 1) {
              v += DEF_NEAR;
              defW++;
            } else if (d === 2) v += DEF_MID;
          }
          if (DIST[i * 81 + kb] <= 2) attOnB += ATT_BOARD[code];
          if (code === B || code === R || code === B + PROMO || code === R + PROMO) v += MOB_W * this.mobility(i, code, 1);
        }
        score -= v;
      }
    }
    const hand = this.hand;
    for (let t = P; t <= R; t++) {
      const hb = hand[t], hw = hand[8 + t];
      score += (hb - hw) * HAND_VALUE[t];
      if (hb > 0) attOnW += ATT_HAND[t] + (t === P && hb > 1 ? 1 : 0);
      if (hw > 0) attOnB += ATT_HAND[t] + (t === P && hw > 1 ? 1 : 0);
    }
    // 玉の危なさ: 攻めの重さ＋玉の周りの相手の利き＋守り駒の不足。2 乗で効かせる。
    score -= this.kingDanger(kb, 1, attOnB, defB);
    score += this.kingDanger(kw, 0, attOnW, defW);
    return (this.side === 0 ? score : -score) + TEMPO;
  }

  private kingDanger(k: number, enemy: number, att: number, def: number): number {
    if (att === 0) return 0;
    const nb = NEIGHBORS[k];
    let holes = 0;
    for (let j = 0; j < nb.length; j++) if (this.attacked(nb[j], enemy)) holes++;
    const units = att + holes * 3 + (def < 2 ? (2 - def) * 2 : 0);
    return Math.min(1400, ((units * units * 9) / 10) | 0);
  }

  /** 駒の損得だけ（手番側から見る）。投了の判断に使う。 */
  material(): number {
    let score = 0;
    for (let i = 0; i < 81; i++) {
      const p = this.board[i];
      if (p === 0) continue;
      score += (p > 0 ? 1 : -1) * VALUE[p > 0 ? p : -p];
    }
    for (let t = P; t <= R; t++) score += (this.hand[t] - this.hand[8 + t]) * VALUE[t];
    return this.side === 0 ? score : -score;
  }
}

function pushMove(buf: Int32Array, n: number, m: number): number {
  if (n < buf.length) buf[n] = m;
  return n + 1;
}

// hasLegal 用の使い回しの手の置き場（入れ子に呼ばれても壊れないよう段ごとに持つ）
const scratch: Int32Array[] = [];
let scratchDepth = 0;
function scratchBuf(): Int32Array {
  if (!scratch[scratchDepth]) scratch[scratchDepth] = new Int32Array(MOVE_BUF);
  return scratch[scratchDepth++];
}
function releaseBuf(): void {
  scratchDepth--;
}

// ───────────────────────────────── 置換表（worker の中で探索をまたいで持ち越す。鍵の上位で確かめる）

const TT_BITS = 19;
const TT_SIZE = 1 << TT_BITS;
const TT_MASK = TT_SIZE - 1;
// 初めて探索するときに作る（8 MB。import しただけのプロセスでは持たない）
let ttKey = new Int32Array(0);
let ttMove = new Int32Array(0);
let ttScore = new Int32Array(0);
/** depth（8 ビット）| flag << 8（1 = 上限、2 = 下限、3 = ちょうど）| 世代 << 10。 */
let ttInfo = new Int32Array(0);
function ensureTT() {
  if (ttKey.length === TT_SIZE) return;
  ttKey = new Int32Array(TT_SIZE);
  ttMove = new Int32Array(TT_SIZE);
  ttScore = new Int32Array(TT_SIZE);
  ttInfo = new Int32Array(TT_SIZE);
}
let ttGen = 0;
const F_UPPER = 1, F_LOWER = 2, F_EXACT = 3;

function ttStore(lo: number, hi: number, depth: number, flag: number, score: number, move: number, ply: number) {
  const i = lo & TT_MASK;
  const info = ttInfo[i];
  if (ttKey[i] !== hi && info !== 0 && info >>> 10 === ttGen && (info & 255) > depth + 2) return;
  // 詰みの点は「この局面から何手」に直してしまう
  if (score >= MATE_BOUND) score += ply;
  else if (score <= -MATE_BOUND) score -= ply;
  if (move !== 0 || ttKey[i] !== hi) ttMove[i] = move; // 同じ局面で手がわからなければ前の手を残す
  ttKey[i] = hi;
  ttScore[i] = score;
  ttInfo[i] = (depth < 0 ? 0 : depth > 255 ? 255 : depth) | (flag << 8) | (ttGen << 10);
}

/** 置換表を空にする（テスト・自己対局で前の対局の記憶を持ち込まない）。 */
export function clearEngineCache(): void {
  ensureTT();
  ttKey.fill(0);
  ttMove.fill(0);
  ttScore.fill(0);
  ttInfo.fill(0);
}

// ───────────────────────────────── 探索

export type BeagleSearchOptions = {
  /** 考える時間の上限（ms）。 */
  timeMs: number;
  /** 強さの段階 1〜10（10 = 全力）。深さ・乱れ・見落としの既定を決める（maxDepth / noise を書けばそちらが勝つ）。 */
  level?: number;
  /** 読む深さの上限（level も maxDepth もなければ全力 = 時間いっぱい）。 */
  maxDepth?: number;
  /** 根の手に足す乱数の幅（既定 18 = 歩の 0.18 枚）。0 なら毎回同じ。 */
  noise?: number;
  /** 乱数（0..1）。テストで固定できる。 */
  rand?: () => number;
  /** 静止探索の深さの上限（既定 8）。 */
  qMax?: number;
};

export type BeagleSearchResult = {
  /** 選んだ手（USI）。合法手がなければ null。 */
  usi: string | null;
  /** 手番側から見た評価（歩 = 100）。±MATE 付近は詰み。 */
  score: number;
  /** 読み切った深さ。 */
  depth: number;
  nodes: number;
  /** 1 手詰めを見つけた。 */
  mateIn1: boolean;
  /** 時間切れで途中で打ち切った。 */
  timedOut: boolean;
  ms: number;
  /** 指す前の駒の損得（手番側から見る）。 */
  material: number;
  legalCount: number;
  /** 強さの段階で、わざと読みと違う手（見落とし）を選んだ。 */
  blunder?: boolean;
};

export const MATE_SCORE = MATE;
/** 詰みを読んだ評価か（このくらいより大きい／小さい）。 */
export const MATE_BOUND = MATE - 1000;

/** 強さの段階（1〜10）。depth = 読む深さの上限、noise = 根の手の乱れ（歩 = 100）、
 *  blunder = 読みを捨てて手当たり次第に指す確率（駒をただで取らせることがある）、timeCap = 考える時間の上限（ms）。 */
export const BEAGLE_LEVELS: ReadonlyArray<{ depth: number; noise: number; blunder: number; timeCap: number }> = [
  { depth: 1, noise: 450, blunder: 0.3, timeCap: 150 },
  { depth: 1, noise: 250, blunder: 0.15, timeCap: 200 },
  { depth: 2, noise: 160, blunder: 0.08, timeCap: 300 },
  { depth: 2, noise: 100, blunder: 0.04, timeCap: 400 },
  { depth: 3, noise: 70, blunder: 0.02, timeCap: 600 },
  { depth: 3, noise: 40, blunder: 0, timeCap: 800 },
  { depth: 4, noise: 25, blunder: 0, timeCap: 1500 },
  { depth: 5, noise: 15, blunder: 0, timeCap: 3000 },
  { depth: 7, noise: 8, blunder: 0, timeCap: 60_000 },
  { depth: MAX_DEPTH, noise: 4, blunder: 0, timeCap: 600_000 },
];

export function levelConfig(level: number) {
  const l = Math.max(1, Math.min(10, Math.round(Number.isFinite(level) ? level : 10)));
  return { level: l, ...BEAGLE_LEVELS[l - 1] };
}

class Abort extends Error {}

type RootMove = {
  m: number;
  /** 最後に読んだ点（手番側から）。exact でなければ上限。 */
  score: number;
  exact: boolean;
  pv: number[];
  bias: number;
};

class Searcher {
  nodes = 0;
  private bufs: Int32Array[] = [];
  private ords: Int32Array[] = [];
  private killers = new Int32Array(MAX_PLY * 2);
  private history = new Int32Array(2 * 88 * 81);
  private pvTable = new Int32Array(MAX_PLY * MAX_PLY);
  private pvLen = new Int32Array(MAX_PLY + 1);
  private quiets: Int32Array[] = [];
  constructor(
    public pos: Pos,
    private deadline: number,
    private qMax: number
  ) {
    for (let i = 0; i < MAX_PLY + 1; i++) {
      this.bufs.push(new Int32Array(MOVE_BUF));
      this.ords.push(new Int32Array(MOVE_BUF));
      this.quiets.push(new Int32Array(64));
    }
  }

  private tick() {
    if ((++this.nodes & 1023) === 0 && Date.now() > this.deadline) throw new Abort();
  }

  /** 並べ替えの点（大きいほど先）。 */
  orderScore(m: number, ply: number, ttm: number): number {
    if (m === ttm) return 1 << 30;
    const pos = this.pos;
    const from = mFrom(m);
    const to = mTo(m);
    const cap = pos.board[to];
    let s = 0;
    if (cap !== 0) {
      const attacker = from >= 81 ? 0 : Math.abs(pos.board[from]);
      s = 4_000_000 + VALUE[Math.abs(cap)] * 16 - (VALUE[attacker] >> 4);
      if (mPromo(m)) s += 2000;
      return s;
    }
    if (mPromo(m)) {
      const c = Math.abs(pos.board[from]);
      return 3_000_000 + VALUE[c + PROMO] - VALUE[c];
    }
    if (ply < MAX_PLY) {
      if (m === this.killers[ply * 2]) return 2_000_001;
      if (m === this.killers[ply * 2 + 1]) return 2_000_000;
    }
    return this.history[this.pos.side * 7128 + from * 81 + to];
  }

  private scoreMoves(buf: Int32Array, ord: Int32Array, n: number, ply: number, ttm: number) {
    for (let i = 0; i < n; i++) ord[i] = this.orderScore(buf[i], ply, ttm);
  }

  /** i 番目以降で一番点の高い手を i 番目に持ってくる（途中で切れることが多いので選択ソート）。 */
  private pick(buf: Int32Array, ord: Int32Array, i: number, n: number): number {
    let bi = i;
    let bo = ord[i];
    for (let j = i + 1; j < n; j++) {
      if (ord[j] > bo) {
        bo = ord[j];
        bi = j;
      }
    }
    if (bi !== i) {
      const m = buf[bi];
      buf[bi] = buf[i];
      buf[i] = m;
      ord[bi] = ord[i];
      ord[i] = bo;
    }
    return buf[i];
  }

  /** 指した直後に、その手が反則（自玉を取られる・打ち歩詰め）か。 */
  private illegalAfter(m: number): boolean {
    const pos = this.pos;
    if (pos.attacked(pos.king[pos.side ^ 1], pos.side)) return true;
    if (mFrom(m) === 81 + P) {
      const mover = pos.side ^ 1;
      const ahead = mTo(m) + (mover === 0 ? -9 : 9);
      if (ahead === pos.king[pos.side] && !pos.hasLegal()) return true;
    }
    return false;
  }

  negamax(depth: number, alpha: number, beta: number, ply: number, allowNull: boolean): number {
    const pos = this.pos;
    this.pvLen[ply] = ply;
    if (ply > 0 && pos.repeated()) return 0;
    const inCheck = pos.inCheck();
    if (inCheck && ply < MAX_PLY - 20) depth++; // 王手は延長
    if (depth <= 0 || ply >= MAX_PLY - 12) return this.qsearch(alpha, beta, ply, 0);
    this.tick();

    // 詰みまでの距離で窓を狭める
    const mAlpha = -MATE + ply, mBeta = MATE - ply - 1;
    if (alpha < mAlpha) alpha = mAlpha;
    if (beta > mBeta) beta = mBeta;
    if (alpha >= beta) return alpha;

    const pvNode = beta - alpha > 1;
    const lo = pos.keyLo, hi = pos.keyHi;
    const ti = lo & TT_MASK;
    let ttm = 0;
    if (ttKey[ti] === hi && ttInfo[ti] !== 0) {
      ttm = ttMove[ti];
      const info = ttInfo[ti];
      if (!pvNode && (info & 255) >= depth) {
        let s = ttScore[ti];
        if (s >= MATE_BOUND) s -= ply;
        else if (s <= -MATE_BOUND) s += ply;
        const flag = (info >> 8) & 3;
        if (flag === F_EXACT || (flag === F_LOWER && s >= beta) || (flag === F_UPPER && s <= alpha)) return s;
      }
    }

    let ev = 0;
    if (!inCheck) {
      ev = pos.evaluate();
      // 静的な null move（浅いところで大きく勝っていれば読まない）
      if (!pvNode && depth <= 3 && ev - 110 * depth >= beta && beta < MATE_BOUND && beta > -MATE_BOUND) return ev;
      // null move pruning（パスしても相手が追いつけないなら打ち切る）
      if (allowNull && !pvNode && depth >= 3 && ev >= beta && beta < MATE_BOUND && beta > -MATE_BOUND) {
        const r = 2 + (depth >= 7 ? 1 : 0);
        pos.makeNull();
        const s = -this.negamax(depth - 1 - r, -beta, -beta + 1, ply + 1, false);
        pos.unmakeNull();
        if (s >= beta) return s >= MATE_BOUND ? beta : s;
      }
    }

    const buf = this.bufs[ply];
    const ord = this.ords[ply];
    const n = Math.min(pos.genPseudo(buf, false, false), MOVE_BUF);
    this.scoreMoves(buf, ord, n, ply, ttm);
    const origAlpha = alpha;
    let best = -INF;
    let bestMove = 0;
    let legal = 0;
    let nQuiet = 0;
    const quiets = this.quiets[ply];
    const futile = !pvNode && !inCheck && depth <= 2 && ev + 140 * depth <= alpha;
    const lmpLimit = depth <= 3 && !pvNode && !inCheck ? [0, 10, 18, 32][depth] : 9999;
    for (let i = 0; i < n; i++) {
      const m = this.pick(buf, ord, i, n);
      const isQuiet = pos.board[mTo(m)] === 0 && !mPromo(m);
      pos.make(m);
      if (this.illegalAfter(m)) {
        pos.unmake(m);
        continue;
      }
      legal++;
      const givesCheck = pos.inCheck();
      if (isQuiet && !givesCheck && legal > 1 && best > -MATE_BOUND) {
        if (futile || nQuiet >= lmpLimit) {
          pos.unmake(m);
          continue;
        }
      }
      let s: number;
      if (legal === 1) {
        s = -this.negamax(depth - 1, -beta, -alpha, ply + 1, true);
      } else {
        let r = 0;
        if (depth >= 3 && isQuiet && !givesCheck && !inCheck && legal > 3 && ord[i] < 2_000_000) {
          r = 1 + (legal > 10 ? 1 : 0) + (depth >= 7 ? 1 : 0);
          if (pvNode) r--;
          if (r > depth - 2) r = depth - 2;
          if (r < 0) r = 0;
        }
        s = -this.negamax(depth - 1 - r, -alpha - 1, -alpha, ply + 1, true);
        if (s > alpha && r > 0) s = -this.negamax(depth - 1, -alpha - 1, -alpha, ply + 1, true);
        if (s > alpha && s < beta) s = -this.negamax(depth - 1, -beta, -alpha, ply + 1, true);
      }
      pos.unmake(m);
      if (isQuiet && nQuiet < 64) quiets[nQuiet++] = m;
      if (s > best) {
        best = s;
        bestMove = m;
        if (s > alpha) {
          alpha = s;
          // 読み筋
          const base = ply * MAX_PLY;
          this.pvTable[base + ply] = m;
          const cl = this.pvLen[ply + 1];
          for (let k = ply + 1; k < cl; k++) this.pvTable[base + k] = this.pvTable[(ply + 1) * MAX_PLY + k];
          this.pvLen[ply] = cl > ply + 1 ? cl : ply + 1;
          if (alpha >= beta) {
            if (isQuiet) {
              if (this.killers[ply * 2] !== m) {
                this.killers[ply * 2 + 1] = this.killers[ply * 2];
                this.killers[ply * 2] = m;
              }
              const side = pos.side;
              const bonus = depth * depth;
              for (let q = 0; q < nQuiet; q++) {
                const qm = quiets[q];
                const hi2 = side * 7128 + mFrom(qm) * 81 + mTo(qm);
                const h = this.history[hi2] + (qm === m ? bonus : -bonus);
                this.history[hi2] = h > 1_000_000 ? 1_000_000 : h < -1_000_000 ? -1_000_000 : h;
              }
            }
            break;
          }
        }
      }
    }
    if (legal === 0) return -MATE + ply; // 詰み（将棋に手詰まりの引き分けはない）
    if (best === -INF) return alpha; // 全部を枝刈りした
    ttStore(lo, hi, depth, best >= beta ? F_LOWER : best > origAlpha ? F_EXACT : F_UPPER, best, bestMove, ply);
    return best;
  }

  qsearch(alpha: number, beta: number, ply: number, qd: number): number {
    this.tick();
    this.pvLen[ply] = ply;
    const pos = this.pos;
    const check = pos.inCheck();
    const buf = this.bufs[ply];
    const ord = this.ords[ply];
    if (check) {
      // 王手されている: 全部の逃げ方を調べる（詰みを見逃さない）。深すぎれば打ち切る。
      if (qd >= this.qMax || ply >= MAX_PLY - 2) return pos.evaluate();
      const n = Math.min(pos.genPseudo(buf, false, false), MOVE_BUF);
      this.scoreMoves(buf, ord, n, MAX_PLY, 0);
      let best = -INF;
      let legal = 0;
      for (let i = 0; i < n; i++) {
        const m = this.pick(buf, ord, i, n);
        pos.make(m);
        if (this.illegalAfter(m)) {
          pos.unmake(m);
          continue;
        }
        legal++;
        const s = -this.qsearch(-beta, -alpha, ply + 1, qd + 1);
        pos.unmake(m);
        if (s > best) best = s;
        if (s > alpha) alpha = s;
        if (alpha >= beta) break;
      }
      return legal === 0 ? -MATE + ply : best;
    }
    const stand = pos.evaluate();
    if (stand >= beta) return stand;
    if (stand > alpha) alpha = stand;
    if (qd >= this.qMax || ply >= MAX_PLY - 2) return stand;
    const n = Math.min(pos.genPseudo(buf, true, false), MOVE_BUF);
    this.scoreMoves(buf, ord, n, MAX_PLY, 0);
    let best = stand;
    const opp = pos.side ^ 1;
    for (let i = 0; i < n; i++) {
      const m = this.pick(buf, ord, i, n);
      const to = mTo(m);
      const capV = VALUE[Math.abs(pos.board[to])];
      // 取る駒の価値が小さすぎて届かない手は省く（デルタ枝刈り）
      if (stand + capV + 500 < alpha && !mPromo(m)) continue;
      // 損な取り合い（安い駒を高い駒で取り、取り返される）は省く
      const attV = VALUE[Math.abs(pos.board[mFrom(m)])];
      if (capV + 50 < attV && pos.attacked(to, opp)) continue;
      pos.make(m);
      if (pos.attacked(pos.king[pos.side ^ 1], pos.side)) {
        pos.unmake(m);
        continue;
      }
      const s = -this.qsearch(-beta, -alpha, ply + 1, qd + 1);
      pos.unmake(m);
      if (s > best) best = s;
      if (s > alpha) alpha = s;
      if (alpha >= beta) break;
    }
    return best;
  }

  /** 根の 1 手を窓 (alpha, beta) で読む（指してから）。読み筋は rm.pv に入れる。 */
  private rootChild(rm: RootMove, depth: number, alpha: number, beta: number, first: boolean): number {
    const pos = this.pos;
    pos.make(rm.m);
    let s: number;
    if (first) {
      s = -this.negamax(depth - 1, -beta, -alpha, 1, true);
    } else {
      s = -this.negamax(depth - 1, -alpha - 1, -alpha, 1, true);
      if (s > alpha && s < beta) s = -this.negamax(depth - 1, -beta, -alpha, 1, true);
    }
    pos.unmake(rm.m);
    if (s > alpha && s < beta) {
      const pv = [rm.m];
      for (let k = 1; k < this.pvLen[1]; k++) pv.push(this.pvTable[MAX_PLY + k]);
      rm.pv = pv;
    } else if (!rm.pv.length || rm.pv[0] !== rm.m) rm.pv = [rm.m];
    return s;
  }

  /** 根の 1 回の深さ。multiPv 本の手の点をちょうどに、残りは上限だけ。bias（乱れ）は根の点に足して比べる。
   *  読み終えた手の数を返す（途中で時間切れなら Abort を投げる。それまでの手の点は rms に入っている）。 */
  rootIteration(rms: RootMove[], depth: number, multiPv: number, prevBest: number, done: { count: number }) {
    done.count = 0;
    for (let idx = 0; idx < rms.length; idx++) {
      const rm = rms[idx];
      // 今までに読んだ手のうち、multiPv 番目の点（その手は窓の下限）
      let kth = -INF;
      if (idx >= multiPv) {
        const sc = rms.slice(0, idx).map((r) => r.score + r.bias).sort((a, b) => b - a);
        kth = sc[multiPv - 1];
      }
      let s: number;
      if (idx === 0 && multiPv === 1 && depth >= 4 && Math.abs(prevBest) < MATE_BOUND) {
        // アスピレーション: 前の深さの点の近くから。外れたら広げる。
        let delta = 60;
        let a = prevBest - rm.bias - delta, b = prevBest - rm.bias + delta;
        for (;;) {
          s = this.rootChild(rm, depth, a, b, true);
          if (s <= a) a = Math.max(-INF, a - delta * 3);
          else if (s >= b) b = Math.min(INF, b + delta * 3);
          else break;
          delta *= 3;
          if (delta > 2000) {
            a = -INF;
            b = INF;
          }
        }
        rm.exact = true;
      } else if (idx < multiPv) {
        s = this.rootChild(rm, depth, -INF, INF, true);
        rm.exact = true;
      } else {
        const a = kth - rm.bias;
        s = this.rootChild(rm, depth, a, INF, false);
        rm.exact = s > a;
      }
      rm.score = s;
      done.count = idx + 1;
    }
  }
}

function initialOrder(s: Searcher, moves: number[]): number[] {
  const ttm = (() => {
    const pos = s.pos;
    const ti = pos.keyLo & TT_MASK;
    return ttKey[ti] === pos.keyHi && ttInfo[ti] !== 0 ? ttMove[ti] : 0;
  })();
  return moves
    .map((m) => ({ m, o: s.orderScore(m, MAX_PLY, ttm) }))
    .sort((a, b) => b.o - a.o)
    .map((x) => x.m);
}

type RootRun = {
  rms: RootMove[];
  depth: number;
  timedOut: boolean;
  nodes: number;
  /** 読みかけの深さで、先頭（前の最善）より良いとわかった手（multiPv = 1 のとき）。 */
  partialBest: RootMove | null;
};

/** 反復深化（根）。rms は点の高い順に並べて返す（読み切った深さの結果）。 */
function runRoot(
  sfen: string,
  moves: number[],
  o: { deadline: number; maxDepth: number; multiPv: number; qMax: number; bias?: (m: number) => number; stopEarly?: boolean; t0: number }
): RootRun {
  ensureTT();
  ttGen = (ttGen + 1) & 0x3fffff;
  const s = new Searcher(Pos.fromSfen(sfen)!, o.deadline, o.qMax);
  let rms: RootMove[] = initialOrder(s, moves).map((m) => ({ m, score: -INF, exact: false, pv: [m], bias: o.bias ? o.bias(m) : 0 }));
  const multiPv = Math.max(1, Math.min(o.multiPv, rms.length));
  let completed: RootMove[] | null = null;
  let depthDone = 0;
  let timedOut = false;
  let partialBest: RootMove | null = null;
  let prevBest = 0;
  for (let depth = 1; depth <= o.maxDepth; depth++) {
    const work = rms.map((r) => ({ ...r, pv: r.pv.slice() }));
    const done = { count: 0 };
    try {
      s.rootIteration(work, depth, multiPv, prevBest, done);
    } catch (e) {
      if (!(e instanceof Abort)) throw e;
      timedOut = true;
      // 途中まで: 先頭（前の最善）を読み終えていて、それより良い手があればそれを使う
      if (multiPv === 1 && done.count > 0 && completed) {
        let b = work[0];
        for (let i = 1; i < done.count; i++) if (work[i].exact && work[i].score + work[i].bias > b.score + b.bias) b = work[i];
        partialBest = b;
      } else if (!completed && done.count > 0) {
        // 1 手目の深さも読み切れなかった: 読めた分だけ
        completed = work.slice(0, done.count).sort((a, b) => b.score + b.bias - (a.score + a.bias)).concat(rms.slice(done.count));
      }
      break;
    }
    // 次の深さは今回の点の順に（点の同じものは前の順）
    work.sort((a, b) => b.score + b.bias - (a.score + a.bias));
    rms = work;
    completed = work;
    depthDone = depth;
    prevBest = work[0].score + work[0].bias;
    partialBest = null;
    // 詰みを読み切ったら終わり（multiPv の時はその本数ぶん詰み・詰まされが決まったら）
    if (multiPv === 1 && Math.abs(work[0].score) >= MATE_BOUND) break;
    const el = Date.now() - o.t0;
    if (Date.now() > o.deadline) {
      timedOut = depth < o.maxDepth;
      break;
    }
    // analyze: 次の深さを読み切れそうにないなら止める（読みかけは使わないので）
    if (o.stopEarly && el > (o.deadline - o.t0) * 0.45) break;
  }
  if (!completed) completed = rms;
  return { rms: completed, depth: depthDone, timedOut, nodes: s.nodes, partialBest };
}

/** ビーグルの 1 手を選ぶ。 */
export function beagleSearch(sfen: string, opts: BeagleSearchOptions): BeagleSearchResult {
  const t0 = Date.now();
  const pos = Pos.fromSfen(sfen);
  const empty = (legalCount: number, material: number): BeagleSearchResult => ({
    usi: null, score: -MATE, depth: 0, nodes: 0, mateIn1: false, timedOut: false, ms: Date.now() - t0, material, legalCount,
  });
  if (!pos) return empty(0, 0);
  const material = pos.material();
  const rand = opts.rand ?? Math.random;
  const lv = opts.level != null ? levelConfig(opts.level) : null;
  const noiseW = opts.noise ?? lv?.noise ?? 18;
  const maxDepth = Math.max(1, Math.min(MAX_DEPTH, opts.maxDepth ?? lv?.depth ?? MAX_DEPTH));
  const timeMs = Math.max(10, lv ? Math.min(opts.timeMs, lv.timeCap) : opts.timeMs);
  const deadline = t0 + timeMs;
  const moves = pos.legalMoves(false);
  if (moves.length === 0) return empty(0, material);

  // 見落とし（弱い段階だけ）: 読みを捨てて手当たり次第に指す
  if (lv && lv.blunder > 0 && moves.length > 1 && rand() < lv.blunder) {
    const m = moves[Math.floor(rand() * moves.length)];
    return { usi: moveUsi(m), score: 0, depth: 0, nodes: 0, mateIn1: false, timedOut: false, ms: Date.now() - t0, material, legalCount: moves.length, blunder: true };
  }

  // 1 手詰め（必ず指す）
  for (const m of moves) {
    pos.make(m);
    const mate = !pos.hasLegal();
    pos.unmake(m);
    if (mate) {
      return { usi: moveUsi(m), score: MATE - 1, depth: 1, nodes: moves.length, mateIn1: true, timedOut: false, ms: Date.now() - t0, material, legalCount: moves.length };
    }
  }

  const noise = new Map<number, number>();
  for (const m of moves) noise.set(m, Math.floor(rand() * (noiseW + 1)));
  const run = runRoot(sfen, moves, {
    deadline, maxDepth, multiPv: 1, qMax: opts.qMax ?? 8, t0,
    bias: (m) => noise.get(m) ?? 0,
  });
  // 詰みの読みには乱れを足さない（詰ます手・逃げる手を乱れで捨てない）
  let best = run.partialBest ?? run.rms[0];
  const mateLine = run.rms.find((r) => r.exact && r.score >= MATE_BOUND);
  if (mateLine) best = mateLine;
  else if (Math.abs(best.score) >= MATE_BOUND) {
    const top = [...run.rms].filter((r) => r.score > -INF).sort((a, b) => b.score - a.score)[0];
    if (top) best = top;
  }
  return {
    usi: moveUsi(best.m),
    score: best.score === -INF ? 0 : best.score,
    depth: run.depth,
    nodes: run.nodes,
    mateIn1: false,
    timedOut: run.timedOut,
    ms: Date.now() - t0,
    material,
    legalCount: moves.length,
  };
}

/** すぐ指せる 1 手（worker が落ちた・時間切れのとき）: 1 手読み＋取り合いだけ、100ms まで。 */
export function beagleQuickMove(sfen: string): string | null {
  return beagleSearch(sfen, { timeMs: 100, maxDepth: 1, noise: 0, qMax: 4 }).usi;
}

/** この探索器の合法手（テストで tsshogi と突き合わせる。full = 不成も全部）。 */
export function engineLegalUsi(sfen: string, full = true): string[] {
  const pos = Pos.fromSfen(sfen);
  return pos ? pos.legalMoves(full).map(moveUsi) : [];
}

// ───────────────────────────────── 分析（コーチ用）

export type AnalyzeOptions = {
  /** 考える時間の上限（ms）。 */
  timeMs: number;
  /** 上位の何手を返すか（既定 1）。onlyMoves があればその全部。 */
  multiPv?: number;
  /** この手（USI）だけを読む（例: 指した手の評価）。合法でない手は moves に入らず invalid に入る。 */
  onlyMoves?: string[];
  /** 読む深さの上限（既定は時間いっぱい）。 */
  maxDepth?: number;
  /** 静止探索の深さの上限（既定 8）。 */
  qMax?: number;
};

export type AnalyzeLine = {
  usi: string;
  /** 手番側（この局面で指す側）から見た評価（歩 = 100）。|score| >= MATE_BOUND は詰み（MATE_SCORE - 手数）。 */
  score: number;
  /** 詰みの手数（正 = 手番側が詰ます、負 = 詰まされる。この手を含む手数）。詰みでなければ null。 */
  mate: number | null;
  /** 読み筋（この手から）。 */
  pv: string[];
};

export type AnalyzeResult = {
  /** 点の高い順（multiPv 本、onlyMoves ならその手の全部）。 */
  lines: AnalyzeLine[];
  /** 読み切った深さ。 */
  depth: number;
  nodes: number;
  ms: number;
  timedOut: boolean;
  /** この局面の合法手の数（0 なら手番側は詰んでいる）。 */
  legalCount: number;
  /** onlyMoves のうち合法でなかった手。 */
  invalid: string[];
};

function mateOf(score: number): number | null {
  if (score >= MATE_BOUND) return MATE - score;
  if (score <= -MATE_BOUND) return -(MATE + score);
  return null;
}

/** 局面を分析する: 上位 multiPv 手の評価と読み筋（乱れなし）。 */
export function analyze(sfen: string, opts: AnalyzeOptions): AnalyzeResult {
  const t0 = Date.now();
  const pos = Pos.fromSfen(sfen);
  const out = (lines: AnalyzeLine[], depth: number, nodes: number, timedOut: boolean, legalCount: number, invalid: string[]): AnalyzeResult => ({
    lines, depth, nodes, ms: Date.now() - t0, timedOut, legalCount, invalid,
  });
  if (!pos) return out([], 0, 0, false, 0, opts.onlyMoves ?? []);
  const all = pos.legalMoves(true);
  let moves = all;
  const invalid: string[] = [];
  if (opts.onlyMoves) {
    const set = new Set<number>();
    for (const u of opts.onlyMoves) {
      const m = parseUsi(u);
      if (m >= 0 && all.includes(m)) set.add(m);
      else invalid.push(u);
    }
    moves = [...set];
  } else {
    // 成れるのに成らない歩・角・飛は読まない（損なだけ）。ただし一手もなくならないように。
    const reduced = pos.legalMoves(false);
    if (reduced.length) moves = reduced;
  }
  if (moves.length === 0) return out([], 0, 0, false, all.length, invalid);
  const multiPv = opts.onlyMoves ? moves.length : Math.max(1, Math.min(opts.multiPv ?? 1, moves.length));
  const run = runRoot(sfen, moves, {
    deadline: t0 + Math.max(10, opts.timeMs),
    maxDepth: Math.max(1, Math.min(MAX_DEPTH, opts.maxDepth ?? MAX_DEPTH)),
    multiPv,
    qMax: opts.qMax ?? 8,
    stopEarly: true,
    t0,
  });
  const lines = run.rms.slice(0, multiPv).map((r) => ({
    usi: moveUsi(r.m),
    score: r.score === -INF ? 0 : r.score,
    mate: mateOf(r.score),
    pv: r.pv.map(moveUsi),
  }));
  return out(lines, run.depth, run.nodes, run.timedOut, all.length, invalid);
}
