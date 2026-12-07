/* ☗ 練習問題（詰将棋・手筋）の API — /api/shogi/puzzles/…（Web）と /api/agent/shogi/puzzles/…（アプリ）。
 *
 *   GET  puzzles/next            → { puzzle, stats }（段階と最近の結果で難しさを決め、まだ開いていない問題から）
 *   POST puzzles/{id}/move       { moves: [攻め方の手…] }（最初からの自分の手を全部。最後が今指した手）
 *                                → { result: continue | solved | wrong | unknown, text, sfen, last_move, legal_moves, left, stats? }
 *   POST puzzles/{id}/hint       { moves } → { text, tier }（押すたびに詳しく、3 段まで）
 *   POST puzzles/{id}/answer     { moves } → { text, line }（答えを見る = 解けなかった扱い）
 *
 * 対局ではないので「サイト全体で 1 局ずつ」やチャットのカードとは関係ない。記録は shogi_coach_puzzles（本人だけ）。
 * 答え合わせ: 詰将棋は作ったときの手順（line）と同じなら読まずに進め、違う手は worker で読む（n 手以内に詰むなら正解）。
 * 手筋は指した手を読んで、最善との差が 150 点以内なら正解。 */
import { pool } from "../db";
import { legalUsi, type Side } from "../shogi-rules";
import { ShogiError, type Actor } from "../shogi";
import { beagleAnalyze, beagleTsumeStep } from "../shogi-beagle-think";
import { bestLabel } from "../shogi-commentary-core";
import { Pos, parseUsi, MATE_BOUND } from "../shogi-engine";
import { loadProfile } from "./store";
import { sfenOf } from "./tsume";
import {
  pickProblem,
  problemById,
  promptOf,
  puzzleHint,
  puzzleTier,
  sideToMoveOf,
  wrongText,
  PUZZLE_HINT_TIERS,
  type Problem,
  type PuzzleRecord,
} from "./puzzles";

export const TESUJI_SLACK = 150;
/** 攻め方の手の数の上限（7 手詰でも 4 手）。 */
const MAX_MOVES = 4;
/** 手順外れの答え合わせの結果を覚えておく（同じ要求の繰り返しで読み直さない）。 */
const stepCache = new Map<string, Awaited<ReturnType<typeof beagleTsumeStep>>>();
async function cachedStep(sfen: string, usi: string, left: number) {
  const k = `${sfen}|${usi}|${left}`;
  if (stepCache.has(k)) return stepCache.get(k)!;
  const r = await beagleTsumeStep(sfen, usi, left);
  if (r) {
    if (stepCache.size >= 2000) stepCache.delete(stepCache.keys().next().value!);
    stepCache.set(k, r);
  }
  return r;
}

export type PuzzleDto = {
  id: string;
  kind: Problem["kind"];
  /** 詰将棋の手数（手筋は 1）。 */
  n: number;
  tier: number;
  sfen: string;
  side: Side;
  prompt: string;
  legal_moves: string[];
};

export type PuzzleStats = { solved: number; streak: number; tier: number };

export type PuzzleMoveOut = {
  result: "continue" | "solved" | "wrong" | "unknown";
  text: string;
  /** 今の局面（continue = 玉方が応じたあと、solved = 詰んだ・指したあと、wrong = 指す前のまま）。 */
  sfen: string;
  last_move: { usi: string; label: string } | null;
  legal_moves: string[];
  /** 詰将棋の残りの手数（攻め方の手を含む）。 */
  left: number;
  stats?: PuzzleStats;
};

function toDto(p: Problem): PuzzleDto {
  return {
    id: p.id,
    kind: p.kind,
    n: p.kind === "tsume" ? p.n : 1,
    tier: p.tier,
    sfen: p.sfen,
    side: sideToMoveOf(p.sfen),
    prompt: promptOf(p),
    legal_moves: legalUsi(p.sfen),
  };
}

function apply(sfen: string, usis: string[]): string {
  const pos = Pos.fromSfen(sfen);
  if (!pos) return sfen;
  for (const u of usis) pos.make(parseUsi(u));
  return sfenOf(pos);
}

function label(sfen: string, usi: string, lastUsi: string | null): string {
  return bestLabel(sfen, usi, lastUsi) ?? usi;
}

function cleanMoves(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > MAX_MOVES) return null;
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== "string" || !/^(?:[1-9][a-i][1-9][a-i]\+?|[PLNSGBR]\*[1-9][a-i])$/.test(x)) return null;
    out.push(x);
  }
  return out;
}

