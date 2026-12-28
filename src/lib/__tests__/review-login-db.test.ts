/**
 * アプリ審査用の期限つきログイン（lib/review-login.ts、2026-12-28）を DB で確かめる。DM_TEST_DATABASE_URL があるときだけ（使い捨ての DB）。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_EMAILS } from "../admin";

const URL_ = process.env.DM_TEST_DATABASE_URL;
if (URL_) process.env.DATABASE_URL = URL_;
const d = URL_ ? describe : describe.skip;

const mails = vi.hoisted(() => [] as string[]);
vi.mock("../mailgun", () => ({ sendEmail: async (m: { to: string }) => void mails.push(m.to) }));
const who = vi.hoisted(() => ({ email: null as string | null }));
vi.mock("@/lib/session", () => ({ getSessionEmail: async () => who.email }));

const ADMIN = [...ADMIN_EMAILS][0];
let m: {
  db: typeof import("../db");
  rl: typeof import("../review-login");
  login: typeof import("../login");
  ghost: typeof import("../ghost");
  auth: typeof import("../agent-auth");
  route: typeof import("@/app/api/admin/review-login/route");
};
const sql = (q: string, p: unknown[] = []) => m.db.pool.query(q, p);
const realFetch = globalThis.fetch;
const fetched: string[] = [];

d("アプリ審査用のログイン（DB）", () => {
  beforeAll(async () => {
    m = {
      db: await import("../db"),
      rl: await import("../review-login"),
      login: await import("../login"),
      ghost: await import("../ghost"),
      auth: await import("../agent-auth"),
      route: await import("@/app/api/admin/review-login/route"),
    };
    await m.db.initSchema();
    globalThis.fetch = (async (u: unknown) => {
      fetched.push(String(u));
      throw new Error("外には出ない");
    }) as typeof fetch;
  }, 60_000);
  beforeEach(async () => {
    await sql(`DELETE FROM review_access`);
    await sql(`DELETE FROM rate_limits`);
    await sql(`DELETE FROM sessions WHERE email LIKE 'review-%'`);
    await sql(`DELETE FROM agent_tokens WHERE email LIKE 'review-%'`);
    await sql(`DELETE FROM user_profiles WHERE email LIKE 'review-%'`);
    mails.length = 0;
    fetched.length = 0;
    who.email = null;
  });
  afterAll(async () => {
    globalThis.fetch = realFetch;
    if (m) await sql(`DELETE FROM review_access`);
  });
  const wrong = (c: string) => (c === "000000" ? "111111" : "000000");

  it("発行したコードで何度でも入れる。メールは送らず、Ghost にも聞かず、会員として扱う", async () => {
    const r = await m.rl.issueReview(ADMIN, 14);
    expect(r.email).toMatch(/^review-[a-z0-9]{12}@bsm\.backspace\.fm$/);
    expect(r.code).toMatch(/^\d{6}$/);
    await m.login.requestLogin(r.email, "10.0.0.1");
    for (let i = 0; i < 3; i++) {
      const v = await m.login.verifyLoginCode(r.email, r.code, "10.0.0.1");
      expect(v.email).toBe(r.email);
      await m.login.notifyNewLogin(v, "B-guru");
    }
    expect(mails).toEqual([]);
    const g = await m.ghost.findMemberByEmail(r.email);
    expect(g && m.ghost.isPaidMember(g)).toBe(true);
    expect(fetched).toEqual([]);
    expect((await m.rl.activeReview())?.lastUsedAt).not.toBeNull();
  });

  it("平文のコードは DB に残らない。名前が付き、ビーグルの紹介の対象にならない", async () => {
    const r = await m.rl.issueReview(ADMIN, 14);
    const row = (await sql(`SELECT * FROM review_access WHERE email = $1`, [r.email])).rows[0];
    expect(JSON.stringify(row)).not.toContain(`"${r.code}"`);
    const p = (await sql(`SELECT display_name, updated_at > now() - interval '30 days' AS fresh FROM user_profiles WHERE email = $1`, [r.email])).rows[0];
    expect(p).toEqual({ display_name: m.rl.REVIEW_NAME, fresh: false });
  });

  it("間違いは断る。IP を変えて試しても、アドレス全体で 1 時間 20 回で止まる（正しいコードでも）", async () => {
    const r = await m.rl.issueReview(ADMIN, 14);
    for (let i = 0; i < m.rl.REVIEW_TRIES_PER_HOUR; i++)
      await expect(m.login.verifyLoginCode(r.email, wrong(r.code), `10.1.0.${i}`)).rejects.toMatchObject({ status: 400 });
    await expect(m.login.verifyLoginCode(r.email, r.code, "10.9.9.9")).rejects.toMatchObject({ status: 429 });
  });

  it("同時に大量に試されても、照合まで届くのは 20 回まで", async () => {
    const r = await m.rl.issueReview(ADMIN, 14);
    const res = await Promise.allSettled(Array.from({ length: 120 }, (_, i) => m.login.verifyLoginCode(r.email, wrong(r.code), `10.2.0.${i}`)));
    expect(res.filter((x) => x.status === "rejected" && x.reason.status === 400)).toHaveLength(m.rl.REVIEW_TRIES_PER_HOUR);
  });

  it("止めるのと同時に入った端末も、次の後始末で切れる。使える間の端末とほかの会員は切らない", async () => {
    const r = await m.rl.issueReview(ADMIN, 14);
    const add = (e: string) => sql(`INSERT INTO sessions (token, email, expires_at) VALUES ($1, $2, now() + interval '9 days')`, [`rv-${Math.random()}`, e]);
    const left = async (e: string) => (await sql(`SELECT 1 FROM sessions WHERE email = $1`, [e])).rows.length;
    const other = `rv-other-${Date.now()}@example.com`;
    await add(r.email);
    await add(other);
    expect(await m.rl.cutStaleReviewLogins()).toBe(0);
    expect(await left(r.email)).toBe(1);
    await m.rl.stopReview();
    await add(r.email); // 止めた直後にできたログイン
    await m.rl.stopReview({ expiredOnly: true }); // 1 時間ごとの後始末
    expect([await left(r.email), await left(other)]).toEqual([0, 1]);
    await sql(`DELETE FROM sessions WHERE email = $1`, [other]);
  });

  it("止めると、もう入れず、入っていた端末とアプリの鍵も切れる", async () => {
    const r = await m.rl.issueReview(ADMIN, 14);
    await sql(`INSERT INTO sessions (token, email, expires_at) VALUES ($1, $2, now() + interval '9 days')`, [`rv-${Math.random()}`, r.email]);
    const t = await m.auth.issueAgentToken({ email: r.email, deviceName: "iPhone", scopes: ["read"], appIssued: true });
    await m.auth.verifyAgentToken(`Bearer ${t.token}`);
    expect(await m.rl.stopReview()).toBe(1);
    expect((await sql(`SELECT 1 FROM sessions WHERE email = $1`, [r.email])).rows).toHaveLength(0);
    await expect(m.auth.verifyAgentToken(`Bearer ${t.token}`)).rejects.toBeTruthy();
    await expect(m.login.verifyLoginCode(r.email, r.code, "10.0.0.2")).rejects.toMatchObject({ status: 400 });
    expect(await m.ghost.findMemberByEmail(r.email)).toBeNull();
    expect(await m.rl.stopReview()).toBe(0);
  });

  it("期限が過ぎたら入れず、後始末で端末が切れる。期限内のものは後始末で止まらない", async () => {
    const r = await m.rl.issueReview(ADMIN, 14);
    await sql(`INSERT INTO sessions (token, email, expires_at) VALUES ($1, $2, now() + interval '9 days')`, [`rv-${Math.random()}`, r.email]);
    expect(await m.rl.stopReview({ expiredOnly: true })).toBe(0);
    await sql(`UPDATE review_access SET until = now() - interval '1 minute'`);
    await expect(m.login.verifyLoginCode(r.email, r.code, "10.0.0.3")).rejects.toMatchObject({ status: 400 });
    expect(await m.rl.stopReview({ expiredOnly: true })).toBe(1);
    expect((await sql(`SELECT 1 FROM sessions WHERE email = $1`, [r.email])).rows).toHaveLength(0);
  });

  it("作り直すと前のものは使えない。日数は 1〜30 日", async () => {
    const a = await m.rl.issueReview(ADMIN, 14);
    const b = await m.rl.issueReview(ADMIN, 999);
    await expect(m.login.verifyLoginCode(a.email, a.code, "10.0.0.4")).rejects.toMatchObject({ status: 400 });
    expect((await m.login.verifyLoginCode(b.email, b.code, "10.0.0.4")).email).toBe(b.email);
    expect((new Date(b.until).getTime() - Date.now()) / 86400_000).toBeLessThanOrEqual(30.01);
  });

  it("似た形のアドレスは審査用として扱わない", () => {
    for (const e of ["review-abc@bsm.backspace.fm", "review-abcdefghijkl@example.com", "x+review-abcdefghijkl@bsm.backspace.fm", "", null]) expect(m.rl.isReviewEmail(e)).toBe(false);
  });

  it("窓口は管理者だけ（ほかは 404）。よそのサイトからの発行は断る", async () => {
    const { NextRequest } = await import("next/server");
    const req = (method: string, headers: Record<string, string> = {}) =>
      new NextRequest("https://bsm.backspace.fm/api/admin/review-login", { method, headers: { host: "bsm.backspace.fm", ...headers }, ...(method === "POST" ? { body: '{"days":7}' } : {}) });
    for (const e of [null, "member@example.com"]) {
      who.email = e;
      expect((await m.route.GET(req("GET"))).status).toBe(404);
      expect((await m.route.POST(req("POST"))).status).toBe(404);
      expect((await m.route.DELETE(req("DELETE"))).status).toBe(404);
    }
    who.email = ADMIN;
    expect((await m.route.POST(req("POST", { origin: "https://evil.example" }))).status).toBe(403);
    const ok = await m.route.POST(req("POST", { origin: "https://bsm.backspace.fm" }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toContain("no-store");
    const got = await (await m.route.GET(req("GET"))).json();
    expect(got.active.email).toMatch(/^review-/);
    expect(JSON.stringify(got)).not.toMatch(/code/i);
  });
});
