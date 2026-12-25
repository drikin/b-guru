type Reply = { id: number; authorId: string; text: string };

/** 投稿を開いたとき、届いた返信の一覧に、まだ入っていない自分の返信を足す。
 *  shown = 今出ている返信、seeded = 開いた時点で出ていた返信の id、sending = 送信中の仮の返信の id。
 *  - 送信中のものは残す。ただし届いた一覧に同じ人・同じ文の新しい返信があれば、それが本物なので仮の方を出さない
 *  - 待っている間に送れたもの（seeded に無い）は残す
 *  - seeded にあって届いた一覧に無いものは、消された返信なので残さない */
export function mergeLoadedReplies<T extends Reply>(
  loaded: T[],
  shown: T[],
  seeded: ReadonlySet<number>,
  sending: ReadonlySet<number>
): T[] {
  const have = new Set(loaded.map((r) => r.id));
  const fresh = loaded.filter((r) => !seeded.has(r.id) && !shown.some((s) => s.id === r.id));
  const keep = shown.filter((r) => {
    if (have.has(r.id)) return false;
    if (!sending.has(r.id)) return !seeded.has(r.id);
    const real = fresh.findIndex((f) => f.authorId === r.authorId && f.text === r.text);
    if (real < 0) return true;
    fresh.splice(real, 1); // 同じ文を 2 つ送っていたら、1 つずつ対応させる
    return false;
  });
  return keep.length ? [...loaded, ...keep] : loaded;
}

/** 送れた返信を画面に入れる: 仮の返信（tempId）があれば置き換え、もう本物があれば仮だけ消し、どちらも無ければ足す。
 *  その投稿を開いているときだけ呼ぶこと。 */
export function settleReply<T extends { id: number }>(shown: T[], tempId: number, real: T): T[] {
  if (shown.some((r) => r.id === real.id)) return shown.filter((r) => r.id !== tempId);
  if (shown.some((r) => r.id === tempId)) return shown.map((r) => (r.id === tempId ? real : r));
  return [...shown, real];
}
