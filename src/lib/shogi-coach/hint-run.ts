/* ☗ ヒント — POST games/{id}/hint（ビーグル戦の自分の番だけ）。押すたびに 1 段ずつ詳しく、帯に 🎓 で出す。 */
import { pool } from "../db";
import { sideToMove } from "../shogi-rules";
import { beagleSide, loadGame, ShogiError, type Actor } from "../shogi";
import { beagleAnalyze } from "../shogi-beagle-think";
import { bestLabel } from "../shogi-commentary-core";
import { publishCoachText } from "../shogi-commentary";
import { MATE_BOUND } from "../shogi-engine";
import { hintFor, passSfen, HINT_TIERS } from "./hint";

/** ヒントの読みにかける時間（ms）。 */
export const HINT_TIME_MS = 900;

export async function coachHint(actor: Actor, id: number): Promise<{ text: string; tier: number; ply: number }> {
  const r = await loadGame(id);
  if (!r) throw new ShogiError(404, "not_found", "見つかりません");
  const bSide = beagleSide(r);
  if (r.status !== "active" || !bSide) throw new ShogiError(409, "not_available", "ヒントはビーグルとの対局中だけ使えます");
  const me = r.black_uid === actor.userId ? "black" : r.white_uid === actor.userId ? "white" : null;
  if (!me || me === bSide) throw new ShogiError(403, "forbidden", "対局している人だけ使えます");
  if (sideToMove(r.ply) !== me) throw new ShogiError(409, "not_your_turn", "自分の番に使えます");

  const q = await pool.query(
    `INSERT INTO shogi_coach_hints (game_id, ply, count) VALUES ($1, $2, 1)
     ON CONFLICT (game_id, ply) DO UPDATE SET count = LEAST(shogi_coach_hints.count + 1, $3) RETURNING count`,
    [id, r.ply, HINT_TIERS]
  );
  const tier = Number(q.rows[0].count);

  const best = await beagleAnalyze(r.sfen, { timeMs: HINT_TIME_MS, multiPv: 1 });
  const line = best?.lines[0] ?? null;
  // 「何もしなければ取られる駒」: 相手の番にして最善手が駒を取るか（王手をかけている局面では調べない）。
  const threat = tier === 1 ? await beagleAnalyze(passSfen(r.sfen), { timeMs: 300, multiPv: 1 }) : null;
  const threatLine = threat?.lines[0];
  const text = hintFor(tier, {
    sfen: r.sfen,
    side: me,
    ply: r.ply,
    bestUsi: line?.usi ?? null,
    bestLabel: line ? bestLabel(r.sfen, line.usi, r.last_usi) : null,
    mate: line && line.mate != null && Math.abs(line.score) >= MATE_BOUND ? line.mate : null,
    // 相手に取られて 2 歩以上損する手だけを「狙われている」とみなす
    threatUsi: threatLine && threatLine.score >= 200 ? threatLine.usi : null,
  });
  await publishCoachText(id, r.ply, text, r.last_label ?? "");
  return { text, tier, ply: r.ply };
}

/** 1 局で押したヒントの回数（段階の更新に使う）。 */
export async function hintsUsed(gameId: number): Promise<number> {
  const q = await pool.query(`SELECT COALESCE(SUM(count), 0)::int AS n FROM shogi_coach_hints WHERE game_id = $1`, [gameId]);
  return Number(q.rows[0]?.n ?? 0);
}
