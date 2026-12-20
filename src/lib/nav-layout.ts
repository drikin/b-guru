/**
 * 左の列（メニュー）の並び順と表示・非表示（2026-12-20 オーナー「左サイドバーをユーザーが個別に順番や表示非表示をカスタマイズできる」）。
 *
 * この端末のブラウザに保存する（localStorage）。並べていない項目は既定の順で後ろに続き、
 * 新しく増えた項目も自動で出る。タイムラインは隠せない（戻る場所がなくなるため）。
 */
export interface NavLayout {
  order: string[];
  hidden: string[];
}

export const NAV_LAYOUT_KEY = "bguru-nav-layout";
export const NAV_ALWAYS_SHOWN = "feed";

export function parseNavLayout(raw: string | null | undefined): NavLayout {
  try {
    const v = JSON.parse(raw ?? "");
    const ok = (a: unknown): string[] => (Array.isArray(a) ? a.filter((x): x is string => typeof x === "string").slice(0, 100) : []);
    return { order: ok(v?.order), hidden: ok(v?.hidden) };
  } catch {
    return { order: [], hidden: [] };
  }
}

/** 既定の並び（defaults）に保存した順を当てる。保存にない項目は既定の位置関係のまま後ろへ。 */
export function orderNavKeys(defaults: string[], layout: NavLayout): string[] {
  const known = new Set(defaults);
  const head = layout.order.filter((k, i) => known.has(k) && layout.order.indexOf(k) === i);
  const seen = new Set(head);
  return [...head, ...defaults.filter((k) => !seen.has(k))];
}

export function visibleNavKeys(defaults: string[], layout: NavLayout): string[] {
  const hidden = new Set(layout.hidden);
  return orderNavKeys(defaults, layout).filter((k) => k === NAV_ALWAYS_SHOWN || !hidden.has(k));
}

export function moveNavKey(keys: string[], key: string, delta: number): string[] {
  const i = keys.indexOf(key);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= keys.length) return keys;
  const next = keys.slice();
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

export function loadNavLayout(): NavLayout {
  try {
    return parseNavLayout(localStorage.getItem(NAV_LAYOUT_KEY));
  } catch {
    return { order: [], hidden: [] };
  }
}

export function saveNavLayout(layout: NavLayout | null): void {
  try {
    if (!layout || (layout.order.length === 0 && layout.hidden.length === 0)) localStorage.removeItem(NAV_LAYOUT_KEY);
    else localStorage.setItem(NAV_LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    /* 保存できない環境（プライベートブラウズなど）では、この画面の間だけ効く */
  }
}
