/** 出演者・運営と紛らわしい名前（なりすましよけ）。ネタ帳の名前と、会員の表示名で使う。
 *  空白・記号・見えない文字・全角半角・大文字小文字・ひらがなとカタカナの違いを無視して、含んでいたら使えない。 */
const RESERVED_NAMES = ["ドリキン", "drikin", "どりきん", "松尾", "matsuo", "西川善司", "善司", "zenji", "backspace", "バックスペース", "運営", "管理者", "公式", "bguru", "ビーグル"];
const key = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}\p{C}\p{Default_Ignorable_Code_Point}]/gu, "")
    .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));

export function isReservedMemberName(name: string): boolean {
  const k = key(name);
  return RESERVED_NAMES.some((r) => k.includes(key(r)));
}
export const RESERVED_NAME_ERROR = "番組の出演者や運営と紛らわしい名前は使えません";
