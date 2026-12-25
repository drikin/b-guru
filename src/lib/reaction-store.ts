/**
 * 投稿ごとのリアクション。届いたときに、変わった投稿の列だけを描き直すための置き場（2026-12-25）。
 * 前は一覧全体で 1 つの state だったので、過去の投稿が 50 件届くたびに、画面の全部のカードを描き直していた。
 */
export type Reaction = { emoji: string; count: number; mine: boolean; reactors: string[] };

const NONE: Reaction[] = [];

const same = (a: Reaction[], b: Reaction[]) =>
  a.length === b.length &&
  a.every((x, i) => {
    const y = b[i];
    return x.emoji === y.emoji && x.count === y.count && x.mine === y.mine && x.reactors.length === y.reactors.length && x.reactors.every((n, j) => n === y.reactors[j]);
  });

export function createReactionStore() {
  let map = new Map<number, Reaction[]>();
  const listeners = new Map<number, Set<() => void>>();
  const tell = (id: number) => listeners.get(id)?.forEach((f) => f());
  const get = (id: number) => map.get(id) ?? NONE;
  return {
    /** 無ければ、いつも同じ空の配列 */
    get,
    /** サーバの返事で丸ごと置き換える（返事に無い投稿は空になる）。中身が変わった投稿にだけ知らせる。 */
    setAll(next: Map<number, Reaction[]>) {
      const prev = map;
      map = new Map();
      const changed: number[] = [];
      for (const [id, list] of next) {
        const old = prev.get(id) ?? NONE;
        const keep = same(old, list);
        map.set(id, keep ? old : list);
        if (!keep) changed.push(id);
      }
      for (const [id, old] of prev) if (!next.has(id) && old.length) changed.push(id);
      changed.forEach(tell);
    },
    /** 1 件だけ（押したとき） */
    setFor(id: number, list: Reaction[]) {
      map = new Map(map).set(id, list);
      tell(id);
    },
    subscribe(id: number, f: () => void) {
      let set = listeners.get(id);
      if (!set) listeners.set(id, (set = new Set()));
      set.add(f);
      return () => {
        set.delete(f);
        if (!set.size && listeners.get(id) === set) listeners.delete(id);
      };
    },
    /** 聞いている数（テスト用） */
    listening: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
  };
}
export type ReactionStore = ReturnType<typeof createReactionStore>;
