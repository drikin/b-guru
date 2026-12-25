/**
 * 解約した会員の Web のログインを終える（lib/membership-sweep.ts）を本物の DB で確かめる。
 * DM_TEST_DATABASE_URL があるときだけ動く（使い捨ての DB。sessions を空にするので、手元の dm 以外では動かさない）。
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const URL_ = process.env.DM_TEST_DATABASE_URL;
if (URL_ && !(["127.0.0.1", "localhost"].includes(new URL(URL_).hostname) && /^\/dm(_\d+)?$/.test(new URL(URL_).pathname)))
  throw new Error("DM_TEST_DATABASE_URL は手元の使い捨ての DB（dm）を指してください");
if (URL_) process.env.DATABASE_URL = URL_;
const d = URL_ ? describe : describe.skip;

type G = { email: string; status: string; subscriptions?: { status: string }[] };
const ghost = vi.hoisted(() => ({ list: [] as G[], direct: {} as Record<string, G | null>, down: null as null | "list" | "one" }));
vi.mock("../ghost", async (orig) => ({
  ...(await orig<typeof import("../ghost")>()), // 有料かどうかの判定は本物
  listMembers: async () => {
    if (ghost.down === "list") throw new Error("Ghost に届きません");
    return ghost.list;
  },
  findMemberByEmail: async (e: string) => {
    if (ghost.down === "one") throw new Error("Ghost に届きません");
    return ghost.direct[e] ?? ghost.list.find((m) => m.email.toLowerCase() === e) ?? null;
  },
}));
const pushed = vi.hoisted(() => [] as string[]);
vi.mock("web-push", () => {
  const m = { setVapidDetails: () => {}, sendNotification: async (s: { endpoint: string }) => void pushed.push(s.endpoint) };
  return { default: m, ...m };
});

const paid = (email: string): G => ({ email, status: "paid" });

d("解約した会員のログインを終える", () => {
  let db: typeof import("../db");
  let sweep: typeof import("../membership-sweep").endLapsedSessions;
  const login = (email: string, n = 1) =>
    Promise.all(
      Array.from({ length: n }, (_, i) =>
        db.pool.query(`INSERT INTO sessions (token, email, created_at, expires_at) VALUES ($1, $2, now() - interval '1 day', now() + interval '80 days')`, [`${email}-${i}-${Math.random()}`, email])
      )
    );
  const left = async () => (await db.pool.query(`SELECT email FROM sessions ORDER BY email`)).rows.map((r) => r.email);

  beforeAll(async () => {
    db = await import("../db");
    sweep = (await import("../membership-sweep")).endLapsedSessions;
    await db.initSchema();
  });
  beforeEach(async () => {
    await db.pool.query(`DELETE FROM sessions`);
    await db.pool.query(`DELETE FROM lapsed_members`);
    ghost.list = [paid("a@x.test"), paid("B@x.test"), paid("c@x.test")];
    ghost.direct = {};
    ghost.down = null;
    pushed.length = 0;
    for (const e of ["a@x.test", "b@x.test", "c@x.test"]) await login(e);
  });

  it("無料に戻った人・会員でなくなった人のログインだけを、全部の端末で終える", async () => {
    await login("free@x.test", 2);
    await login("gone@x.test");
    ghost.direct["free@x.test"] = { email: "free@x.test", status: "free", subscriptions: [{ status: "canceled" }] };
    expect(await sweep({ dryRun: false })).toEqual({ people: 5, lapsed: 2, ended: 3 });
    expect(await left()).toEqual(["a@x.test", "b@x.test", "c@x.test"]);
  });

  it("一覧に居なくても、直接確かめて有料なら残す。支払いが有効な人・管理者も残す", async () => {
    await login("new@x.test");
    await login("comped@x.test");
    await login("drikin@gmail.com");
    ghost.direct["new@x.test"] = paid("new@x.test");
    ghost.direct["comped@x.test"] = { email: "comped@x.test", status: "comped", subscriptions: [{ status: "active" }] };
    expect(await sweep({ dryRun: false })).toEqual({ people: 6, lapsed: 0, ended: 0 });
    expect(await left()).toHaveLength(6);
  });

  it("Ghost に届かない間・一覧が空・半分より多くが会員でないと出たときは、誰も終えない", async () => {
    await login("gone@x.test");
    for (const down of ["list", "one"] as const) {
      ghost.down = down;
      expect((await sweep({ dryRun: false })).skipped).toBe("ghost");
    }
    ghost.down = null;
    ghost.list = [];
    expect((await sweep({ dryRun: false })).skipped).toBe("ghost");
    ghost.list = [paid("a@x.test")];
    expect((await sweep({ dryRun: false })).skipped).toBe("too_many");
    expect(await left()).toHaveLength(4);
  });

  it("数えるだけのときは、何も変えない", async () => {
    await login("gone@x.test");
    expect(await sweep({ dryRun: true })).toEqual({ people: 4, lapsed: 1, ended: 0 });
    expect(await left()).toHaveLength(4);
    expect((await db.pool.query(`SELECT 1 FROM lapsed_members`)).rows).toHaveLength(0);
  });

  it("終えた人にはブラウザの通知を送らず、入り直したらまた届く", async () => {
    vi.stubEnv("WEB_PUSH_PUBLIC_KEY", "x");
    vi.stubEnv("WEB_PUSH_PRIVATE_KEY", "x");
    const { sendWebPush } = await import("../push");
    await db.pool.query(`DELETE FROM push_subscriptions`);
    for (const e of ["a@x.test", "gone@x.test", "idle@x.test"])
      await db.pool.query(`INSERT INTO push_subscriptions (email, endpoint, p256dh, auth) VALUES ($1, $1, 'k', 'k')`, [e]);
    const send = async () => {
      pushed.length = 0;
      await sendWebPush({ title: "t", body: "b", url: "/" });
      return [...pushed].sort();
    };
    await login("gone@x.test");
    expect(await send()).toEqual(["a@x.test", "gone@x.test", "idle@x.test"]);
    await sweep({ dryRun: false });
    // idle: 長く開いていないだけの会員には、今までどおり届く
    expect(await send()).toEqual(["a@x.test", "idle@x.test"]);
    await login("gone@x.test");
    expect(await send()).toEqual(["a@x.test", "gone@x.test", "idle@x.test"]);
    vi.unstubAllEnvs();
  });
});
