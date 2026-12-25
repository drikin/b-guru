import { describe, it, expect, vi } from "vitest";
import { createReactionStore, type Reaction } from "@/lib/reaction-store";

const up = (count: number, reactors = ["あ"]): Reaction[] => [{ emoji: "👍", count, mine: false, reactors }];

describe("投稿ごとのリアクション", () => {
  it("届いた返事で、中身が変わった投稿にだけ知らせる", () => {
    const s = createReactionStore();
    s.setAll(new Map([[1, up(1)], [2, up(1)]]));
    const one = vi.fn();
    const two = vi.fn();
    const three = vi.fn();
    s.subscribe(1, one);
    s.subscribe(2, two);
    s.subscribe(3, three);
    const before = s.get(1);
    s.setAll(new Map([[1, up(1)], [2, up(2)], [3, up(1)]]));
    expect(one).not.toHaveBeenCalled();
    expect(s.get(1)).toBe(before);
    expect(two).toHaveBeenCalledTimes(1);
    expect(three).toHaveBeenCalledTimes(1);
    expect(s.get(2)[0].count).toBe(2);
  });
  it("人数が同じでも、付けた人・自分の印・絵文字が変われば知らせる", () => {
    for (const next of [up(1, ["い"]), [{ ...up(1)[0], mine: true }], [{ ...up(1)[0], emoji: "🎉" }]]) {
      const s = createReactionStore();
      s.setAll(new Map([[1, up(1)]]));
      const f = vi.fn();
      s.subscribe(1, f);
      s.setAll(new Map([[1, next]]));
      expect(f).toHaveBeenCalledTimes(1);
      expect(s.get(1)).toEqual(next);
    }
  });
  it("返事に無い投稿は空になる（前と同じ）", () => {
    const s = createReactionStore();
    s.setAll(new Map([[1, up(1)]]));
    const f = vi.fn();
    s.subscribe(1, f);
    s.setAll(new Map());
    expect(f).toHaveBeenCalledTimes(1);
    expect(s.get(1)).toEqual([]);
    expect(s.get(1)).toBe(s.get(99));
  });
  it("押した投稿だけに知らせ、やめたら知らせない・残らない", () => {
    const s = createReactionStore();
    const a = vi.fn();
    const b = vi.fn();
    const offA = s.subscribe(1, a);
    const offB = s.subscribe(2, b);
    s.setFor(1, up(5));
    expect([a.mock.calls.length, b.mock.calls.length]).toEqual([1, 0]);
    offA();
    s.setFor(1, up(6));
    expect(a).toHaveBeenCalledTimes(1);
    offA();
    offB();
    expect(s.listening()).toBe(0);
  });
});
