import { describe, expect, it } from "vitest";
import { mergeLoadedReplies, settleReply } from "../thread-replies";

const r = (id: number, text = "") => ({ id, text });
const ids = (l: { id: number }[]) => l.map((x) => x.id);

describe("mergeLoadedReplies — 中身が届く前に送った返信を消さない", () => {
  it("待っている間に何も送っていなければ、届いた一覧そのまま（中身も新しい方）", () => {
    const loaded = [r(1, "新"), r(2)];
    expect(mergeLoadedReplies(loaded, [r(1, "旧")], new Set([1]))).toBe(loaded);
  });
  it("送った返信（仮でも本物でも）は後ろに残る", () => {
    expect(ids(mergeLoadedReplies([r(1)], [r(1), r(999)], new Set([1])))).toEqual([1, 999]);
  });
  it("届いた一覧にもう入っていれば、二重にしない", () => {
    expect(ids(mergeLoadedReplies([r(1), r(5)], [r(1), r(5)], new Set([1])))).toEqual([1, 5]);
  });
  it("開いた時点にあって届いた一覧に無い返信は、消されたもの", () => {
    expect(ids(mergeLoadedReplies([r(2)], [r(1), r(2)], new Set([1, 2])))).toEqual([2]);
  });
});

describe("settleReply — 仮の返信を本物に", () => {
  it("同じ場所で置き換える", () => {
    expect(settleReply([r(1), r(999), r(3)], 999, r(7, "本物"))).toEqual([r(1), r(7, "本物"), r(3)]);
  });
  it("本物が先に届いていたら、仮だけ消す", () => {
    expect(ids(settleReply([r(1), r(7), r(999)], 999, r(7)))).toEqual([1, 7]);
  });
  it("仮が無ければ（別の投稿に移った後）何も変えない", () => {
    expect(ids(settleReply([r(1)], 999, r(7)))).toEqual([1]);
  });
});
