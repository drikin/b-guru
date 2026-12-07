/* ☗ 将棋コーチ — ビーグル戦の人の手を判定して帯に載せ、終局で段階を更新する（DB と実況のつなぎ）。
 *   判定そのものは judge.ts（純関数）。ここは読み書きだけ。 */
import { pool } from "../db";
import type { Side } from "../shogi-rules";
import { judgeMove, type CoachInput, type CoachNote } from "./judge";
import { acplOf, updateSkill } from "./skill";

/** はじめての人の段階（ビーグルは段階 3 の強さ。勝てば最大 2 段ずつ上がる）。 */
export const DEFAULT_LEVEL = 3;

export type CoachProfile = { uid: string; level: number; acplEma: number | null; games: number; seen: Record<string, number> };

export async function loadProfile(uid: string): Promise<CoachProfile> {
  const r = await pool.query(`SELECT level, acpl_ema, games, seen FROM shogi_coach_profiles WHERE uid = $1`, [uid]);
  const row = r.rows[0];
  if (!row) return { uid, level: DEFAULT_LEVEL, acplEma: null, games: 0, seen: {} };
  return { uid, level: Number(row.level), acplEma: row.acpl_ema == null ? null : Number(row.acpl_ema), games: Number(row.games), seen: (row.seen ?? {}) as Record<string, number> };
}

async function bumpSeen(uid: string, key: string): Promise<void> {
  await pool.query(
    `INSERT INTO shogi_coach_profiles (uid, seen) VALUES ($1, jsonb_build_object($2::text, 1))
     ON CONFLICT (uid) DO UPDATE SET
       seen = shogi_coach_profiles.seen || jsonb_build_object($2::text, COALESCE((shogi_coach_profiles.seen->>$2)::int, 0) + 1),
       updated_at = now()`,
    [uid, key]
  );
}

/** 人の 1 手を判定し、損を記録する。言うことがあれば一言（なければ null）。 */
export async function coachMove(input: Omit<CoachInput, "level" | "seen"> & { gameId: number; uid: string }): Promise<CoachNote | null> {
  const prof = await loadProfile(input.uid);
  const note = judgeMove({ ...input, level: prof.level, seen: prof.seen });
  const loss = input.evalBefore != null && input.evalAfter != null ? Math.max(0, input.evalBefore - input.evalAfter) : null;
  await pool.query(
    `INSERT INTO shogi_coach_moves (game_id, ply, uid, loss, grade, kind, text, best_usi, best_label)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (game_id, ply) DO UPDATE SET loss = EXCLUDED.loss, grade = EXCLUDED.grade, kind = EXCLUDED.kind,
       text = EXCLUDED.text, best_usi = EXCLUDED.best_usi, best_label = EXCLUDED.best_label`,
    [input.gameId, input.ply, input.uid, loss, note?.grade ?? null, note?.kind ?? null, note?.text ?? null, input.bestUsi, input.bestLabel]
  );
  if (note?.seenKey) await bumpSeen(input.uid, note.seenKey);
  return note;
}

/** 終局: 1 局の ACPL と勝ち負けで段階を更新する（1 局 1 回だけ）。更新後の段階を返す（更新しなければ null）。 */
export async function coachGameEnded(g: { gameId: number; uid: string; side: Side; result: Side | "draw" | null }): Promise<number | null> {
  const moves = await pool.query(`SELECT loss FROM shogi_coach_moves WHERE game_id = $1 AND uid = $2 AND loss IS NOT NULL`, [g.gameId, g.uid]);
  const losses = moves.rows.map((r) => Number(r.loss));
  const prof = await loadProfile(g.uid);
  // ヒントを 3 回以上使った勝ちは、段階を上げる勝ちに数えない（自分の力で勝てたら上げる）。
  const hints = await pool.query(`SELECT COALESCE(SUM(count), 0)::int AS n FROM shogi_coach_hints WHERE game_id = $1`, [g.gameId]);
  const won = g.result === g.side && Number(hints.rows[0]?.n ?? 0) < 3;
  const next = updateSkill({ level: prof.level, acplEma: prof.acplEma, games: prof.games }, { acpl: acplOf(losses), won, moves: losses.length });
  const mark = await pool.query(
    `INSERT INTO shogi_coach_games (game_id, uid, acpl, won, level_before, level_after) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (game_id) DO NOTHING RETURNING game_id`,
    [g.gameId, g.uid, acplOf(losses), won, prof.level, next.level]
  );
  if (mark.rowCount === 0) return null;
  await pool.query(
    `INSERT INTO shogi_coach_profiles (uid, level, acpl_ema, games) VALUES ($1, $2, $3, 1)
     ON CONFLICT (uid) DO UPDATE SET level = EXCLUDED.level, acpl_ema = EXCLUDED.acpl_ema,
       games = shogi_coach_profiles.games + 1, updated_at = now()`,
    [g.uid, next.level, losses.length >= 10 ? next.acplEma : prof.acplEma]
  );
  return next.level;
}
