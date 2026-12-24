/* 速さとメモリの計測（perf/run.mjs）の良し悪しの決め方 */
import { describe, it, expect } from "vitest";
import { META, isWorse, summarize } from "../../../perf/judge.mjs";

const rows = (over: Record<string, number>[]) => over.map((o) => ({ ...Object.fromEntries(Object.keys(META).map((k) => [k, 100])), ...o }));
const worse = (k: string, now: number[], then: number[]) =>
  isWorse(k, summarize(rows(now.map((v) => ({ [k]: v })))), summarize(rows(then.map((v) => ({ [k]: v })))));

describe("計測の判定", () => {
  it("はっきり遅くなったら悪化、逆は悪化でない", () => {
    expect(worse("phone_first_post_ms", [2500, 2600, 2700], [1800, 1900, 2000])).toBe(true);
    expect(worse("phone_first_post_ms", [1800, 1900, 2000], [2500, 2600, 2700])).toBe(false);
  });
  it("測った範囲が重なるうちは、ばらつき", () => {
    expect(worse("phone_first_post_ms", [1900, 2600, 2700], [1800, 1900, 2000])).toBe(false);
  });
  it("時間は 15% か決めた差まで、大きさは小さな差でも気づく", () => {
    expect(worse("phone_first_post_ms", [5210, 5210, 5210], [5000, 5000, 5000])).toBe(false);
    expect(worse("page_heap_mb", [122, 122, 123], [107, 107, 108])).toBe(true); // +14%
    expect(worse("js_kb", [431, 431, 431], [424, 424, 424])).toBe(true);
  });
  it("残りは 0 やマイナスからでも正しく見る", () => {
    expect(worse("stream_left", [185, 185, 185], [0, 0, 0])).toBe(true);
    expect(worse("server_kb_left_per_1000", [-10, -10, -10], [-50, -50, -50])).toBe(false);
  });
  it("測れていない数字があれば止まる", () => {
    expect(() => summarize(rows([{ js_kb: NaN }]))).toThrow("js_kb");
    expect(() => summarize([{ js_kb: 1 }])).toThrow();
  });
});
