/**
 * 返信した人にも続きを知らせる（lib/thread-follow.ts、オーナー 2026-12-28）を、投稿の本物の経路（publishPost）と DB で確かめる。
 * MUTED_TEST_DATABASE_URL があるときだけ動く（使い捨ての DB）。プッシュと Ghost は差し替え。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

const pushed: { to: string; payload: any; collapseId?: string }[] = [];
vi.mock("../apns", () => ({
  apnsEnabled: () => true,
  isDeadToken: () => false,
  sendApns: async (to: string, _env: string, payload: any, o: { collapseId?: string }) => {
    pushed.push({ to, payload, collapseId: o?.collapseId });
    return { status: 200 };
  },
}));
let quietHours = false;
let timelineOn: string[] = []; // 「タイムラインの新着」をオンにした人
vi.mock("../push-devices", () => ({
  pushDeviceOwners: async () => [],
  activePushDevices: async (emails: string[] | null) =>
    (emails ?? timelineOn).map((email) => ({ email, apnsToken: email, environment: "production", notifyMode: "all", quietHours, notifyTimeline: true })),
  markPushSent: async () => {},
  removePushDevice: async () => {},
}));
const stamp = Date.now();
const mail = (n: string) => `tf-${n}-${stamp}@test.local`;
const [ROOT, ANN, BOB, CAT] = ["root", "ann", "bob", "cat"].map(mail);
let ghostDown = false;
vi.mock("../ghost", () => ({
  listMembers: async () => {
    if (ghostDown) throw new Error("ghost down");
    return [ROOT, ANN, BOB, CAT].map((email) => ({ email, name: email.split("-")[1], status: "paid" }));
  },
  findMemberByEmail: async () => null,
}));
vi.mock("../clubs", async (orig) => ({ ...(await orig<typeof import("../clubs")>()), classifyPost: async () => null }));
vi.mock("../push", () => ({ sendWebPush: async () => {} }));

const URL_ = process.env.MUTED_TEST_DATABASE_URL;
if (URL_) process.env.DATABASE_URL = URL_;
const d = URL_ ? describe : describe.skip;

let m: {
  db: typeof import("../db");
  pub: typeof import("../publish");
  tf: typeof import("../thread-follow");
  notif: typeof import("../notifications");
  push: typeof import("../push-notify");
};
const sql = (q: string, p: unknown[] = []) => m.db.pool.query(q, p);
let n = 0;
async function say(email: string, text: string, parentId?: number, whisper = false) {
  const r = await m.pub.publishPost(email, { text: `${text} ${stamp}-${n++}`, parentId, whisper });
  expect(r.status).toBe(201);
  return r.body.post.id as number;
}
/** 応答のあとの知らせが終わるまで待って、届いた相手と種類を返す。 */
async function got(replyId: number) {
  await new Promise((r) => setTimeout(r, 150));
  const r = await sql(`SELECT user_email, type, post_id FROM notifications WHERE reply_id = $1 ORDER BY user_email, type`, [replyId]);
  return r.rows.map((x) => `${x.user_email.split("-")[1]}:${x.type}`);
}
const clean = async () => {
  await sql(`DELETE FROM notifications WHERE user_email LIKE 'tf-%'`);
  await sql(`DELETE FROM posts WHERE author_email LIKE 'tf-%' OR author_email = 'system@backspace.fm'`);
  await sql(`DELETE FROM muted_users WHERE email LIKE 'tf-%'`);
};

