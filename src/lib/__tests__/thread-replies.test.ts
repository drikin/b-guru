import { describe, expect, it } from "vitest";
import { mergeLoadedReplies, settleReply } from "../thread-replies";

const r = (id: number, text = `返信 ${id}`, authorId = "me") => ({ id, text, authorId });
const ids = (l: { id: number }[]) => l.map((x) => x.id);
const none = new Set<number>();

describe("mergeLoadedReplies — 中身が届いても、自分の返信を消さない・二重に出さない", () => {
  it("待っている間に何も送っていなければ、届いた一覧そのまま（中身も新しい方）", () => {
    const loaded = [r(1, "新"), r(2)];
    expect(mergeLoadedReplies(loaded, [r(1, "旧")], new Set([1]), none)).toBe(loaded);
  });
  it("送れた返信も、送信中の返信も、後ろに残る", () => {
    expect(ids(mergeLoadedReplies([r(1)], [r(1), r(7)], new Set([1]), none))).toEqual([1, 7]);
    expect(ids(mergeLoadedReplies([r(1)], [r(1), r(999)], new Set([1]), new Set([999])))).toEqual([1, 999]);
  });
  it("一覧から開き直して、開いた時点で送信中だったものも残る", () => {
    expect(ids(mergeLoadedReplies([r(1)], [r(1), r(999)], new Set([1, 999]), new Set([999])))).toEqual([1, 999]);
  });
  it("届いた一覧に本物が入っていたら、仮の方は出さない", () => {
    expect(ids(mergeLoadedReplies([r(1), r(7, "はい")], [r(1), r(999, "はい")], new Set([1]), new Set([999])))).toEqual([1, 7]);
  });
  it("前からある同じ文や、ほかの人の同じ文を、本物と取り違えない", () => {
    expect(ids(mergeLoadedReplies([r(1, "はい")], [r(1, "はい"), r(999, "はい")], new Set([1]), new Set([999])))).toEqual([1, 999]);
    expect(ids(mergeLoadedReplies([r(7, "はい", "you")], [r(999, "はい")], none, new Set([999])))).toEqual([7, 999]);
  });
  it("同じ文を 2 つ送信中で、1 つだけ届いていたら、もう 1 つは残る", () => {
    expect(ids(mergeLoadedReplies([r(7, "はい")], [r(998, "はい"), r(999, "はい")], none, new Set([998, 999])))).toEqual([7, 999]);
  });
  it("開いた時点にあって届いた一覧に無い返信は、消されたもの", () => {
    expect(ids(mergeLoadedReplies([r(2)], [r(1), r(2)], new Set([1, 2]), none))).toEqual([2]);
  });
});

describe("settleReply — 送れた返信を画面に入れる", () => {
  it("同じ場所で置き換える", () => {
    expect(ids(settleReply([r(1), r(999), r(3)], 999, r(7)))).toEqual([1, 7, 3]);
  });
  it("本物が先に届いていたら、仮だけ消す", () => {
    expect(ids(settleReply([r(1), r(7), r(999)], 999, r(7)))).toEqual([1, 7]);
  });
  it("仮も本物も無ければ足す（同じ文の別の返信を本物と見なして、仮を消していたとき）", () => {
    expect(ids(settleReply([r(1)], 999, r(7)))).toEqual([1, 7]);
  });
});