async function recentRecords(uid: string): Promise<{ recent: PuzzleRecord[]; solved: Set<string>; seen: Set<string>; streak: number; solvedCount: number }> {
  const q = await pool.query(
    `SELECT problem_id, tier, solved, clean, gave_up, finished_at FROM shogi_coach_puzzles WHERE uid = $1 ORDER BY started_at DESC LIMIT 1000`,
    [uid]
  );
  const rows = q.rows as { problem_id: string; tier: number; solved: boolean; clean: boolean; gave_up: boolean; finished_at: Date | null }[];
  const solved = new Set(rows.filter((r) => r.solved).map((r) => r.problem_id));
  const seen = new Set(rows.map((r) => r.problem_id));
  // 結果が出たもの（解いた・答えを見た）の新しい 8 件を古い順に
  const done = rows.filter((r) => r.finished_at).slice(0, 8).reverse();
  const recent = done.map((r) => ({ tier: Number(r.tier), solved: r.solved && !r.gave_up, clean: r.clean, gaveUp: r.gave_up }));
  let streak = 0;
  for (const r of rows.filter((r) => r.finished_at)) {
    if (r.solved && r.clean && !r.gave_up) streak++;
    else break;
  }
  return { recent, solved, seen, streak, solvedCount: solved.size };
}

async function stats(uid: string): Promise<PuzzleStats> {
  const [p, r] = await Promise.all([loadProfile(uid), recentRecords(uid)]);
  return { solved: r.solvedCount, streak: r.streak, tier: puzzleTier(p.level, r.recent) };
}

export async function nextPuzzle(actor: Actor): Promise<{ puzzle: PuzzleDto; stats: PuzzleStats }> {
  const [profile, rec] = await Promise.all([loadProfile(actor.userId), recentRecords(actor.userId)]);
  const tier = puzzleTier(profile.level, rec.recent);
  const p = pickProblem(tier, { solved: rec.solved, seen: rec.seen });
  if (!p) throw new ShogiError(404, "no_puzzle", "問題がまだありません");
  // 指してみた・ヒントを見たのに解かずに次へ進んだ問題は「解けなかった」に数える（難しさを下げる材料）
  await pool.query(
    `UPDATE shogi_coach_puzzles SET gave_up = true, finished_at = now()
      WHERE uid = $1 AND finished_at IS NULL AND (tries > 0 OR hints > 0) AND problem_id <> $2`,
    [actor.userId, p.id]
  );
  await pool.query(
    `INSERT INTO shogi_coach_puzzles (uid, problem_id, tier) VALUES ($1, $2, $3)
     ON CONFLICT (uid, problem_id) DO UPDATE SET tier = $3, tries = 0, hints = 0, hint_at = 0, hint_step = 0, clean = false, gave_up = false,
       started_at = now(), finished_at = NULL`,
    [actor.userId, p.id, p.tier]
  );
  return { puzzle: toDto(p), stats: { solved: rec.solvedCount, streak: rec.streak, tier } };
}

function mustProblem(id: string): Problem {
  const p = problemById(id);
  if (!p) throw new ShogiError(404, "not_found", "その問題はありません");
  return p;
}

/** before = 最後の攻め方の手を指す直前の局面（手の名前を付けるため）。 */
type Walk =
  | { ok: true; sfen: string; before: string; left: number; lastUsi: string | null; onLine: boolean; mated: false }
  | { ok: true; sfen: string; before: string; left: number; lastUsi: string; onLine: boolean; mated: true }
  | { ok: false; sfen: string; left: number; lastUsi: string | null; reason: "illegal" | "not_check" | "no_mate" | "unknown"; onLine: boolean };

/** 詰将棋を最初から moves のとおりに進める（攻め方の手ごとに答え合わせ、玉方は最善の応手）。 */
async function walkTsume(p: Extract<Problem, { kind: "tsume" }>, moves: string[]): Promise<Walk> {
  let sfen = p.sfen;
  let left = p.n;
  let lastUsi: string | null = null;
  let onLine = true;
  let before = sfen;
  for (let i = 0; i < moves.length; i++) {
    const mv = moves[i];
    before = sfen;
    if (left < 1) return { ok: false, sfen, left, lastUsi, reason: "illegal", onLine };
    if (onLine && p.line[i * 2] === mv) {
      const reply = p.line[i * 2 + 1];
      if (reply === undefined) return { ok: true, sfen: apply(sfen, [mv]), before, left: 0, lastUsi: mv, onLine, mated: true };
      sfen = apply(sfen, [mv, reply]);
      left -= 2;
      lastUsi = reply;
      continue;
    }
    onLine = false;
    const st = await cachedStep(sfen, mv, left);
    if (!st) return { ok: false, sfen, left, lastUsi, reason: "unknown", onLine };
    if (!st.ok) return { ok: false, sfen, left, lastUsi, reason: st.reason, onLine };
    if (st.mated) return { ok: true, sfen: st.sfenAfter, before, left: 0, lastUsi: mv, onLine, mated: true };
    sfen = st.sfenReply;
    left = st.left;
    lastUsi = st.reply;
  }
  return { ok: true, sfen, before, left, lastUsi, onLine, mated: false };
}

