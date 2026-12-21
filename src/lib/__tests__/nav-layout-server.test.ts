/**
 * 左の列の並び順をサーバに覚える（lib/nav-layout-server.ts、2026-12-20）。
 * 入力の整え方は常に、DB を通す読み書きは CLUB_VIS_TEST_DATABASE_URL（使い捨ての DB）があるときだけ確かめる。
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";

const URL_ = process.env.CLUB_VIS_TEST_DATABASE_URL;
if (URL_) process.env.DATABASE_URL = URL_;

describe("normalizeNavLayout", () => {
  it("keeps well-formed keys once, drops the rest", async () => {
    const { normalizeNavLayout } = await import("../nav-layout-server");
    expect(normalizeNavLayout({ order: ["chat", "feed", "chat", 3, "Bad Key", "x".repeat(41)], hidden: ["dm"] })).toEqual({
      order: ["chat", "feed"],
      hidden: ["dm"],
    });
    expect(normalizeNavLayout({ order: [], hidden: [] })).toEqual({ order: [], hidden: [] });
  });
  it("rejects a body of the wrong shape", async () => {
    const { normalizeNavLayout } = await import("../nav-layout-server");
    expect(normalizeNavLayout(null)).toBeNull();
    expect(normalizeNavLayout({ order: "feed", hidden: [] })).toBeNull();
    expect(normalizeNavLayout({ order: [] })).toBeNull();
  });
  it("caps the number of keys", async () => {
    const { normalizeNavLayout, MAX_NAV_KEYS } = await import("../nav-layout-server");
    const many = Array.from({ length: 300 }, (_, i) => `k${i}`);
    expect(normalizeNavLayout({ order: many, hidden: [] })!.order).toHaveLength(MAX_NAV_KEYS);
  });
});

const d = URL_ ? describe : describe.skip;
d("user_nav_layout（DB）", () => {
  const ME = `nav-me-${Date.now()}@test.local`;
  let m: typeof import("../nav-layout-server");
  let db: typeof import("../db");
  beforeAll(async () => {
    db = await import("../db");
    await db.initSchema();
    m = await import("../nav-layout-server");
  });
  afterAll(async () => {
    await db.pool.query(`DELETE FROM user_nav_layout WHERE email LIKE 'nav-me-%'`);
    await db.pool.end();
  });
  it("is empty until saved, then the last save wins, and an empty layout is kept as a row", async () => {
    expect(await m.getNavLayoutRow(ME)).toBeNull();
    await m.putNavLayout(ME, { order: ["chat", "feed"], hidden: ["dm"] });
    await m.putNavLayout(ME, { order: ["neta"], hidden: [] });
    expect((await m.getNavLayoutRow(ME))!.layout).toEqual({ order: ["neta"], hidden: [] });
    await m.putNavLayout(ME, { order: [], hidden: [] });
    expect((await m.getNavLayoutRow(ME))!.layout).toEqual({ order: [], hidden: [] });
    await m.deleteNavLayout(ME);
    expect(await m.getNavLayoutRow(ME)).toBeNull();
  });
});
