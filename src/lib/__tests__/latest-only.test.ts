import { describe, expect, it } from "vitest";
import { createLatestOnly } from "../latest-only";

describe("createLatestOnly — 遅れて届いた返事を捨てる", () => {
  it("開いたままなら有効（何度確かめても変わらない）", () => {
    const l = createLatestOnly();
    const a = l.start();
    expect([a(), a()]).toEqual([true, true]);
  });
  it("閉じた後は無効", () => {
    const l = createLatestOnly();
    const a = l.start();
    l.cancel();
    expect(a()).toBe(false);
  });
  it("次を開いたら、前は無効・次は有効（同じ投稿の開き直しも）", () => {
    const l = createLatestOnly();
    const a = l.start();
    const b = l.start();
    expect([a(), b()]).toEqual([false, true]);
  });
  it("閉じてから開き直しても、閉じる前の返事は無効のまま", () => {
    const l = createLatestOnly();
    const a = l.start();
    l.cancel();
    l.cancel(); // popstate と hashchange の両方が来る
    const b = l.start();
    expect([a(), b()]).toEqual([false, true]);
  });
  it("peek は札を替えず、次を開くか閉じると無効になる", () => {
    const l = createLatestOnly();
    const a = l.start();
    const p = l.peek();
    expect([a(), p()]).toEqual([true, true]);
    l.start();
    expect([a(), p()]).toEqual([false, false]);
    const q = l.peek();
    l.cancel();
    expect(q()).toBe(false);
  });
  it("別々に作ったものは影響しない", () => {
    const x = createLatestOnly();
    const a = x.start();
    createLatestOnly().cancel();
    expect(a()).toBe(true);
  });
});
