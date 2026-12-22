// 入力欄の案内文を 1 行に収める（ドリキン 2026-12-22「レイアウト崩れて嫌」）。
//
// Mantine の autosize は、空の欄の高さを「案内文が入っているもの」として測る。欄が狭い（横並びの
// チャット・スマホ・DM の小さい窓）と案内文が折り返し、その分だけ欄が 2〜3 行に伸びていた。
// 欄の幅に入るいちばん長い文を選ぶ: 全文 → 終わりの（…）を取った文 → それも入らなければ「…」で切る。

/** 長い順の候補。配列で渡したときはその順（長い → 短い）に、最後の文の（…）を取ったものを足す。 */
export function placeholderCandidates(p: string | readonly string[]): string[] {
  const list = typeof p === "string" ? [p] : [...p];
  const last = list[list.length - 1] ?? "";
  const bare = last.replace(/\s*[（(][^（）()]*[）)]$/, "").trim();
  if (bare && bare !== last) list.push(bare);
  return list;
}

/** `width` に入る最初の候補。どれも入らなければ、いちばん短い文を「…」で切る。 */
export function fitPlaceholder(candidates: readonly string[], width: number, measure: (s: string) => number): string {
  for (const c of candidates) if (measure(c) <= width) return c;
  const chars = Array.from(candidates[candidates.length - 1] ?? "");
  while (chars.length > 0 && measure(chars.join("") + "…") > width) chars.pop();
  return chars.length > 0 ? chars.join("").trimEnd() + "…" : "";
}
