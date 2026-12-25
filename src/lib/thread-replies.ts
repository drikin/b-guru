/** 投稿を開いたとき、届いた返信の一覧に、待っている間に自分が送った返信を足す。
 *  shown = 今出ている返信、seeded = 開いた時点で出ていた返信の id。
 *  seeded にあって届いた一覧に無いものは、消された返信なので残さない。 */
export function mergeLoadedReplies<T extends { id: number }>(loaded: T[], shown: T[], seeded: ReadonlySet<number>): T[] {
  const have = new Set(loaded.map((r) => r.id));
  const mine = shown.filter((r) => !have.has(r.id) && !seeded.has(r.id));
  return mine.length ? [...loaded, ...mine] : loaded;
}

/** 仮の返信（tempId）を、送れた返信に置き換える。届いた一覧に先に入っていたら、仮の方を消すだけ。 */
export function settleReply<T extends { id: number }>(shown: T[], tempId: number, real: T): T[] {
  return shown.some((r) => r.id === real.id)
    ? shown.filter((r) => r.id !== tempId)
    : shown.map((r) => (r.id === tempId ? real : r));
}
