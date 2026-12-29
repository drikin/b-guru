/**
 * ドリ日記の守りを、API の入口から本物の DB まで通して確かめる（scripts/guard-check.mjs の「ドリ日記」）。
 *  - 書く・直す・消す・公開・予約・配信・画像は本人だけ。ほかの会員は断られ、DB もメールも動かない
 *  - 保存で本文・画像・予約時刻が消えない、公開済みの記事を下書きの保存で上書きしない
 *  - 予約の実行は合言葉が要り、重なって走っても 1 回だけ配信する
 *
 * DM_TEST_DATABASE_URL があるときだけ動く（使い捨ての DB を指すこと。scripts/test-db.sh で全部まとめて流せる）。
 * メール・Ghost・プッシュはすべて偽物なので、外へは何も出ない。
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

const URL_ = process.env.DM_TEST_DATABASE_URL;
// 記事の予約を消したり公開したりするので、手元の使い捨ての DB 以外では動かさない
if (URL_ && !(["127.0.0.1", "localhost"].includes(new URL(URL_).hostname) && /^\/dm(_\d+)?$/.test(new URL(URL_).pathname)))
  throw new Error("DM_TEST_DATABASE_URL は手元の使い捨ての DB（dm）を指してください");
if (URL_) process.env.DATABASE_URL = URL_;
const d = URL_ ? describe : describe.skip;

const web = vi.hoisted(() => ({ email: null as string | null }));
const members = vi.hoisted(() => ({ list: [] as { email: string; status: string }[], down: false }));
const mail = vi.hoisted(() => vi.fn<(m: { to: string; subject: string }) => Promise<void>>(async () => {}));
vi.mock("@/lib/session", () => ({ getSessionEmail: async () => web.email }));
vi.mock("../mailgun", () => ({ sendEmail: mail }));
vi.mock("../ghost", async (orig) => ({
  ...(await orig<typeof import("../ghost")>()), // 有料かどうかの判定は本物
  findMemberByEmail: async () => null,
  listMembers: async () => {
    if (members.down) throw new Error("Ghost に届きません");
    return members.list;
  },
}));
const proofread = vi.hoisted(() => vi.fn(async () => ({ bodyMd: "校正済み" })));
vi.mock("../ai", async (orig) => ({ ...(await orig<typeof import("../ai")>()), proofreadDrinews: proofread }));
vi.mock("../push", () => ({ sendWebPush: async () => {} }));
vi.mock("../push-notify", () => ({ pushNewPost: async () => {}, pushPersonalNotification: async () => {}, syncRead: async () => 0 }));

const OWNER = "drikin@gmail.com"; // lib/drinews.ts の DRINEWS_AUTHOR_EMAIL
const OTHER = `drinews-other-${Date.now()}@test.local`;
const THIRD = `drinews-third-${Date.now()}@test.local`;
const FUTURE = "2099-01-02T09:00:00.000Z";
const PAST = "2020-01-02T09:00:00.000Z";
const UPLOADS = path.join(process.cwd(), "public", "uploads", "drinews");

type Mods = {
  db: typeof import("../db");
  lib: typeof import("../drinews");
  root: typeof import("@/app/api/drinews/route");
  one: typeof import("@/app/api/drinews/[id]/route");
  publish: typeof import("@/app/api/drinews/[id]/publish/route");
  unpublish: typeof import("@/app/api/drinews/[id]/unpublish/route");
  schedule: typeof import("@/app/api/drinews/[id]/schedule/route");
  send: typeof import("@/app/api/drinews/[id]/send/route");
  upload: typeof import("@/app/api/drinews/upload/route");
  cron: typeof import("@/app/api/drinews/process-scheduled/route");
  comment: typeof import("@/app/api/drinews/comments/[id]/route");
  comments: typeof import("@/app/api/drinews/[id]/comments/route");
  proofread: typeof import("@/app/api/drinews/proofread/route");
  image: typeof import("@/app/api/drinews/image/[filename]/route");
};
let m: Mods;

const json = (method: string, body?: unknown, headers: Record<string, string> = {}, url = "http://test/api/drinews") =>
  new NextRequest(url, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const P = (id: number) => ({ params: Promise.resolve({ id: String(id) }) });
const row = async (id: number) => (await m.db.pool.query(`SELECT * FROM drinews_articles WHERE id = $1`, [id])).rows[0];
const count = async () => Number((await m.db.pool.query(`SELECT count(*) FROM drinews_articles`)).rows[0].count);
const uploads = () => (existsSync(UPLOADS) ? readdirSync(UPLOADS) : []);

/** 本人が書いた記事を DB に直接置く。 */
async function article(status: "draft" | "published" = "draft", scheduledAt: string | null = null): Promise<number> {
  const r = await m.db.pool.query(
    `INSERT INTO drinews_articles (author_email, title, body_md, body_html, header_image, status, scheduled_at, published_at)
     VALUES ($1, '元の題', '元の本文', '<p>元の本文</p>', '/api/drinews/image/a.jpg', $2, $3, CASE WHEN $2 = 'published' THEN now() END)
     RETURNING id`,
    [OWNER, status, scheduledAt]
  );
  return r.rows[0].id;
}

