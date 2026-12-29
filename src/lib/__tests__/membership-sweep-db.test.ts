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
const ghost = vi.hoisted(() => ({ list: [] as G[], direct: {} as Record<string, G | null | number>, down: null as null | "list" | "one", during: null as null | (() => Promise<unknown>) }));
vi.mock("../ghost", async (orig) => {
  const real = await orig<typeof import("../ghost")>(); // 有料かどうかの判定は本物
  return {
    ...real,
    listMembers: async () => {
      if (ghost.down === "list") throw new Error("Ghost に届きません");
      return ghost.list;
    },
    findMemberByEmail: async (e: string, opts?: { fresh?: boolean }) => {
      expect(opts?.fresh).toBe(true); // 覚えている答え（最大 60 秒前）で終えない
      if (ghost.down === "one") throw new real.GhostUnavailableError("届きません", true);
      await ghost.during?.();
      const g = ghost.direct[e];
      if (typeof g === "number") throw new real.GhostUnavailableError("4xx", false, g);
      return g ?? ghost.list.find((m) => m.email.toLowerCase() === e) ?? null;
    },
  };
});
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
  }, 60_000);
  const free = (email: string): G => ({ email, status: "free", subscriptions: [{ status: "canceled" }] });
  beforeEach(async () => {
    await db.pool.query(`DELETE FROM sessions`);
    await db.pool.query(`DELETE FROM lapsed_members`);
    ghost.list = [paid("a@x.test"), paid("B@x.test"), paid("c@x.test")];
    ghost.direct = { "gone@x.test": free("gone@x.test"), "back@x.test": free("back@x.test") };
    ghost.down = null;
    ghost.during = null;
    await db.pool.query(`DELETE FROM push_subscriptions`);
    await db.pool.query(`DELETE FROM push_devices`);
    pushed.length = 0;
    for (const e of ["a@x.test", "b@x.test", "c@x.test"]) await login(e);
  });

  it("無料に戻った人のログインだけを、全部の端末で終える", async () => {
    await login("free@x.test", 2);
    await login("gone@x.test");
    ghost.direct["free@x.test"] = { email: "free@x.test", status: "free", subscriptions: [{ status: "canceled" }] };
    const { whenLapsed } = await import("../personal-live");
    const closed: string[] = [];
    for (const e of ["free@x.test", "gone@x.test", "a@x.test"]) whenLapsed(e, () => closed.push(e));
    expect(await sweep({ dryRun: true })).toMatchObject({ lapsed: 2 });
    expect(closed).toEqual([]);
    expect(await sweep({ dryRun: false })).toEqual({ people: 5, lapsed: 2, pushOnly: 0, ended: 3, notFound: 0, unsure: 0 });
    expect(await left()).toEqual(["a@x.test", "b@x.test", "c@x.test"]);
    expect(closed.sort()).toEqual(["free@x.test", "gone@x.test"]); // 開いたままの画面の接続も切る
  });

  it("一覧に居なくても、直接確かめて有料なら残す。支払いが有効な人・管理者も残す", async () => {
    await login("new@x.test");
    await login("comped@x.test");
    await login("drikin@gmail.com");
    ghost.direct["new@x.test"] = paid("new@x.test");
    ghost.direct["comped@x.test"] = { email: "comped@x.test", status: "comped", subscriptions: [{ status: "active" }] };
    expect(await sweep({ dryRun: false })).toEqual({ people: 6, lapsed: 0, pushOnly: 0, ended: 0, notFound: 0, unsure: 0 });
    expect(await left()).toHaveLength(6);
  });

  it("Ghost に届かない間・一覧が空・一度に多くが会員でないと出たときは、誰も終えない", async () => {
    await login("gone@x.test");
    for (const down of ["list", "one"] as const) {
      ghost.down = down;
      expect((await sweep({ dryRun: false })).skipped).toBe("ghost");
    }
    ghost.down = null;
    ghost.list = [];
    expect((await sweep({ dryRun: false })).skipped).toBe("ghost");
    for (let i = 0; i < 11; i++) {
      await login(`many${i}@x.test`);
      ghost.direct[`many${i}@x.test`] = free(`many${i}@x.test`);
    }
    ghost.list = [paid("a@x.test"), paid("b@x.test"), paid("c@x.test")];
    expect((await sweep({ dryRun: false })).skipped).toBe("too_many");
    expect(await left()).toHaveLength(15);
  });

  it("一覧に載っていても、有料でなければ終える", async () => {
    await login("comped@x.test");
    ghost.list.push({ email: "comped@x.test", status: "comped", subscriptions: [] });
    expect((await sweep({ dryRun: false })).lapsed).toBe(1);
    expect(await left()).toHaveLength(3);
  });

  it("1 人の問い合わせだけがおかしいときは、その人を残してほかを終える。鍵の誤りなら全体を止める", async () => {
    await login("odd@x.test");
    await login("gone@x.test");
    ghost.direct["odd@x.test"] = 422;
    expect(await sweep({ dryRun: false })).toMatchObject({ lapsed: 1, unsure: 1, ended: 1 });
    expect(await left()).toContain("odd@x.test");
    ghost.direct["odd@x.test"] = 401;
    expect((await sweep({ dryRun: false })).skipped).toBe("ghost");
  });

  it("確かめている間に入り直した人のログインは残る", async () => {
    await login("back@x.test");
    ghost.during = async () => {
      ghost.during = null;
      await db.pool.query(`INSERT INTO sessions (token, email, expires_at) VALUES ('new-login', 'back@x.test', now() + interval '30 days')`);
    };
    expect((await sweep({ dryRun: false })).ended).toBe(1);
    expect((await db.pool.query(`SELECT token FROM sessions WHERE email = 'back@x.test'`)).rows).toEqual([{ token: "new-login" }]);
  });

  it("先にログアウトしていた解約者にも、ブラウザとアプリの通知を止める。戻ってきたら印を消す", async () => {
    const { activePushDevices, pushDeviceOwners } = await import("../push-devices");
    await db.pool.query(`INSERT INTO push_subscriptions (email, endpoint, p256dh, auth) VALUES ('gone@x.test', 'web', 'k', 'k')`);
    for (const e of ["gone@x.test", "a@x.test"]) {
      const t = await db.pool.query(
        `INSERT INTO agent_tokens (token_hash, email, device_name, scopes, expires_at, app_issued) VALUES ($1, $2, 'x', '{read}', now() + interval '9 days', true) RETURNING id`,
        [`h-${e}-${Math.random()}`, e]
      );
      await db.pool.query(`INSERT INTO push_devices (email, agent_token_id, apns_token, environment) VALUES ($1, $2, $3, 'production')`, [e, t.rows[0].id, `t-${e}`]);
    }
    const to = async () => [(await activePushDevices(null)).map((x) => x.email).sort(), (await pushDeviceOwners()).sort()];
    expect(await to()).toEqual([["a@x.test", "gone@x.test"], ["a@x.test", "gone@x.test"]]);
    expect(await sweep({ dryRun: false })).toMatchObject({ lapsed: 0, pushOnly: 1, ended: 0 });
    expect(await to()).toEqual([["a@x.test"], ["a@x.test"]]);
    // アプリで入り直した（鍵は有料と確かめてから出る）: 次の掃除を待たずに届く
    const t2 = await db.pool.query(
      `INSERT INTO agent_tokens (token_hash, email, device_name, scopes, created_at, expires_at, app_issued) VALUES ($1, 'gone@x.test', 'x', '{read}', now() + interval '1 second', now() + interval '9 days', true) RETURNING id`,
      [`h2-${Math.random()}`]
    );
    await db.pool.query(`INSERT INTO push_devices (email, agent_token_id, apns_token, environment) VALUES ('gone@x.test', $1, 't2', 'production')`, [t2.rows[0].id]);
    expect((await activePushDevices(null)).map((x) => x.apnsToken).sort()).toEqual(["t-a@x.test", "t2"]);
    await db.pool.query(`DELETE FROM push_devices WHERE apns_token = 't2'`);
    ghost.list.push(paid("gone@x.test"));
    await sweep({ dryRun: false });
    expect(await to()).toEqual([["a@x.test", "gone@x.test"], ["a@x.test", "gone@x.test"]]);
  });

  it("Ghost に見つからない人は、メールを変えた有料会員かもしれないので、数えるだけで終えない", async () => {
    await login("moved@x.test");
    expect(await sweep({ dryRun: false })).toMatchObject({ lapsed: 0, notFound: 1, ended: 0 });
    expect(await left()).toContain("moved@x.test");
  });

  it("数えるだけのときは、何も変えない", async () => {
    await login("gone@x.test");
    expect(await sweep({ dryRun: true })).toEqual({ people: 4, lapsed: 1, pushOnly: 0, ended: 0, notFound: 0, unsure: 0 });
    expect(await left()).toHaveLength(4);
    expect((await db.pool.query(`SELECT 1 FROM lapsed_members`)).rows).toHaveLength(0);
  });

  it("終えた人にはブラウザの通知を送らず、入り直したらまた届く", async () => {
    vi.stubEnv("WEB_PUSH_PUBLIC_KEY", "x");
    vi.stubEnv("WEB_PUSH_PRIVATE_KEY", "x");
    const { sendWebPush } = await import("../push");
    ghost.direct["idle@x.test"] = paid("idle@x.test");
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
