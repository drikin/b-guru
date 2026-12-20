import { describe, expect, it } from "vitest";
import { moveNavKey, orderNavKeys, parseNavLayout, visibleNavKeys } from "../nav-layout";

const D = ["feed", "neta", "script", "fav", "bm", "chat", "dm", "drinews"];

describe("nav-layout", () => {
  it("保存がなければ既定の順", () => {
    expect(orderNavKeys(D, parseNavLayout(null))).toEqual(D);
    expect(orderNavKeys(D, parseNavLayout("壊れた値"))).toEqual(D);
  });
  it("保存した順が先、残りは既定の順で後ろ。知らない項目と重複は捨てる", () => {
    expect(orderNavKeys(D, { order: ["dm", "old", "chat", "dm"], hidden: [] })).toEqual(["dm", "chat", "feed", "neta", "script", "fav", "bm", "drinews"]);
  });
  it("隠した項目は出さないが、タイムラインは隠せない", () => {
    expect(visibleNavKeys(D, { order: [], hidden: ["feed", "fav", "drinews"] })).toEqual(["feed", "neta", "script", "bm", "chat", "dm"]);
  });
  it("端では動かない", () => {
    expect(moveNavKey(["a", "b", "c"], "a", -1)).toEqual(["a", "b", "c"]);
    expect(moveNavKey(["a", "b", "c"], "a", 1)).toEqual(["b", "a", "c"]);
    expect(moveNavKey(["a", "b", "c"], "c", 1)).toEqual(["a", "b", "c"]);
  });
});
