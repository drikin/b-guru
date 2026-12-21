/* 左の列（メニュー）の並び順と非表示をサーバに覚える（2026-12-20 オーナー: どの端末でも同じに）。
 * 1 人 1 行（user_nav_layout）。後から保存した方が勝つ。空の並び（既定に戻す）も 1 行として覚え、
 * ほかの端末の古い並びで上書きされないようにする。行が無い人は、端末の並びを最初の 1 回だけ上げる（page.tsx）。 */
import { pool } from "./db";
import type { NavLayout } from "./nav-layout";

const KEY_RE = /^[a-z0-9_-]{1,40}$/;
export const MAX_NAV_KEYS = 100;

function keys(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string" || !KEY_RE.test(v) || out.includes(v)) continue;
    out.push(v);
    if (out.length >= MAX_NAV_KEYS) break;
  }
  return out;
}

/** 送られた並びを整える（純粋関数）。形が違えば null。 */
export function normalizeNavLayout(raw: unknown): NavLayout | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { order?: unknown; hidden?: unknown };
  const order = keys(r.order);
  const hidden = keys(r.hidden);
  if (!order || !hidden) return null;
  return { order, hidden };
}

export async function getNavLayoutRow(email: string): Promise<{ layout: NavLayout; updatedAt: string } | null> {
  const r = await pool.query(`SELECT layout, updated_at FROM user_nav_layout WHERE email = $1`, [email]);
  if (r.rows.length === 0) return null;
  const layout = normalizeNavLayout(r.rows[0].layout) ?? { order: [], hidden: [] };
  return { layout, updatedAt: new Date(r.rows[0].updated_at).toISOString() };
}

export async function putNavLayout(email: string, layout: NavLayout): Promise<string> {
  const r = await pool.query(
    `INSERT INTO user_nav_layout (email, layout, updated_at) VALUES ($1, $2::jsonb, now())
     ON CONFLICT (email) DO UPDATE SET layout = EXCLUDED.layout, updated_at = now()
     RETURNING updated_at`,
    [email, JSON.stringify(layout)]
  );
  return new Date(r.rows[0].updated_at).toISOString();
}

/** 行を消す（覚えていない状態に戻す）。自動確認の後片付け用。 */
export async function deleteNavLayout(email: string): Promise<void> {
  await pool.query(`DELETE FROM user_nav_layout WHERE email = $1`, [email]);
}