d("ドリ日記の守り（API と DB）", () => {
  beforeAll(async () => {
    m = {
      db: await import("../db"),
      lib: await import("../drinews"),
      root: await import("@/app/api/drinews/route"),
      one: await import("@/app/api/drinews/[id]/route"),
      publish: await import("@/app/api/drinews/[id]/publish/route"),
      unpublish: await import("@/app/api/drinews/[id]/unpublish/route"),
      schedule: await import("@/app/api/drinews/[id]/schedule/route"),
      send: await import("@/app/api/drinews/[id]/send/route"),
      upload: await import("@/app/api/drinews/upload/route"),
      cron: await import("@/app/api/drinews/process-scheduled/route"),
      comment: await import("@/app/api/drinews/comments/[id]/route"),
      comments: await import("@/app/api/drinews/[id]/comments/route"),
      proofread: await import("@/app/api/drinews/proofread/route"),
      image: await import("@/app/api/drinews/image/[filename]/route"),
    };
    await m.db.initSchema();
  }, 60_000);
  beforeEach(async () => {
    web.email = null;
    mail.mockReset();
    mail.mockResolvedValue(undefined);
    members.down = false;
    members.list = [
      { email: "reader@test.local", status: "paid" },
      { email: "free@test.local", status: "free" },
    ];
    vi.unstubAllEnvs();
    vi.stubEnv("DRINEWS_DELIVERY_SINCE", "2026-12-20T00:00:00Z"); // 今日公開する号は「記録を始めた後」
    // 前のテストの予約が、次の「予約の実行」に混ざらないようにする（使い捨ての DB）
    await m.db.pool.query(`UPDATE drinews_articles SET scheduled_at = NULL`);
    await m.db.pool.query(`DELETE FROM drinews_deliveries`);
  });

  describe("本人だけができる（ほかの会員は 403、ログインなしは 401 で、何も変わらない）", () => {
    /** 本人以外で呼ぶと断られ、記事もメールもそのまま。本人なら ok の番号で通る。 */
    async function onlyOwner(call: () => Promise<Response>, unchanged: () => Promise<unknown>, ok: number) {
      const before = await unchanged();
      for (const [email, status] of [[OTHER, 403], [null, 401]] as const) {
        web.email = email;
        expect((await call()).status).toBe(status);
        expect(await unchanged()).toEqual(before);
        expect(mail).not.toHaveBeenCalled();
      }
      web.email = OWNER;
      expect((await call()).status).toBe(ok);
    }

    it("新しく書く", async () => {
      const n = await count();
      await onlyOwner(() => m.root.POST(json("POST", { title: "題", bodyMd: "本文" })), count, 201);
      expect(await count()).toBe(n + 1);
    });

    it("編集", async () => {
      const id = await article();
      await onlyOwner(() => m.one.PATCH(json("PATCH", { title: "新しい題", bodyMd: "新しい本文" }), P(id)), () => row(id), 200);
      expect((await row(id)).title).toBe("新しい題");
    });

    it("削除", async () => {
      const id = await article();
      await onlyOwner(() => m.one.DELETE(json("DELETE"), P(id)), () => row(id), 200);
      expect(await row(id)).toBeUndefined();
    });

    it("公開", async () => {
      const id = await article();
      await onlyOwner(() => m.publish.POST(json("POST"), P(id)), () => row(id), 200);
      expect((await row(id)).status).toBe("published");
    });

    it("下書きに戻す", async () => {
      const id = await article("published");
      await onlyOwner(() => m.unpublish.POST(json("POST"), P(id)), () => row(id), 200);
      expect((await row(id)).status).toBe("draft");
    });

    it("予約", async () => {
      const id = await article();
      await onlyOwner(() => m.schedule.POST(json("POST", { scheduledAt: FUTURE }), P(id)), () => row(id), 200);
      expect((await row(id)).scheduled_at.toISOString()).toBe(FUTURE);
    });

    it("AI の校正", async () => {
      proofread.mockClear();
      await onlyOwner(() => m.proofread.POST(json("POST", { bodyMd: "本文" })), async () => proofread.mock.calls.length, 200);
      expect(proofread).toHaveBeenCalledTimes(1);
    });

    it("メールの配信（届くのは有料会員だけ）", async () => {
      const id = await article("published");
      await onlyOwner(() => m.send.POST(json("POST"), P(id)), () => row(id), 200);
      expect(mail.mock.calls.map(([x]) => x.to)).toEqual(["reader@test.local"]);
    });

    it("画像を上げる", async () => {
      const before = uploads();
      try {
        const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
        const call = (type = "image/png", bytes = 0) => {
          const f = new FormData();
          f.set("image", new File([new Uint8Array(PNG), new Uint8Array(bytes)], "a.png", { type }));
          return m.upload.POST(new NextRequest("http://test/api/drinews/upload", { method: "POST", body: f }));
        };
        await onlyOwner(() => call(), async () => uploads(), 201);
        expect(uploads().length).toBe(before.length + 1);
        // 本人でも、画像でないものと 10MB を超えるものは置けない
        expect((await call("text/html")).status).toBe(400);
        expect((await call("image/png", 10 * 1024 * 1024 + 1)).status).toBe(400);
        expect(uploads().length).toBe(before.length + 1);
      } finally {
        for (const f of uploads()) if (!before.includes(f)) rmSync(path.join(UPLOADS, f));
      }
    });
  });

  describe("下書きは本人にだけ見える", () => {
    const get = (id: number) => m.one.GET(json("GET"), P(id));
    const ids = async () => {
      const r = await m.root.GET(json("GET", undefined, {}, "http://test/api/drinews?all=1"));
      return ((await r.json()).articles as { id: number }[]).map((a) => a.id);
    };

    it("1 件: 下書きは本人だけ、公開済みは会員も読める、ログインなしはどちらも読めない", async () => {
      const draft = await article();
      const open = await article("published");
      web.email = OTHER;
      const denied = await get(draft);
      expect(denied.status).toBe(403);
      expect(JSON.stringify(await denied.json())).not.toContain("元の");
      expect((await get(open)).status).toBe(200);
      web.email = OWNER;
      expect((await get(draft)).status).toBe(200);
      web.email = null;
      for (const id of [draft, open]) {
        const r = await get(id);
        expect(r.status).toBe(401);
        expect(JSON.stringify(await r.json())).not.toContain("元の");
      }
    });

    it("一覧: all=1 を付けても、ほかの会員には公開済みだけ", async () => {
      const draft = await article();
      const open = await article("published");
      web.email = OTHER;
      const seen = await ids();
      expect(seen).toContain(open);
      expect(seen).not.toContain(draft);
      web.email = OWNER;
      expect(await ids()).toEqual(expect.arrayContaining([draft, open]));
      web.email = null;
      const out = await m.root.GET(json("GET"));
      expect(out.status).toBe(401);
      expect(JSON.stringify(await out.json())).not.toContain("元の");
    });
  });

  it("公開前の記事は、本人でも配信できない", async () => {
    const id = await article();
    web.email = OWNER;
    expect((await m.send.POST(json("POST"), P(id))).status).toBe(400);
    expect(mail).not.toHaveBeenCalled();
  });

  it("画像の入口から、置き場の外のファイルは読めない", async () => {
    const get = (filename: string) => m.image.GET(json("GET"), { params: Promise.resolve({ filename }) });
    expect(existsSync(path.join(UPLOADS, "../../icon-512.png"))).toBe(true); // 外に実際にあるファイル
    expect((await get("../../icon-512.png")).status).toBe(400);
    expect((await get("no-such-file.png")).status).toBe(404);
  });

  describe("コメントを書く", () => {
    const add = async (id: number, body: unknown) => {
      const r = await m.comments.POST(json("POST", body), P(id));
      return { status: r.status, body: await r.json() };
    };
    const written = async (id: number) => (await m.lib.listComments(id)).map((c) => c.authorName);

    it("会員だけ、公開済みの記事にだけ書ける", async () => {
      const open = await article("published");
      const draft = await article();
      expect((await add(open, { comment: "読みました" })).status).toBe(401);
      web.email = OTHER;
      expect((await add(draft, { comment: "読みました" })).status).toBe(403);
      for (const bad of [{ comment: 1 }, { comment: "  " }, null]) expect((await add(open, bad)).status).toBe(400);
      expect(await written(open)).toEqual([]);
      expect(await written(draft)).toEqual([]);
      expect((await add(open, { comment: "読みました" })).status).toBe(201);
    });

    it("名前はサーバが決める（送られてきた名前は使わない）", async () => {
      const id = await article("published");
      await m.lib.postDrinewsToFeed((await m.lib.getDrinews(id))!); // コメントは告知の投稿への返信にも写る
      web.email = OTHER;
      const r = await add(id, { comment: "読みました", name: "ドリキン" });
      expect(r.body.comment.authorName).toBe(OTHER.split("@")[0]);
      await m.db.pool.query(
        `INSERT INTO user_profiles (email, display_name) VALUES ($1, 'ねこ') ON CONFLICT (email) DO UPDATE SET display_name = 'ねこ'`,
        [THIRD]
      );
      web.email = THIRD;
      await add(id, { comment: "私も", name: "ドリキン" });
      expect(await written(id)).toEqual([OTHER.split("@")[0], "ねこ"]);
      const mirrored = await m.db.pool.query(
        `SELECT author_name FROM posts WHERE parent_id = (SELECT id FROM posts WHERE drinews_article_id = $1) ORDER BY id`,
        [id]
      );
      expect(mirrored.rows.map((x) => x.author_name)).toEqual([OTHER.split("@")[0], "ねこ"]);
    });
  });

  it("投稿の名前も、サーバが決める（送られてきた名前は使わない）", async () => {
    const { POST } = await import("@/app/api/publish/route");
    web.email = OTHER;
    const r = await POST(json("POST", { text: `名前の確認 ${Date.now()}`, name: "ドリキン", authorName: "ドリキン" }));
    expect(r.status).toBe(201);
    const id = (await r.json()).post.id;
    const p = await m.db.pool.query(`SELECT author_name, author_email FROM posts WHERE id = $1`, [id]);
    expect(p.rows[0]).toEqual({ author_name: OTHER.split("@")[0], author_email: OTHER });
  });

  it("コメントを消せるのは、書いた人と本人だけ", async () => {
    const id = await article("published");
    const add = () => m.lib.addComment(id, { authorEmail: OTHER, authorName: "会員", comment: "読みました" });
    const left = async () => (await m.lib.listComments(id)).map((c) => c.id);
    const del = async (email: string | null, commentId: number) => {
      web.email = email;
      return (await m.comment.DELETE(json("DELETE"), P(commentId))).status;
    };
    const a = await add();
    const b = await add();
    expect(await del(THIRD, a.id)).toBe(403);
    expect(await del(null, a.id)).toBe(401);
    expect(await left()).toEqual([a.id, b.id]);
    expect(await del(OTHER, a.id)).toBe(200);
    expect(await del(OWNER, b.id)).toBe(200);
    expect(await left()).toEqual([]);
  });

  describe("保存でなくならない", () => {
    it("本文は、保存したものに変わる（HTML も一緒に）", async () => {
      const id = await article();
      web.email = OWNER;
      await m.one.PATCH(json("PATCH", { title: "題", bodyMd: "書き直した本文", headerImage: null }), P(id));
      const r = await row(id);
      expect(r.body_md).toBe("書き直した本文");
      expect(r.body_html).toContain("書き直した本文");
    });

    it("画像を渡さない保存では画像が残り、null なら消え、渡せば変わる", async () => {
      const id = await article();
      const save = (headerImage?: string | null) => m.lib.updateDrinews(id, { title: "題", bodyMd: "本文", bodyHtml: "", headerImage });
      expect((await save()).headerImage).toBe("/api/drinews/image/a.jpg");
      expect((await save("/api/drinews/image/b.jpg")).headerImage).toBe("/api/drinews/image/b.jpg");
      expect((await save(null)).headerImage).toBeNull();
    });

    it("予約した下書きを直しても、予約時刻は残る", async () => {
      const id = await article("draft", FUTURE);
      web.email = OWNER;
      expect((await m.one.PATCH(json("PATCH", { title: "題", bodyMd: "本文" }), P(id))).status).toBe(200);
      expect((await row(id)).scheduled_at.toISOString()).toBe(FUTURE);
    });

    it("公開済みの記事は、下書きの保存で上書きされない", async () => {
      const id = await article("published");
      web.email = OWNER;
      expect((await m.one.PATCH(json("PATCH", { title: "別の題", bodyMd: "別の本文" }), P(id))).status).toBe(404);
      expect((await m.schedule.POST(json("POST", { scheduledAt: FUTURE }), P(id))).status).toBe(404); // 予約もできない
      expect(await row(id)).toMatchObject({ title: "元の題", body_md: "元の本文", status: "published", scheduled_at: null });
    });
  });

  describe("予約の実行", () => {
    const SECRET = "test-schedule-secret";
    const cron = (auth?: string) => m.cron.POST(json("POST", undefined, auth ? { Authorization: auth } : {}));

    it("合言葉が無い・違う・サーバに設定が無いときは、何も公開しない", async () => {
      const id = await article("draft", PAST);
      vi.stubEnv("DRINEWS_SCHEDULE_SECRET", SECRET);
      expect((await cron()).status).toBe(401);
      expect((await cron("Bearer wrong")).status).toBe(401);
      vi.stubEnv("DRINEWS_SCHEDULE_SECRET", "");
      expect((await cron("Bearer ")).status).toBe(401);
      expect((await row(id)).status).toBe("draft");
      expect(mail).not.toHaveBeenCalled();

      vi.stubEnv("DRINEWS_SCHEDULE_SECRET", SECRET);
      expect((await cron(`Bearer ${SECRET}`)).status).toBe(200);
      expect((await row(id)).status).toBe("published");
      expect(mail).toHaveBeenCalledTimes(1);
    });

    it("1 人に送れなくても残りの人に届き、タイムラインに告知が 1 件出る", async () => {
      const id = await article("draft", PAST);
      members.list = [
        { email: "broken@test.local", status: "paid" },
        { email: "reader@test.local", status: "paid" },
      ];
      mail.mockRejectedValueOnce(new Error("Mailgun error: 500 oops"));
      const r = await m.lib.processScheduledDrinews();
      expect(r).toEqual({ published: [id], emailsSent: 1 });
      expect(mail.mock.calls.map(([x]) => x.to)).toEqual(["broken@test.local", "reader@test.local"]);
      const feed = await m.db.pool.query(`SELECT text FROM posts WHERE drinews_article_id = $1`, [id]);
      expect(feed.rows).toHaveLength(1);
      expect(feed.rows[0].text).toContain("元の題");
    });

    it("時刻が来ていない予約は公開しない", async () => {
      const id = await article("draft", FUTURE);
      expect((await m.lib.processScheduledDrinews()).published).toEqual([]);
      expect((await row(id)).status).toBe("draft");
    });

    it("下書きに戻した記事は、次の実行で公開も配信もされない", async () => {
      const id = await article("published", PAST);
      await m.lib.unpublishDrinews(id);
      expect((await m.lib.processScheduledDrinews()).published).toEqual([]);
      expect((await row(id)).status).toBe("draft");
      expect(mail).not.toHaveBeenCalled();
    });

    it("2 つが同時に走っても、公開と配信は 1 回だけ", async () => {
      const id = await article("draft", PAST);
      // 記事の行を押さえ、2 つとも「公開待ち」と読んだ後で書き込み待ちにそろえてから放す
      const lock = await m.db.pool.connect();
      try {
        await lock.query("BEGIN");
        await lock.query(`SELECT 1 FROM drinews_articles WHERE id = $1 FOR UPDATE`, [id]);
        const runs = Promise.all([m.lib.processScheduledDrinews(), m.lib.processScheduledDrinews()]);
        await vi.waitFor(
          async () => {
            const w = await m.db.pool.query(
              `SELECT count(*)::int AS n FROM pg_stat_activity
               WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%UPDATE drinews_articles%'`
            );
            expect(w.rows[0].n).toBe(2);
          },
          { timeout: 10_000, interval: 50 }
        );
        await lock.query("COMMIT");
        const done = await runs;
        expect(done.flatMap((r) => r.published)).toEqual([id]);
        expect(done.reduce((n, r) => n + r.emailsSent, 0)).toBe(1);
        expect(mail).toHaveBeenCalledTimes(1);
      } finally {
        await lock.query("ROLLBACK").catch(() => {});
        lock.release();
      }
    }, 30_000);
  });

  describe("同じ人に 2 通送らない・送れなかった分は後で送る", () => {
    const paid = (...names: string[]) => names.map((n) => ({ email: `${n}@test.local`, status: "paid" }));
    const to = () => mail.mock.calls.map(([x]) => x.to.split("@")[0]).sort();
    const send = async (id: number, body?: { unknown?: boolean; force?: boolean }) => {
      web.email = OWNER;
      const r = await m.send.POST(json("POST", body), P(id));
      return { status: r.status, body: await r.json() };
    };
    const cron = () => m.lib.processScheduledDrinews();
    /** 障害のあとの待ち時間を飛ばす */
    const waited = () => m.db.pool.query(`UPDATE drinews_deliveries SET next_try_at = now()`);
    const many = (n: number) => paid(...Array.from({ length: n }, (_, i) => `m${String(i).padStart(2, "0")}`));

    it("予約で配信した後に手動で送っても、もう届かない", async () => {
      members.list = paid("a", "b");
      const id = await article("draft", PAST);
      await cron();
      expect(to()).toEqual(["a", "b"]);
      const r = await send(id);
      expect(r).toMatchObject({ status: 200, body: { sent: 0, already: 2, skipped: 0 } });
      expect(mail).toHaveBeenCalledTimes(2);
      // 予約の実行が何度来ても同じ
      await cron();
      expect(mail).toHaveBeenCalledTimes(2);
    });

    it("手動で 2 回押しても・同時に押しても、1 人 1 通（後から入会した人には届く）", async () => {
      members.list = paid("a", "b");
      const id = await article("published");
      const both = await Promise.all([send(id), send(id)]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(to()).toEqual(["a", "b"]);
      members.list = [...paid("a", "b", "c"), { email: "A@Test.local", status: "paid" }];
      expect((await send(id)).body).toMatchObject({ sent: 1, already: 2 });
      expect(to()).toEqual(["a", "b", "c"]);
    });

    it("予約の時刻に Ghost が落ちていたら、公開だけして、復旧後の実行で 1 回だけ送る", async () => {
      members.list = paid("a", "b");
      members.down = true;
      const id = await article("draft", PAST);
      expect(await cron()).toEqual({ published: [id], emailsSent: 0 });
      expect((await row(id)).status).toBe("published");
      expect(await cron()).toEqual({ published: [], emailsSent: 0 });
      members.down = false;
      expect(await cron()).toEqual({ published: [], emailsSent: 2 });
      expect(await cron()).toEqual({ published: [], emailsSent: 0 });
      expect(to()).toEqual(["a", "b"]);
    });

    it("手動の配信で Ghost が落ちていたら、そう知らせて、復旧後に自動で送る", async () => {
      members.down = true;
      const id = await article("published");
      const r = await send(id);
      expect(r.status).toBe(503);
      expect(r.body.error).toContain("自動で送ります");
      members.down = false;
      expect((await cron()).emailsSent).toBe(1);
    });

    it("途中で送れなかった人にだけ、次の実行で送り直す。宛先が悪い人には繰り返さない", async () => {
      members.list = paid("a", "b", "c");
      const id = await article("published");
      mail.mockImplementation(async (x) => {
        if (x.to.startsWith("b")) throw new Error("Mailgun error: 503 busy");
        if (x.to.startsWith("c")) throw new Error("Mailgun error: 400 {\"message\":\"'to' parameter is not a valid address. please check documentation\"}");
      });
      expect((await send(id)).body).toMatchObject({ sent: 1, skipped: 2, left: 1, failed: 1 });
      mail.mockClear();
      mail.mockResolvedValue(undefined);
      expect((await cron()).emailsSent).toBe(1);
      expect(to()).toEqual(["b"]);
      expect((await cron()).emailsSent).toBe(0);
    });

    it("届いたか分からない人には自動で送り直さない。人数を出し、自分で選んだときだけ送る", async () => {
      members.list = paid("a", "b", "c");
      const id = await article("published");
      mail.mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
      // 返事が来ないときは、被害を広げないよう 1 人で止める
      expect((await send(id)).body).toMatchObject({ sent: 0, unknown: 1, left: 2 });
      await cron();
      expect(mail).toHaveBeenCalledTimes(1); // 間隔を空ける
      await waited();
      expect((await cron()).emailsSent).toBe(2);
      expect((await send(id)).body).toMatchObject({ sent: 0, unknown: 1, left: 0 });
      expect(mail).toHaveBeenCalledTimes(3);
      expect((await send(id, { unknown: true })).body).toMatchObject({ sent: 1, unknown: 0 });
      expect(to()).toEqual(["a", "a", "b", "c"]);
    });

    it("返事が来ない障害が続いても、不明の人を増やし続けない", async () => {
      members.list = many(30);
      const id = await article("published");
      mail.mockRejectedValue(new DOMException("timeout", "TimeoutError"));
      await send(id);
      const gaps: number[] = [];
      for (let i = 0; i < 6; i++) {
        const w = await m.db.pool.query(`SELECT extract(epoch FROM next_try_at - now()) / 60 AS min FROM drinews_deliveries WHERE article_id = $1`, [id]);
        gaps.push(Math.round(Number(w.rows[0].min)));
        await waited();
        await cron();
      }
      expect(gaps).toEqual([10, 20, 40, 80, 160, 160]);
      expect(mail).toHaveBeenCalledTimes(7);
      mail.mockReset();
      mail.mockResolvedValue(undefined);
      await waited();
      expect((await cron()).emailsSent).toBe(23);
    });

    it("メールの送り先ごと落ちていたら、全員は試さずに止めて、次の実行で続きから送る", async () => {
      members.list = many(30);
      // 400 でも、宛先でなく差出人の設定などの誤りは、全員に共通なので同じ扱い
      for (const why of ["502 down", "400 from parameter is missing", "400 {\"message\":\"'from' parameter is not a valid address\"}"]) {
        const id = await article("published");
        mail.mockReset();
        mail.mockRejectedValue(new Error(`Mailgun error: ${why}`));
        await send(id);
        expect(mail.mock.calls.length).toBeLessThan(15);
        mail.mockReset();
        mail.mockResolvedValue(undefined);
        await waited();
        expect((await cron()).emailsSent).toBe(30);
      }
    });

    it("先頭の数人がいつも失敗しても、残りの人には届く。同じ人への試しは 5 回まで", async () => {
      members.list = many(12);
      const id = await article("published");
      mail.mockImplementation(async (x) => {
        if (x.to < "m05") throw new Error("Mailgun error: 500 oops");
      });
      await send(id);
      for (let i = 0; i < 12; i++) {
        await waited();
        await cron();
      }
      const n = (who: string) => mail.mock.calls.filter(([x]) => x.to.startsWith(who)).length;
      expect(["m05", "m11"].map(n)).toEqual([1, 1]);
      expect(["m00", "m04"].map(n)).toEqual([5, 5]);
      expect((await send(id)).body).toMatchObject({ sent: 0, already: 7, failed: 5, left: 0 }); // 「配信済み」に混ぜない
      expect((await row(id)).status).toBe("published");
    });

    it("たまの無応答では間隔を延ばさず、全員が 1 度は試される", async () => {
      members.list = many(30);
      const id = await article("published");
      let n = 0;
      mail.mockImplementation(async () => {
        if (++n % 7 === 0) throw new DOMException("timeout", "TimeoutError");
      });
      await send(id);
      for (let i = 0; i < 6; i++) {
        const w = await m.db.pool.query(`SELECT extract(epoch FROM next_try_at - now()) / 60 AS min FROM drinews_deliveries WHERE article_id = $1 AND completed_at IS NULL`, [id]);
        if (!w.rows[0]) break;
        expect(Math.round(Number(w.rows[0].min))).toBe(10);
        await waited();
        await cron();
      }
      expect(new Set(to()).size).toBe(30);
      expect(mail).toHaveBeenCalledTimes(30);
    });

    it("送っている途中で下書きに戻すと、そこで止まる", async () => {
      members.list = many(12);
      const id = await article("published");
      let n = 0;
      mail.mockImplementation(async () => {
        if (++n === 3) await m.lib.unpublishDrinews(id);
      });
      await send(id);
      await waited();
      await cron();
      expect(mail).toHaveBeenCalledTimes(3);
    });

    it("再起動で途中で切れた配信も、続きから送る", async () => {
      members.list = paid("a", "b", "c");
      const id = await article("published");
      // a まで送ったところで切れた状態を作る
      await m.db.pool.query(`INSERT INTO drinews_deliveries (article_id) VALUES ($1)`, [id]);
      await m.db.pool.query(`INSERT INTO drinews_delivery_log (article_id, email, status) VALUES ($1, 'a@test.local', 'sent'), ($1, 'b@test.local', 'sending')`, [id]);
      expect((await cron()).emailsSent).toBe(1);
      expect(to()).toEqual(["c"]);
      expect((await send(id)).body).toMatchObject({ sent: 0, unknown: 1 }); // b は届いたか分からない
    });

    it("下書きに戻した記事・1 日より前の頼み・この仕組みより前の記事は、自動で送らない", async () => {
      members.down = true;
      const back = await article("draft", PAST);
      await cron();
      await m.lib.unpublishDrinews(back);
      await m.lib.publishDrinews(back); // もう一度公開しても、メールは自分で押すまで出ない
      const old = await article("published");
      await send(old);
      await m.db.pool.query(`UPDATE drinews_deliveries SET requested_at = now() - interval '25 hours' WHERE article_id = $1`, [old]);
      await article("published"); // 配信の記録が無い
      members.down = false;
      expect((await cron()).emailsSent).toBe(0);
      expect(mail).not.toHaveBeenCalled();
    });

    it("この仕組みより前に予約で配信した記事は、手動でも送らない（全員に 2 通目が行く）", async () => {
      const id = await article("published", PAST);
      await m.db.pool.query(`UPDATE drinews_articles SET published_at = scheduled_at WHERE id = $1`, [id]);
      const r = await send(id);
      expect(r.status).toBe(409);
      expect(r.body.error).toContain("配信済み");
      expect(mail).not.toHaveBeenCalled();
    });

    it("記録を始める前に公開した号は、2 通目になりうると確かめてからでないと送らない", async () => {
      const id = await article("published");
      await m.db.pool.query(`UPDATE drinews_articles SET published_at = '2026-12-01' WHERE id = $1`, [id]);
      const r = await send(id);
      expect(r).toMatchObject({ status: 409, body: { code: "no_record" } });
      expect(mail).not.toHaveBeenCalled();
      expect((await send(id, { force: true })).body).toMatchObject({ sent: 1 });
    });

    it("前の号を下書きに戻して出し直しても、確かめずに全員へは送らない（公開し直し・予約し直し）", async () => {
      const old = async () => {
        const id = await article("published");
        await m.db.pool.query(`UPDATE drinews_articles SET published_at = '2026-12-01' WHERE id = $1`, [id]);
        await m.lib.postDrinewsToFeed((await m.lib.getDrinews(id))!);
        await m.lib.unpublishDrinews(id);
        return id;
      };
      web.email = OWNER;
      const a = await old();
      await m.lib.publishDrinews(a);
      expect((await send(a)).body.code).toBe("no_record");

      const b = await old();
      const sch = await m.schedule.POST(json("POST", { scheduledAt: PAST }), P(b));
      expect((await sch.json()).note).toContain("自動では送りません");
      expect(await cron()).toEqual({ published: [b], emailsSent: 0 });
      expect(await cron()).toEqual({ published: [], emailsSent: 0 });
      expect(mail).not.toHaveBeenCalled();

      // ふつうの新しい下書きの予約には、何も言わずに配信する
      const c = await article();
      expect((await (await m.schedule.POST(json("POST", { scheduledAt: PAST }), P(c))).json()).note).toBeNull();
      expect(await cron()).toEqual({ published: [c], emailsSent: 1 });
    });
  });
});