async function finish(uid: string, id: string, gaveUp: boolean): Promise<void> {
  await pool.query(
    `UPDATE shogi_coach_puzzles
        SET solved = solved OR (finished_at IS NULL AND NOT $3), gave_up = gave_up OR (finished_at IS NULL AND $3),
            clean = CASE WHEN finished_at IS NULL AND NOT $3 THEN (tries = 0 AND hints = 0 AND NOT gave_up) ELSE clean END,
            finished_at = COALESCE(finished_at, now())
      WHERE uid = $1 AND problem_id = $2`,
    [uid, id, gaveUp]
  );
}

async function ensureRow(uid: string, p: Problem): Promise<void> {
  await pool.query(
    `INSERT INTO shogi_coach_puzzles (uid, problem_id, tier) VALUES ($1, $2, $3) ON CONFLICT (uid, problem_id) DO NOTHING`,
    [uid, p.id, p.tier]
  );
}

export async function puzzleMove(actor: Actor, id: string, body: Record<string, unknown>): Promise<PuzzleMoveOut> {
  const p = mustProblem(id);
  const moves = cleanMoves(body.moves);
  if (!moves || moves.length === 0) throw new ShogiError(400, "bad_moves", "手が読めません");
  await ensureRow(actor.userId, p);

  if (p.kind === "tesuji") {
    if (moves.length !== 1) throw new ShogiError(400, "bad_moves", "手筋の問題は 1 手です");
    const usi = moves[0];
    if (!legalUsi(p.sfen).includes(usi)) return wrong(actor, p, p.sfen, null, 1, "illegal");
    let good = usi === p.answer;
    if (!good) {
      const a = await beagleAnalyze(p.sfen, { onlyMoves: [usi], maxDepth: 5, timeMs: 1500 });
      const sc = a?.lines[0]?.score;
      if (sc == null) return wrong(actor, p, p.sfen, null, 1, "unknown");
      good = sc >= p.score - TESUJI_SLACK || sc >= MATE_BOUND;
    }
    if (!good) return wrong(actor, p, p.sfen, null, 1, "weak");
    await finish(actor.userId, p.id, false);
    // 続きの読み筋（答えの手順）を見せる
    const shown = usi === p.answer ? p.line.slice(0, 3) : [usi];
    const labels = lineLabels(p.sfen, shown, null);
    const after = apply(p.sfen, [usi]);
    return {
      result: "solved",
      text: `⭕ 正解だわん！ ${labels.join(" ")}${usi === p.answer && shown.length > 1 ? " で得をするわん" : ""}`,
      sfen: after,
      last_move: { usi, label: labels[0] ?? usi },
      legal_moves: [],
      left: 0,
      stats: await stats(actor.userId),
    };
  }

  const w = await walkTsume(p, moves);
  if (!w.ok) {
    // それまでの手が正しくて最後の手だけ違う、が普通。途中の手が違えば最初からやり直してもらう。
    return wrong(actor, p, w.sfen, w.lastUsi, w.left, w.reason);
  }
  if (w.mated) {
    await finish(actor.userId, p.id, false);
    const lastLabel = label(w.before, w.lastUsi, null);
    return {
      result: "solved",
      text: `⭕ 詰みだわん！ ${p.n}手詰め、正解`,
      sfen: w.sfen,
      last_move: { usi: w.lastUsi, label: lastLabel },
      legal_moves: [],
      left: 0,
      stats: await stats(actor.userId),
    };
  }
  const mine = moves[moves.length - 1];
  const beforeMine = w.before;
  const mineLabel = label(beforeMine, mine, null);
  const replyLabel = w.lastUsi ? label(apply(beforeMine, [mine]), w.lastUsi, mine) : "";
  return {
    result: "continue",
    text: `${mineLabel} ${replyLabel}。あと ${w.left} 手だわん`,
    sfen: w.sfen,
    last_move: w.lastUsi ? { usi: w.lastUsi, label: replyLabel } : null,
    legal_moves: legalUsi(w.sfen),
    left: w.left,
  };
}