d("返信した人にも続きを知らせる（DB）", () => {
  beforeAll(async () => {
    m = {
      db: await import("../db"),
      pub: await import("../publish"),
      tf: await import("../thread-follow"),
      notif: await import("../notifications"),
      push: await import("../push-notify"),
    };
    await sql(`CREATE TABLE IF NOT EXISTS drinews_articles (id SERIAL PRIMARY KEY, author_email TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '', body_md TEXT NOT NULL DEFAULT '', body_html TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft', scheduled_at TIMESTAMPTZ, published_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
      CREATE TABLE IF NOT EXISTS drinews_comments (id SERIAL PRIMARY KEY, article_id INTEGER REFERENCES drinews_articles(id),
      author_email TEXT NOT NULL DEFAULT '', author_name TEXT, comment TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now());`);
    await m.db.initSchema();
  });
  beforeEach(async () => {
    await clean();
    m.push.__resetThrottleForTests();
    pushed.length = 0;
    quietHours = false;
    timelineOn = [];
    ghostDown = false;
  });
  afterAll(async () => {
    if (!m) return;
    await clean();
    await m.db.pool.end();
  });

  it("投稿者が返事をすると、返信した人に届く（この機能のきっかけ）", async () => {
    const root = await say(ROOT, "活発になりにくい");
    await got(await say(ANN, "改善を続けます", root));
    pushed.length = 0;
    const back = await say(ROOT, "ありがとう", root);
    expect(await got(back)).toEqual(["ann:reply"]);
    expect(pushed.map((p) => p.to)).toEqual([ANN]);
    expect(pushed[0].payload).toMatchObject({ kind: "reply", post_id: root, reply_id: back });
    expect(pushed[0].payload.aps.alert.body).toBe("あなたも返信した投稿に返信がありました");
  });

  it("投稿者とほかの返信者の全員に 1 件ずつ・本人には来ない・一覧で自分の投稿かが分かる", async () => {
    const root = await say(ROOT, "a");
    await say(ANN, "b", root);
    await say(ANN, "b2", root);
    await say(BOB, "c", root);
    const last = await say(CAT, "d", root);
    expect(await got(last)).toEqual(["ann:reply", "bob:reply", "root:reply"]);
    expect((await m.notif.listNotifications(ANN))[0]).toMatchObject({ replyId: last, onOwnPost: false });
    expect((await m.notif.listNotifications(ROOT))[0]).toMatchObject({ replyId: last, onOwnPost: true });
  });

  it("@ で呼ばれた人は「呼ばれた」だけで、プッシュは 1 回。返信の中の @ は最初の投稿を開く", async () => {
    const root = await say(ROOT, "a");
    await say(ANN, "b", root);
    await got(await say(BOB, "c", root));
    m.push.__resetThrottleForTests();
    pushed.length = 0;
    const id = await say(ROOT, "@ann どう思う？", root);
    expect(await got(id)).toEqual(["ann:mention", "bob:reply"]);
    expect(pushed.filter((p) => p.to === ANN)).toHaveLength(1);
    expect(pushed.find((p) => p.to === ANN)!.payload).toMatchObject({ kind: "reply", post_id: root, reply_id: id });
  });

  it("投稿そのものの @ は、本文を出して投稿を開ける形で届く", async () => {
    const id = await say(ROOT, "@ann 見て");
    await got(id);
    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toMatchObject({ to: ANN, collapseId: `post-${id}`, payload: { kind: "timeline_new", post_id: id } });
  });

  it("Ghost が落ちていても、続きの知らせは届く", async () => {
    const root = await say(ROOT, "a");
    await got(await say(ANN, "b", root));
    ghostDown = true;
    expect(await got(await say(ROOT, "@ann c", root))).toEqual(["ann:reply"]);
  });

  it("うなるは続きとして知らせず、中の @ も一覧だけ（スマホは鳴らさない）", async () => {
    const root = await say(ROOT, "a");
    await say(ANN, "b", root);
    await got(await say(BOB, "c", root));
    m.push.__resetThrottleForTests();
    pushed.length = 0;
    const id = await say(ROOT, "@ann そっと", root, true);
    expect(await got(id)).toEqual(["ann:mention"]);
    expect(pushed).toHaveLength(0);
  });

  it("🔕 にすると続きは来ない・@ は来る・戻すとまた来る。投稿者も 🔕 にできる", async () => {
    const root = await say(ROOT, "a");
    await got(await say(ANN, "b", root));
    expect(await m.tf.threadNotifyState(ANN, root)).toEqual({ following: true, muted: false });
    expect((await m.tf.setThreadMutedApi(ANN, String(root), true)).body).toEqual({ apiVersion: 1, muted: true });
    expect((await m.tf.setThreadMutedApi(ANN, String(root), true)).status).toBe(200); // 2 回押しても同じ
    expect(await m.tf.threadNotifyState(ANN, root)).toEqual({ following: true, muted: true });
    expect(await got(await say(ROOT, "c", root))).toEqual([]);
    expect(await got(await say(ROOT, "@ann d", root))).toEqual(["ann:mention"]);
    await m.tf.setThreadMutedApi(ANN, String(root), false);
    expect(await got(await say(ROOT, "e", root))).toEqual(["ann:reply"]);
    await m.tf.setThreadMutedApi(ROOT, String(root), true);
    expect(await got(await say(BOB, "f", root))).toEqual(["ann:reply"]);
  });

  it("🔕 は最初の投稿だけ・でたらめな id は 404・投稿が消えれば一緒に消える", async () => {
    const root = await say(ROOT, "a");
    const rep = await say(ANN, "b", root);
    for (const id of [String(rep), "0", "abc", "99999999999", "1 OR 1=1"]) expect((await m.tf.setThreadMutedApi(ANN, id, true)).status).toBe(404);
    await m.tf.setThreadMutedApi(ANN, String(root), true);
    await sql(`DELETE FROM posts WHERE id = $1`, [root]);
    expect((await sql(`SELECT 1 FROM thread_mutes WHERE post_id = $1`, [root])).rows).toHaveLength(0);
  });

  it("その人をミュートしている会員には来ない。ビーグルには知らせない", async () => {
    const root = await say(ROOT, "a");
    await say(ANN, "b", root);
    await got(await say(BOB, "c", root));
    await sql(`INSERT INTO posts (author_email, author_name, text, parent_id, is_whisper) VALUES ('system@backspace.fm', 'ビーグル', 'わん', $1, true)`, [root]);
    await sql(`INSERT INTO muted_users (email, muted_email) VALUES ($1, $2)`, [ANN, CAT]);
    expect(await got(await say(CAT, "d", root))).toEqual(["bob:reply", "root:reply"]);
  });

  it("返信の id を親に渡しても、最初の投稿への返信になる（🔕 をすり抜けない）", async () => {
    const root = await say(ROOT, "a");
    const rep = await say(ANN, "b", root);
    await m.tf.setThreadMutedApi(ANN, String(root), true);
    const id = await say(BOB, "c", rep);
    expect((await sql(`SELECT parent_id FROM posts WHERE id = $1`, [id])).rows[0].parent_id).toBe(root);
    expect(await got(id)).toEqual(["root:reply"]);
  });

  it("@ の連投で鳴らし続けられない（投稿をまたいで 20 秒に 1 回、一覧には全部載る）", async () => {
    for (let i = 0; i < 3; i++) await got(await say(ROOT, "@ann ねえ"));
    expect(pushed.filter((p) => p.to === ANN)).toHaveLength(1);
    expect((await m.notif.listNotifications(ANN)).filter((n) => n.type === "mention")).toHaveLength(3);
  });

  it("続きの直後 20 秒以内の @ も鳴る（続きの枠に飲まれない）。投稿者が @ でも呼ばれたら 1 回", async () => {
    const root = await say(ROOT, "a");
    await got(await say(ANN, "b", root));
    await got(await say(BOB, "c", root));
    pushed.length = 0;
    const id = await say(CAT, "@ann @root これ", root);
    await got(id);
    expect(pushed.filter((p) => p.to === ANN).map((p) => p.payload.about)).toEqual(["mention"]);
    m.push.__resetThrottleForTests();
    pushed.length = 0;
    await got(await say(CAT, "@root もう一度", root));
    expect(pushed.filter((p) => p.to === ROOT)).toHaveLength(1);
  });

  it("新着もオンの人が投稿の @ で呼ばれても 1 回。ほかの人には新着として届く", async () => {
    timelineOn = [ANN, BOB, ROOT];
    await got(await say(ROOT, "@ann 見て"));
    expect(pushed.map((p) => p.to).sort()).toEqual([ANN, BOB].sort());
  });

  it("投稿が消えたら、返信した人のお知らせからも消える", async () => {
    const root = await say(ROOT, "a");
    await say(ANN, "b", root);
    await got(await say(BOB, "c", root));
    expect(await m.notif.countUnreadNotifications(ANN)).toBe(1);
    const { deletePost } = await import("../posts");
    expect((await deletePost(root, ROOT)).ok).toBe(true);
    expect(await m.notif.countUnreadNotifications(ANN)).toBe(0);
  });

  it("静かな時間: 続きは鳴らさず一覧に載る。自分の投稿への返信は今までどおり鳴る", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-27T17:00:00Z")); // 2:00 JST
    try {
      quietHours = true;
      const root = await say(ROOT, "a");
      await got(await say(ANN, "b", root));
      m.push.__resetThrottleForTests();
      pushed.length = 0;
      const id = await say(BOB, "c", root);
      expect(await got(id)).toEqual(["ann:reply", "root:reply"]);
      expect(pushed.map((p) => p.to)).toEqual([ROOT]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("続けて返信が付いても、別の投稿の知らせは落とさない（同じ投稿は 20 秒に 1 回）", async () => {
    const [r1, r2] = [await say(ROOT, "a"), await say(ROOT, "b")];
    await got(await say(ANN, "1", r1));
    await got(await say(BOB, "2", r2));
    await got(await say(BOB, "3", r2));
    expect(pushed.filter((p) => p.to === ROOT).map((p) => p.payload.post_id)).toEqual([r1, r2]);
  });
});
