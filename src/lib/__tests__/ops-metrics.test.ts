/** The minute metrics line (2026-12-07) and the one shared DB pool. DB-free: pg's Pool connects lazily. */
import { describe, it, expect } from "vitest";
import { metricsLine } from "../ops-metrics";
import { pool } from "../db";

describe("ops metrics", () => {
  it("reports memory, streams and the pool, nothing personal", () => {
    const line = metricsLine();
    expect(line).toMatch(/^\[metrics\] rss=\d+M heap=\d+\/\d+M ext=\d+M ab=\d+M live=\d+ personal=\d+ pg=\d+\/\d+\/\d+ pools=1 up=\d+m$/);
    expect(line).not.toContain("@");
  });

  it("the pool lives on globalThis, so a second load of db.ts reuses it", () => {
    expect((globalThis as { __pgPool?: unknown }).__pgPool).toBe(pool);
  });
});
