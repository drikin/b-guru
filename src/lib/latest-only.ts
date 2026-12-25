/** 画面を離れた後や、次を開いた後に届いた返事を捨てるための札。
 *  start() で新しい札を取り、返事が届いたら札がまだ有効かを確かめてから画面に出す。
 *  次の start() か cancel()（画面を閉じた）で、前の札は無効になる。 */
export type LatestOnly = { start: () => () => boolean; cancel: () => void };

export function createLatestOnly(): LatestOnly {
  let current = 0;
  return {
    start() {
      const mine = ++current;
      return () => mine === current;
    },
    cancel() {
      current++;
    },
  };
}
