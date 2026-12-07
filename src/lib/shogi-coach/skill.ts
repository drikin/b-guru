/* ☗ 腕前の見積もり — 1 局の平均の損（ACPL）と勝ち負けから段階（1〜10）を決める（純関数）。
 *   段階はコーチの言い方（閾値）とビーグルの強さの両方に使う。急に変えないように前の段階とならす。 */

/** ACPL（cp）→ その 1 局の段階。 */
export function levelFromAcpl(acpl: number): number {
  const steps = [600, 450, 350, 270, 210, 160, 120, 90, 65]; // これより大きければその段階
  for (let i = 0; i < steps.length; i++) if (acpl > steps[i]) return i + 1;
  return 10;
}

export type SkillUpdate = { level: number; acplEma: number };

/**
 * 1 局終えたあとの段階。
 *   - ACPL は指数平滑（前 0.7・今回 0.3）。損の大きい 1 局で急に下がらない。
 *   - 勝ったら +1、大差で負けたら（投了・詰まされた かつ ACPL が段階の目安より大きい）-1 の寄せ。
 *   - 段階の変化は 1 局で、勝てば +2 まで、それ以外は ±1 まで。
 */
export function updateSkill(prev: { level: number; acplEma: number | null; games: number }, game: { acpl: number | null; won: boolean; moves: number }): SkillUpdate {
  if (game.acpl == null || game.moves < 10) return { level: prev.level, acplEma: prev.acplEma ?? 0 };
  const ema = prev.acplEma == null || prev.games === 0 ? game.acpl : prev.acplEma * 0.7 + game.acpl * 0.3;
  let target = levelFromAcpl(ema);
  if (game.won) target = Math.max(target, prev.level + 1);
  // 勝ったら最大 2 段（強い人が早く手応えのある相手に届く）。それ以外は 1 段ずつ。
  const maxUp = game.won ? 2 : 1;
  const step = Math.max(-1, Math.min(maxUp, target - prev.level));
  const level = Math.max(1, Math.min(10, prev.level + step));
  return { level, acplEma: Math.round(ema) };
}

/** 1 局の ACPL（人の手の損の平均）。損は 0〜1500 に丸める（詰み絡みの極端な値で平均が壊れない）。 */
export function acplOf(losses: number[]): number | null {
  if (losses.length === 0) return null;
  const sum = losses.reduce((a, l) => a + Math.max(0, Math.min(1500, l)), 0);
  return Math.round(sum / losses.length);
}
