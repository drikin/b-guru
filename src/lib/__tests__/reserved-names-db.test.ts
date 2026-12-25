/**
 * なりすましよけ: 会員の表示名に、出演者・運営と紛らわしい名前を付けられない（API から本物の DB まで）。
 * DM_TEST_DATABASE_URL があるときだけ動く（使い捨ての DB。scripts/test-db.sh でまとめて流せる）。
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { isReservedMemberName } from "../reserved-names";

const URL_ = process.env.DM_TEST_DATABASE_URL;
if (URL_) process.env.DATABASE_URL = URL_;
const d = URL_ ? describe : describe.skip;
const web = vi.hoisted(() => ({ email: null as string | null }));
vi.mock("@/lib/session", () => ({ getSessionEmail: async () => web.email }));

const OWNER = "drikin@gmail.com"; // lib/admin.ts の ADMIN_EMAILS（出演者）
const ME = `reserved-${Date.now()}@test.local`;

describe("isReservedMemberName", () => {
  it("書き方を変えても、含んでいても分かる", () => {
    for (const n of ["ドリキン", "ﾄﾞﾘｷﾝ", "ドリ\u200bキン", "ドリ\u3164キン", "ドリ\ufe0fキン", "ドリきん", "D r i k i n", "ドリキン（本物）", "松尾", "西川 善司", "B-guru 運営"]) expect(isReservedMemberName(n)).toBe(true);
  });
  it("ふつうの名前は使える", () => {
    for (const n of ["ねこ", "のぶ", "mazzo", "西川", "ドリ", ""]) expect(isReservedMemberName(n)).toBe(false);
  });
});

d("会員の表示名（API と DB）", () => {
  let db: typeof import("../db");
  let api: typeof import("@/app/api/user/[id]/route");
  let user: typeof import("../user");
  const save = async (email: string, body: Record<string, unknown>) => {
    web.email = email;
    const id = await user.ensureUserId(email);
    const r = await api.PUT(new NextRequest(`http://test/api/user/${id}`, { method: "PUT", body: JSON.stringify(body) }), {
      params: Promise.resolve({ id }),
    });
    return { status: r.status, body: await r.json() };
  };
  const stored = async (email: string) => (await db.pool.query(`SELECT display_name, bio FROM user_profiles WHERE email = $1`, [email])).rows[0];

  beforeAll(async () => {
    db = await import("../db");
    api = await import("@/app/api/user/[id]/route");
    user = await import("../user");
    await db.initSchema();
  });

  it("会員は出演者の名前にできず、前の名前と自己紹介が残る", async () => {
    expect((await save(ME, { display_name: "ねこ", bio: "はじめまして" })).status).toBe(200);
    for (const n of ["ドリキン", "ドリ\u200bキン", "西川善司"]) {
      const r = await save(ME, { display_name: n, bio: "書き換え" });
      expect(r.status).toBe(400);
      expect(r.body.error).toContain("紛らわしい名前");
      expect(await stored(ME)).toEqual({ display_name: "ねこ", bio: "はじめまして" });
    }
  });

  it("出演者本人は使える。ビーグルは本人でも使えない（今までどおり）", async () => {
    expect((await save(OWNER, { display_name: "ドリキン" })).status).toBe(200);
    expect((await stored(OWNER)).display_name).toBe("ドリキン");
    expect((await save(OWNER, { display_name: "ビーグル" })).status).toBe(400);
  });

  it("前からその名前の会員は、名前を変えなければ自己紹介などを直せる", async () => {
    const old = `reserved-old-${Date.now()}@test.local`;
    await db.pool.query(`INSERT INTO user_profiles (email, display_name) VALUES ($1, '松尾たろう')`, [old]);
    expect((await save(old, { display_name: "松尾たろう", bio: "新しい自己紹介" })).status).toBe(200);
    expect(await stored(old)).toEqual({ display_name: "松尾たろう", bio: "新しい自己紹介" });
    expect((await save(old, { display_name: "松尾じろう", bio: "" })).status).toBe(400);
    expect((await save(old, { display_name: "たろう", bio: "" })).status).toBe(200);
    // 表示では @ から後ろを落とすが、比べるときは落とさない（後ろに隠して保存できてしまう）
    expect((await save(old, { display_name: "たろう@ドリキン", bio: "" })).status).toBe(400);
    expect((await stored(old)).display_name).toBe("たろう");
  });
});
