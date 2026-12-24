/* 共有の DB 接続: 新しい接続ごとに JIT が切れている（検索の 2 秒がコンパイルだった・2026-12-24） */
import { describe, it, expect, afterAll } from "vitest";
const URL_ = process.env.TIMELINE_TEST_DATABASE_URL;
if (URL_) process.env.DATABASE_URL = URL_;

(URL_ ? describe : describe.skip)("pool", () => {
  let end = async () => {};
  afterAll(() => end());
  it("どの接続でも jit = off", async () => {
    const { pool } = await import("../db");
    end = () => pool.end();
    const cs = await Promise.all([1, 2, 3].map(() => pool.connect()));
    try {
      for (const c of cs) expect((await c.query("SHOW jit")).rows).toEqual([{ jit: "off" }]);
    } finally {
      cs.forEach((c) => c.release());
    }
  });
});