function lineLabels(sfen: string, usis: string[], lastUsi: string | null): string[] {
  const out: string[] = [];
  let s = sfen;
  let last = lastUsi;
  for (const u of usis) {
    out.push(label(s, u, last));
    s = apply(s, [u]);
    last = u;
  }
  return out;
}

async function wrong(
  actor: Actor,
  p: Problem,
  sfen: string,
  lastUsi: string | null,
  left: number,
  reason: "illegal" | "not_check" | "no_mate" | "weak" | "unknown"
): Promise<PuzzleMoveOut> {
  if (reason !== "unknown") {
    await pool.query(`UPDATE shogi_coach_puzzles SET tries = tries + 1 WHERE uid = $1 AND problem_id = $2 AND finished_at IS NULL`, [actor.userId, p.id]);
  }
  return {
    result: reason === "unknown" ? "unknown" : "wrong",
    text: `❌ ${wrongText(p.kind, reason)}`,
    sfen,
    last_move: lastUsi ? { usi: lastUsi, label: "" } : null,
    legal_moves: legalUsi(sfen),
    left,
  };
}

/** 今の局面での正解の手（詰将棋で手順から外れたら、小さい上限で読み直す）。 */
async function currentAnswer(p: Problem, moves: string[]): Promise<{ sfen: string; answer: string | null; lastUsi: string | null }> {
  if (p.kind === "tesuji") return { sfen: p.sfen, answer: p.answer, lastUsi: null };
  const w = await walkTsume(p, moves);
  if (!w.ok || w.mated) return { sfen: w.sfen, answer: null, lastUsi: w.lastUsi };
  // 手順から外れた局面は読まない（サーバのスレッドを使わない）: 考え方だけのヒントにする
  return { sfen: w.sfen, answer: w.onLine ? (p.line[moves.length * 2] ?? null) : null, lastUsi: w.lastUsi };
}

export async function puzzleHintFor(actor: Actor, id: string, body: Record<string, unknown>): Promise<{ text: string; tier: number }> {
  const p = mustProblem(id);
  const moves = cleanMoves(body.moves ?? []) ?? [];
  await ensureRow(actor.userId, p);
  // 段は攻め方の手ごとに 1 から（2 手目で初めて押したら考え方から）。hints は合計（一発で解けたかに使う）
  const q = await pool.query(
    `UPDATE shogi_coach_puzzles
        SET hints = hints + 1,
            hint_step = CASE WHEN hint_at = $3 THEN LEAST(hint_step + 1, $4) ELSE 1 END,
            hint_at = $3
      WHERE uid = $1 AND problem_id = $2 RETURNING hint_step`,
    [actor.userId, p.id, moves.length, PUZZLE_HINT_TIERS]
  );
  const tier = Number(q.rows[0]?.hint_step ?? 1);
  const cur = await currentAnswer(p, moves);
  const answerLabel = cur.answer ? label(cur.sfen, cur.answer, cur.lastUsi) : null;
  return { text: puzzleHint(p, tier, { sfen: cur.sfen, answer: cur.answer, answerLabel }), tier };
}

export async function puzzleAnswer(actor: Actor, id: string, body: Record<string, unknown>): Promise<{ text: string; line: { usi: string; label: string }[]; sfen: string }> {
  const p = mustProblem(id);
  void body;
  await ensureRow(actor.userId, p);
  await finish(actor.userId, p.id, true);
  const usis = p.kind === "tsume" ? p.line : p.line.slice(0, 3);
  const labels = lineLabels(p.sfen, usis, null);
  return {
    text: `答えは ${labels.join(" ")}${p.kind === "tsume" ? " まで、詰みだわん" : " だわん"}`,
    line: usis.map((u, i) => ({ usi: u, label: labels[i] })),
    sfen: p.sfen,
  };
}

/** 本番 API の振り分け（path = ["puzzles", id?, action?]）。 */
export async function handlePuzzles(
  method: string,
  path: string[],
  actor: Actor,
  readBody: () => Promise<Record<string, unknown> | null>
): Promise<{ status: number; body: unknown } | null> {
  const [, id, action, ...rest] = path;
  if (rest.length > 0) return null;
  if (id === "next" && !action && method === "GET") return { status: 200, body: await nextPuzzle(actor) };
  if (!id || !/^[0-9a-f]{10}$/.test(id) || method !== "POST") return null;
  const b = (await readBody()) ?? {};
  switch (action) {
    case "move":
      return { status: 200, body: await puzzleMove(actor, id, b) };
    case "hint":
      return { status: 200, body: await puzzleHintFor(actor, id, b) };
    case "answer":
      return { status: 200, body: await puzzleAnswer(actor, id, b) };
    default:
      return null;
  }
}
