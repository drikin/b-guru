/** 画面を離れた後や、次を開いた後に届いた返事を捨てるための札。
 *  start() で新しい札を取り、返事が届いたら札がまだ有効かを確かめてから画面に出す。
 *  次の start() か cancel()（画面を閉じた）で、前の札は無効になる。 */
export type LatestOnly = {
  start: () => () => boolean;
  /** 今の札が続いている間だけ有効（札は替えない）。開いている間に始めた別の仕事に使う。 */
  peek: () => () => boolean;
  cancel: () => void;
};

export function createLatestOnly(): LatestOnly {
  let current = 0;
  const whileAt = (mine: number) => () => mine === current;
  return {
    start: () => whileAt(++current),
    peek: () => whileAt(current),
    cancel() {
      current++;
    },
  };
}
