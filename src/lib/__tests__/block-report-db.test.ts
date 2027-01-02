/**
 * ⃠ ブロックと ⚑ 通報（lib/blocks.ts・reports.ts・suspend.ts、オーナー 2026-12-28）。
 * 漏れのテスト: ブロックした相手の発言には目印（SECRET）を入れ、読む窓口を全部通して、ブロックした人（ME）の答えに
 * 出ないこと・ほかの人（EVE）には出ることを見る。新しい読む窓口を足したら readers に足す。
 * DM_TEST_DATABASE_URL があるときだけ動く（使い捨ての DB）。プッシュ・AI・Ghost は差し替え。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import os from "os";
import path from "path";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "fs/promises";
import sharp from "sharp";

const pushed: { to: string; payload: any }[] = [];
vi.mock("../apns", () => ({
  apnsEnabled: () => true,
  isDeadToken: () => false,
  sendApns: async (to: string, _e: string, payload: any) => (pushed.push({ to, payload }), { status: 200 }),
}));
let owners: string[] = [];
vi.mock("../push-devices", () => ({
  pushDeviceOwners: async () => owners,
  activePushDevices: async (emails: string[] | null) =>
    (emails ?? owners).map((email) => ({ email, apnsToken: email, environment: "production", notifyMode: "all", quietHours: false, notifyTimeline: true, notifyShogi: true })),
  markPushSent: async () => {},
  removePushDevice: async () => {},
}));
const aiCalls: string[] = [];
vi.mock("../sakura", () => ({
  SAKURA_MODEL: "m",
  BEAGLE_MODEL: "m",
  sakuraChat: async (o: { messages: { content: string }[] }) => (aiCalls.push(o.messages.map((x) => x.content).join("\n")), { content: "・まとめ", model: "m" }),
}));
vi.mock("../ghost", async (orig) => ({
  ...(await orig<typeof import("../ghost")>()),
  listMembers: async () => [],
  findMemberByEmail: async (email: string) => ({ id: email, email, name: "x", status: "paid" }),
}));
vi.mock("../clubs", async (orig) => ({ ...(await orig<typeof import("../clubs")>()), classifyPost: async () => null }));
// ブラウザの通知は本物の sendWebPush を通し、送る所だけ差し替える（宛先の絞り込みの漏れに気づけるように）
const webPushed: { to: string; body: string }[] = [];
vi.mock("web-push", () => ({
  setVapidDetails: () => {},
  sendNotification: async (s: { endpoint: string }, body: string) => void webPushed.push({ to: s.endpoint, body }),
}));
let viewer = "";
vi.mock("../session", async (orig) => ({ ...(await orig<typeof import("../session")>()), getSessionEmail: async () => viewer }));

const URL_ = process.env.DM_TEST_DATABASE_URL;
if (URL_) process.env.DATABASE_URL = URL_;
const d = URL_ ? describe : describe.skip;
const SECRET = "ひみつ目印QX";
const stamp = Date.now();
const mail = (n: string) => `br-${n}-${stamp}@test.local`;
const [ME, BAD, EVE] = ["me", "bad", "eve"].map(mail);
const ADMIN = "drikin@gmail.com";
const ADMIN2 = "matsuo@gmail.com";
type A = { email: string; userId: string };
let me: A, bad: A, eve: A;

type Mods = {
  db: typeof import("../db"); blocks: typeof import("../blocks"); chat: typeof import("../chat"); dm: typeof import("../dm");
  gdm: typeof import("../gdm"); posts: typeof import("../posts"); pub: typeof import("../publish"); muted: typeof import("../muted-words");
  notif: typeof import("../notifications"); react: typeof import("../reactions"); user: typeof import("../user"); cu: typeof import("../chat-catchup");
  live: typeof import("../live"); rep: typeof import("../reports"); sus: typeof import("../suspend"); push: typeof import("../push-notify");
  personal: typeof import("../personal-live"); login: typeof import("../login"); session: typeof import("../session");
};
let m: Mods;
const sql = (q: string, p: unknown[] = []) => m.db.pool.query(q, p);
const wait = (ms = 200) => new Promise((r) => setTimeout(r, ms));
const status = async (p: Promise<unknown>) => p.then(() => 200, (e) => (e as { status?: number }).status ?? 500);
let tmp = "";

d("ブロックと通報（DB）", () => {
  beforeAll(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), "br-"));
    process.env.REPORT_MEDIA_DIR = path.join(tmp, "reports");
    process.env.DM_MEDIA_DIR = path.join(tmp, "dm");
    await mkdir(process.env.DM_MEDIA_DIR);
    for (const f of ["DM_ENABLED", "GROUP_DM_ENABLED", "BEAGLE_SERVER_ENABLED", "SHOGI_ENABLED"]) process.env[f] = "1";
    process.env.WEB_PUSH_PUBLIC_KEY = process.env.WEB_PUSH_PRIVATE_KEY = "x";
    const [db, blocks, chat, dm, gdm, posts, pub, muted, notif, react, user, cu, live, rep, sus, push, personal, login, session] = await Promise.all([
      import("../db"), import("../blocks"), import("../chat"), import("../dm"), import("../gdm"), import("../posts"), import("../publish"), import("../muted-words"),
      import("../notifications"), import("../reactions"), import("../user"), import("../chat-catchup"), import("../live"), import("../reports"), import("../suspend"),
      import("../push-notify"), import("../personal-live"), import("../login"), import("../session"),
    ]);
    m = { db, blocks, chat, dm, gdm, posts, pub, muted, notif, react, user, cu, live, rep, sus, push, personal, login, session };
    await sql(`CREATE TABLE IF NOT EXISTS drinews_articles (id SERIAL PRIMARY KEY, author_email TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '', body_md TEXT NOT NULL DEFAULT '', body_html TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft', scheduled_at TIMESTAMPTZ, published_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
      CREATE TABLE IF NOT EXISTS drinews_comments (id SERIAL PRIMARY KEY, article_id INTEGER REFERENCES drinews_articles(id),
      author_email TEXT NOT NULL DEFAULT '', author_name TEXT, comment TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now());`);
    await db.initSchema();
    const actor = async (email: string, name: string): Promise<A> => {
      await sql(`INSERT INTO user_profiles (email, display_name) VALUES ($1, $2) ON CONFLICT (email) DO UPDATE SET display_name = $2`, [email, name]);
      return { email, userId: await user.ensureUserId(email) };
    };
    me = await actor(ME, "わたし");
    bad = await actor(BAD, `${SECRET}さん`);
    eve = await actor(EVE, "いぶ");
    await actor(ADMIN, "管理一");
    await actor(ADMIN2, "管理二");
    for (const e of [ME, BAD, EVE]) await sql(`INSERT INTO sessions (token, email, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [`t-${e}`, e]);
    await sql(`DELETE FROM push_subscriptions`); // 同じ DB を使うほかのテストの残り（走る順番に左右されないように）
    for (const e of [ME, EVE]) await sql(`INSERT INTO push_subscriptions (email, endpoint, p256dh, auth) VALUES ($1, $1, 'k', 'a')`, [e]);
  });
  beforeEach(async () => {
    await wait(); // 前のテストの、応答のあとの知らせ
    await sql(`DELETE FROM user_blocks; DELETE FROM chat_messages; DELETE FROM content_reports; DELETE FROM suspended_members; DELETE FROM dm_messages; DELETE FROM rate_limits; DELETE FROM notifications;`);
    m.push.__resetThrottleForTests();
    pushed.length = 0;
    aiCalls.length = 0;
    owners = [ME, BAD, EVE];
  });
  afterAll(async () => {
    if (!m) return;
    await wait();
    await sql(`DELETE FROM posts WHERE author_email LIKE 'br-%'; DELETE FROM sessions WHERE email LIKE 'br-%'; DELETE FROM gdm_groups;
      DELETE FROM user_blocks; DELETE FROM content_reports; DELETE FROM chat_messages; DELETE FROM dm_messages; DELETE FROM notifications;`);
    await m.db.pool.end();
    await rm(tmp, { recursive: true, force: true });
  });

  const publish = async (email: string, text: string, parentId?: number) => {
    const r = await m.pub.publishPost(email, { text, parentId });
    expect(r.status).toBe(201);
    return r.body.post.id as number;
  };

  it("読む窓口のどこにも、ブロックした人の発言・名前が出ない。ほかの人には出る", async () => {
    // 前からあるもの
    const root = await publish(ME, `わたしの投稿 ${stamp}`);
    const badPost = await publish(BAD, `${SECRET} 投稿 ${stamp}`);
    await publish(BAD, `${SECRET} 返信 ${stamp}`, root);
    const chatBad = await m.chat.sendChatMessage(BAD, `${SECRET} チャット @わたし`);
    const chatEve = await m.chat.sendChatMessage(EVE, "いぶの返信", null, [], chatBad.id);
    for (let i = 0; i < 11; i++) await m.chat.sendChatMessage(EVE, `話 ${i}`);
    await m.react.toggleReaction("chat", chatEve.id, BAD, "👍");
    await m.react.toggleReaction("chat", chatEve.id, ME, "👍");
    const dmId = (await m.dm.sendDm(bad, me.userId, `${SECRET} DM`)).id;
    const g = await m.gdm.createGroup(eve, "ぐるーぷ", [me.userId, bad.userId]);
    const gm = await m.gdm.sendGroupMessage(bad, g.id, `${SECRET} グループ`);
    const gmEve = await m.gdm.sendGroupMessage(eve, g.id, "いぶのグループ発言");
    await m.gdm.reactGroupMessage(bad, gmEve.id, "👍");
    const pollPost = await publish(BAD, `${SECRET} 投票 ${stamp}`);
    await sql(`INSERT INTO post_polls (post_id, question, ends_at) VALUES ($1, $2, now() + interval '1 hour')`, [pollPost, `${SECRET}?`]);
    await sql(`INSERT INTO post_poll_options (post_id, label, sort_order) VALUES ($1, 'a', 0), ($1, 'b', 1)`, [pollPost]);
    const url = `https://example.com/news/${stamp}`;
    await sql(`INSERT INTO posts (author_email, author_name, text, url_preview) VALUES ($1, 'x', $2, $3)`, [BAD, `${SECRET} ${url}`, JSON.stringify({ url, title: "t" })]);
    const article = (await sql(`INSERT INTO drinews_articles (author_email, title, status) VALUES ($1, 'a', 'published') RETURNING id`, [EVE])).rows[0].id;
    await sql(`INSERT INTO drinews_comments (article_id, author_email, author_name, comment) VALUES ($1, $2, 'x', $3)`, [article, BAD, SECRET]);
    await wait();
    expect(await m.blocks.setUserBlocked(ME, BAD, true)).toEqual({ ok: true });

    const readers: Record<string, (a: A) => Promise<unknown>> = {
      timeline: async (a) => m.posts.listPosts({ viewerEmail: a.email, limit: 50, mutedWords: await m.muted.getMutedWords(a.email) } as any),
      profile: async (a) => m.posts.listPosts({ viewerEmail: a.email, author: BAD, limit: 50, mutedWords: await m.muted.getMutedWords(a.email) } as any),
      search: async (a) => m.posts.listPosts({ viewerEmail: a.email, search: SECRET, limit: 50, mutedWords: await m.muted.getMutedWords(a.email) } as any),
      since: async (a) => (await import("../agent-posts-since")).listPostsSince({ email: a.email } as any, root, 50, [], await m.muted.getMutedWords(a.email)),
      hot: async (a) => [await m.posts.listHotTopics(a.email, 5, await m.muted.getMutedWords(a.email)), a === eve ? SECRET : ""],
      chatWindow: (a) => m.chat.listChatMessages({ viewerEmail: a.email, from: chatBad.id, to: chatEve.id }),
      chatAfter: (a) => m.chat.listChatMessages({ viewerEmail: a.email, after: chatBad.id - 1 }),
      thread: async (a) => m.posts.getPostThread(root, a.email, await m.muted.getMutedWords(a.email)),
      openedPost: async (a) => m.posts.getPostThread(badPost, a.email, await m.muted.getMutedWords(a.email)),
      chat: (a) => m.chat.listChatMessages({ viewerEmail: a.email }),
      chatIds: (a) => m.chat.listChatMessages({ viewerEmail: a.email, ids: [chatBad.id, chatEve.id] }),
      chatOne: (a) => m.chat.getChatMessage(chatBad.id, a.email),
      chatReplied: (a) => m.chat.getChatMessage(chatEve.id, a.email),
      chatReactions: async (a) => [...(await m.react.getReactions("chat", [chatEve.id], a.email)).values()],
      polls: async (a) => {
        viewer = a.email;
        return (await (await import("../../app/api/poll/feed/route")).GET({} as any)).json();
      },
      duplicatesUrl: async (a) => (await import("../duplicates")).findDuplicates({ text: url, authorEmail: a.email }),
      duplicatesText: async (a) => (await import("../duplicates")).findDuplicates({ text: `${SECRET} 投稿 ${stamp}`, authorEmail: a.email }),
      drinews: async (a) => (await import("../drinews")).listComments(article, a.email),
      notifications: async (a) => (a === me ? m.notif.listNotifications(a.email) : [SECRET]),
      dmList: async (a) => (a === me ? m.dm.listDmConversations(a) : [SECRET]),
      dmThread: async (a) => (a === me ? { ...(await m.dm.listDmMessages(a, bad.userId)), peer: null } : [SECRET]),
      dmOne: async (a) => (a === me ? m.dm.getDmMessage(a, dmId) : [SECRET]),
      // 出入りの知らせの行（「〇〇が△△を追加しました」）の名前は、メンバーの一覧と同じ情報なので残る
      gdmThread: async (a) => (await m.gdm.getGroupThread(a, g.id)).messages.filter((x) => x.kind === "text" || x.hidden),
      gdmOne: async (a) => (await m.gdm.getGroupMessage(a, gm.id))!.message,
      gdmList: async (a) => (await m.gdm.listGroups(a)).groups.map((x) => x.last_message?.kind).concat(a === eve ? SECRET as any : []),
      catchup: async (a) => {
        aiCalls.length = 0;
        m.cu.__resetCatchupForTests();
        expect((await m.cu.chatCatchup(a.email, 0)).ok).toBe(a === me);
        return a === me ? aiCalls : [SECRET];
      },
    };
    for (const [name, read] of Object.entries(readers)) {
      expect(JSON.stringify(await read(me)), `${name}: ブロックした人`).not.toContain(SECRET);
      if (name === "catchup") continue;
      expect(JSON.stringify(await read(eve)), `${name}: ほかの人（見えるはず）`).toContain(SECRET);
    }
    // 引用は「無くなった発言」と同じ形。数え方からも外れる
    expect((await m.chat.getChatMessage(chatEve.id, ME))!.replyTo).toMatchObject({ authorName: null, excerpt: "" });
    expect(await m.dm.getDmUnreadTotal(ME)).toBe(0);
    expect(await m.gdm.getGdmUnreadTotal(ME)).toBe(1); // いぶの 1 件だけ
    expect(await m.notif.countUnreadNotifications(ME)).toBe(0);
    // グループでは 1 行だけ残る（古いアプリも出せる kind "system"）
    const line = (await m.gdm.getGroupThread(me, g.id)).messages.find((x) => x.id === gm.id)!;
    expect(line).toMatchObject({ kind: "system", body: m.blocks.BLOCKED_LINE, images: [], from_id: null, hidden: true });

    // 外せば戻る
    await m.blocks.setUserBlocked(ME, BAD, false);
    expect(JSON.stringify(await m.dm.listDmMessages(me, bad.userId))).toContain(SECRET);
    expect(JSON.stringify(await m.chat.listChatMessages({ viewerEmail: ME }))).toContain(SECRET);
  });

  it("新しい投稿・チャット・グループの発言は、知らせもプッシュも配信も届かない", async () => {
    const root = await publish(ME, `新しい投稿 ${stamp}`);
    const g = await m.gdm.createGroup(eve, "ぐるーぷ2", [me.userId, bad.userId]);
    await wait();
    await m.blocks.setUserBlocked(ME, BAD, true);
    const got: any[] = [];
    m.personal.personalBus.on(m.personal.personalKey(ME), (e) => got.push(e));
    pushed.length = webPushed.length = 0;
    await publish(BAD, `${SECRET} @わたし ${stamp}`, root);
    await publish(BAD, `${SECRET} 単独 @わたし ${stamp}`);
    await m.chat.sendChatMessage(BAD, `${SECRET} @わたし`);
    await m.gdm.sendGroupMessage(bad, g.id, `${SECRET} グループ`);
    await wait(400);
    m.personal.personalBus.removeAllListeners(m.personal.personalKey(ME));
    expect(pushed.filter((p) => p.to === ME)).toEqual([]);
    expect(pushed.filter((p) => p.to === EVE).length).toBeGreaterThan(0);
    expect(webPushed.map((p) => p.to)).toEqual([EVE, EVE]); // ブラウザの通知（投稿と返信）
    expect(JSON.stringify(got)).not.toContain(SECRET);
    expect((await sql(`SELECT count(*)::int c FROM notifications WHERE user_email = $1`, [ME])).rows[0].c).toBe(0);
  });

  it("全員向けの配信: 発言・編集は落とし、引用と名前だけ消す。ブロックを変えると開いたままの接続にも効く", async () => {
    const w = await m.blocks.watchBlocks(ME);
    const ev = (over: object = {}) => ({ type: "chat", action: "create", message: { id: 1, authorId: bad.userId, body: SECRET, ...over } }) as any;
    expect(m.blocks.liveForViewer(ev(), w.ids())).not.toBeNull();
    await m.blocks.setUserBlocked(ME, BAD, true);
    await wait(100);
    expect(m.blocks.liveForViewer(ev(), w.ids())).toBeNull();
    expect(m.blocks.liveForViewer({ ...ev(), action: "edit" }, w.ids())).toBeNull();
    expect(m.blocks.liveForViewer({ type: "chat", action: "delete", message: { id: 1 } } as any, w.ids())).not.toBeNull();
    const reply = m.blocks.liveForViewer(ev({ authorId: eve.userId, body: "x", replyTo: { id: 9, authorName: SECRET, excerpt: SECRET, authorId: bad.userId } }), w.ids());
    expect(JSON.stringify(reply)).not.toContain(SECRET);
    expect(m.blocks.liveForViewer({ type: "post", action: "create", postId: 1, authorId: bad.userId } as any, w.ids())).toBeNull();

    expect(m.blocks.liveForViewer({ type: "poll", action: "vote", postId: 1, poll: {}, authorId: bad.userId } as any, w.ids())).toBeNull();

    // 本物の配信（返信の引用・リアクション）も、見る人ごとに落とせる形で流れている
    const seen: any[] = [];
    const on = (e: any) => seen.push(m.blocks.liveForViewer(e, w.ids()));
    m.live.liveBus.on("change", on);
    const b = await m.chat.sendChatMessage(BAD, `${SECRET} 元`);
    const r = await m.chat.sendChatMessage(EVE, "返信", null, [], b.id);
    await m.chat.editChatMessageAndBroadcast(r.id, EVE, "返信を直した");
    await m.react.toggleReaction("chat", r.id, BAD, "👍");
    await wait();
    m.live.liveBus.off("change", on);
    expect(seen.length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(seen)).not.toContain(SECRET);
    const rx = seen.find((e) => e?.type === "chat_reaction");
    expect(rx.reactions[0]).toMatchObject({ count: 1, reactors: [] });
    w.close();
  });

  it("DM は両方向とも止まる（送信・編集・リアクション・グループへの追加・将棋の指名）。文は会員でない相手と同じ", async () => {
    const sent = await m.dm.sendDm(bad, me.userId, "前の DM");
    await m.blocks.setUserBlocked(ME, BAD, true);
    expect(await status(m.dm.sendDm(bad, me.userId, "x"))).toBe(403);
    expect(await status(m.dm.sendDm(me, bad.userId, "x"))).toBe(403);
    expect(await status(m.dm.editDm(bad, sent.id, SECRET))).toBe(403);
    expect(await status(m.dm.reactDm(bad, sent.id, "👍"))).toBe(403);
    expect(await status(m.gdm.createGroup(bad, "x", [me.userId]))).toBe(403);
    const g = await m.gdm.createGroup(bad, "y", [eve.userId]);
    expect(await status(m.gdm.addMembers(bad, g.id, [me.userId]))).toBe(403);
    const shogi = await import("../shogi");
    expect(await status((shogi as any).createGame(bad, { mode: "blitz", invitee_user_id: me.userId }))).toBe(400);
    // 相手の側: 前の会話は読めて、送れないことだけ分かる。会員でなくなった人と同じ文
    const their = await m.dm.listDmMessages(bad, me.userId);
    expect(their).toMatchObject({ can_send: false });
    expect(their.messages.length).toBe(1);
    expect(their).not.toHaveProperty("blocked");
    const why = await m.dm.sendDm(bad, me.userId, "x").catch((e) => e.message);
    await sql(`UPDATE sessions SET expires_at = now() - interval '1 day' WHERE email = $1`, [EVE]);
    const gone = await m.dm.sendDm(bad, eve.userId, "x").catch((e) => e.message);
    await sql(`UPDATE sessions SET expires_at = now() + interval '1 day' WHERE email = $1`, [EVE]);
    expect(why).toBe(gone);
    // 自分の側: ブロック中と分かる
    expect(await m.dm.listDmMessages(me, bad.userId)).toMatchObject({ blocked: true, messages: [], can_send: false });
  });

  it("自分・ビーグルはブロックできない。相手が管理者でもブロックでき、公式の DM は届く", async () => {
    expect(await m.blocks.setUserBlocked(ME, ME, true)).toHaveProperty("error");
    expect(await m.blocks.setUserBlocked(ME, m.posts.SYSTEM_EMAIL, true)).toHaveProperty("error");
    expect(await m.blocks.setUserBlocked(ME, ADMIN, true)).toEqual({ ok: true });
    expect(await m.dm.sendSystemDm(ME, "お知らせ")).toBeGreaterThan(0);
  });

  const report = (a: A, kind: string, id: number, over: object = {}) => m.rep.createReport(a.email, { kind, id, reason: "harassment", ...over });

  it("通報: 読めるものだけ・写しを取る・管理者にだけ知らせる・同じものは増えない", async () => {
    const post = await publish(BAD, `${SECRET} 通報される投稿 ${stamp}`);
    expect((await report(me, "post", post, { detail: "くわしく" })).status).toBe(200);
    expect((await report(me, "post", post, { reason: "spam", detail: "まだ続く" })).status).toBe(200);
    await wait();
    const list = await m.rep.listReports(ADMIN);
    expect(list.open).toBe(1);
    expect(list.reports[0]).toMatchObject({ kind: "post", detail: "くわしく\n（追記）迷惑な宣伝・詐欺：まだ続く", openPostId: post, canDelete: true, reporter: { name: "わたし" } });
    expect(JSON.stringify(list)).not.toContain("@");
    const told = (await sql(`SELECT recipient_email, body FROM dm_messages`)).rows;
    expect(told.map((x) => x.recipient_email)).toEqual(expect.arrayContaining([ADMIN, ADMIN2]));
    expect(told.every((x) => !x.body.includes(SECRET) && !x.body.includes("わたし") && !x.recipient_email.startsWith("br-"))).toBe(true);
    // 読めない・無い・自分の・形がおかしい
    const dm = await m.dm.sendDm(bad, me.userId, `${SECRET} DM`);
    expect((await report(eve, "dm", dm.id)).status).toBe(404);
    expect((await report(bad, "dm", dm.id)).status).toBe(404);
    expect((await report(me, "dm", dm.id)).status).toBe(200);
    expect((await report(me, "dm", 2147483000)).body).toEqual((await report(eve, "dm", dm.id)).body);
    expect((await report(bad, "post", post)).status).toBe(400);
    expect((await report(me, "post", post, { reason: "toString" })).status).toBe(400);
    expect((await report(me, "voice", 1)).status).toBe(400);
    // グループ: 入る前の発言は通報できない
    const g = await m.gdm.createGroup(bad, "z", [eve.userId]);
    const gm = await m.gdm.sendGroupMessage(bad, g.id, "前の発言");
    await m.gdm.addMembers(eve, g.id, [me.userId]);
    expect((await report(me, "gdm", gm.id)).status).toBe(404);
    expect((await report(eve, "gdm", gm.id)).status).toBe(200);
    // 会員には一覧も操作も見えない
    expect((await m.rep.listReports(EVE)).reports).toEqual([]);
    expect((await m.rep.actOnReport(EVE, list.reports[0].id, "suspend")).status).toBe(404);
  });

  it("管理者が通報されたら、本人には知らせず、一覧にも操作にも出ない", async () => {
    const post = await publish(ADMIN, `管理者の投稿 ${stamp}`);
    await report(me, "post", post);
    await wait();
    expect((await m.rep.listReports(ADMIN)).reports).toEqual([]);
    const l = await m.rep.listReports(ADMIN2);
    expect(l.reports.length).toBe(1);
    expect((await m.rep.actOnReport(ADMIN, l.reports[0].id, "handled")).status).toBe(404);
    expect((await m.rep.actOnReport(ADMIN2, l.reports[0].id, "suspend")).status).toBe(400);
    expect((await sql(`SELECT 1 FROM dm_messages WHERE recipient_email = $1`, [ADMIN])).rowCount).toBe(0);
    await sql(`DELETE FROM posts WHERE id = $1`, [post]);
  });

  it("管理者は投稿を消せる・利用を止められる・戻せる", async () => {
    const post = await publish(BAD, `消される投稿 ${stamp}`);
    await report(me, "post", post);
    const id = (await m.rep.listReports(ADMIN)).reports[0].id;
    expect((await m.rep.actOnReport(ADMIN, id, "delete")).status).toBe(200);
    expect((await sql(`SELECT 1 FROM posts WHERE id = $1`, [post])).rowCount).toBe(0);
    expect((await m.rep.listReports(ADMIN)).reports[0]).toMatchObject({ contentDeleted: true, canDelete: false, openPostId: null });
    // ふつうの会員が人の投稿を消せないのは今までどおり
    const p2 = await publish(EVE, `いぶの投稿 ${stamp}`);
    expect((await m.posts.deletePost(p2, BAD)).ok).toBe(false);

    await sql(`INSERT INTO agent_tokens (token_hash, email, scopes, device_name, expires_at) VALUES ($1, $2, '{read}', 'x', now() + interval '1 day')`, [`h-${stamp}`, BAD]);
    expect((await m.rep.actOnReport(ADMIN, id, "suspend")).body).toMatchObject({ suspended: true });
    expect((await sql(`SELECT 1 FROM sessions WHERE email = $1`, [BAD])).rowCount).toBe(0);
    expect((await sql(`SELECT 1 FROM agent_tokens WHERE email = $1 AND revoked_at IS NULL`, [BAD])).rowCount).toBe(0);
    const link = async () => {
      const t = `link-${Math.random()}`;
      const h = (await import("crypto")).createHash("sha256").update(t).digest("hex");
      await sql(`INSERT INTO login_requests (email, code_hash, link_hash, expires_at) VALUES ($1, '', $2, now() + interval '5 minutes')`, [BAD, h]);
      return m.login.verifyLoginLink(t, null);
    };
    expect(await status(link())).toBe(403);
    // すり抜けて入った端末も、後始末で切れる
    await sql(`INSERT INTO sessions (token, email, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [`late-${stamp}`, BAD]);
    expect(await m.sus.cutSuspendedLogins()).toBe(1);
    expect((await sql(`SELECT 1 FROM sessions WHERE email = $1`, [BAD])).rowCount).toBe(0);
    // 確かめてから作るまでの間に止められたログインも、その場で切れる
    await m.session.createSession(BAD);
    expect(await m.sus.cutIfSuspended(BAD)).toBe(true);
    expect(await m.sus.cutIfSuspended(EVE)).toBe(false);
    expect((await sql(`SELECT 1 FROM sessions WHERE email = $1`, [BAD])).rowCount).toBe(0);
    await m.rep.actOnReport(ADMIN, id, "unsuspend");
    expect(await status(link())).toBe(200);
    await sql(`INSERT INTO sessions (token, email, expires_at) VALUES ($1, $2, now() + interval '1 day') ON CONFLICT DO NOTHING`, [`t-${BAD}`, BAD]);
  });

  it("DM・グループの発言を消すと開いている画面にも届く。二重に消しても、返信つきの投稿でも、未対応に戻すときの重複も", async () => {
    const dm = await m.dm.sendDm(bad, me.userId, `${SECRET} 消す DM`);
    const g = await m.gdm.createGroup(bad, "消す", [me.userId, eve.userId]);
    const gm = await m.gdm.sendGroupMessage(bad, g.id, `${SECRET} 消す発言`);
    const post = await publish(BAD, `返信つき ${stamp}`);
    await publish(EVE, `その返信 ${stamp}`, post);
    await report(me, "dm", dm.id);
    await report(me, "gdm", gm.id);
    await report(me, "post", post);
    await wait();
    const got: any[] = [];
    m.personal.personalBus.on(m.personal.personalKey(ME), (e) => got.push(e.data));
    for (const x of (await m.rep.listReports(ADMIN)).reports) {
      expect((await m.rep.actOnReport(ADMIN, x.id, "delete")).status).toBe(200);
      expect((await m.rep.actOnReport(ADMIN, x.id, "delete")).status).toBe(200);
    }
    m.personal.personalBus.removeAllListeners(m.personal.personalKey(ME));
    expect(got.filter((e) => e?.action === "edit" && e.message.body === m.dm.REMOVED_BY_ADMIN).map((e) => e.message.id).sort()).toEqual([dm.id, gm.id].sort());
    expect((await m.dm.listDmMessages(me, bad.userId)).messages).toEqual([]);
    expect((await sql(`SELECT 1 FROM posts WHERE id = $1 OR parent_id = $1`, [post])).rowCount).toBe(0);
    // 対応済みにしたあと同じ人がまた通報 → 前のものは未対応に戻せない
    await report(me, "user", 0, { user_id: bad.userId });
    const first = (await m.rep.listReports(ADMIN)).reports[0].id;
    await m.rep.actOnReport(ADMIN, first, "handled");
    await report(me, "user", 0, { user_id: bad.userId });
    expect((await m.rep.actOnReport(ADMIN, first, "reopen")).status).toBe(400);
  });

  it("DM の写真は写しを取り、管理者だけが読める。期限で消える", async () => {
    const name = `dm-br-${stamp}.png`;
    await writeFile(path.join(process.env.DM_MEDIA_DIR!, name), await sharp({ create: { width: 40, height: 30, channels: 3, background: "red" } }).png().toBuffer());
    await sql(`INSERT INTO dm_uploads (name, uploader_email) VALUES ($1, $2)`, [name, BAD]);
    const dm = await m.dm.sendDm(bad, me.userId, "写真", null, [`/api/media/${name}`]);
    await report(me, "dm", dm.id, { reason: "inappropriate" });
    const x = (await m.rep.listReports(ADMIN)).reports[0];
    expect(x.images.length).toBe(1);
    const f = x.images[0].split("/").pop()!;
    // 写真の URL を知っていても、ブロックした側からはもう開けない
    const media = await import("../dm-media");
    expect(await media.canViewDmMedia(ME, name)).toBe(true);
    await m.blocks.setUserBlocked(ME, BAD, true);
    expect(await media.canViewDmMedia(ME, name)).toBe(false);
    expect(await media.canViewDmMedia(BAD, name)).toBe(true);
    const file = await m.rep.reportMediaFile(ADMIN, f);
    expect(file?.type).toBe("image/webp");
    expect((await sharp(await readFile(file!.path)).metadata()).format).toBe("webp");
    expect(await m.rep.reportMediaFile(EVE, f)).toBeNull();
    expect(await m.rep.reportMediaFile(ADMIN, `../${f}`)).toBeNull();
    await m.rep.actOnReport(ADMIN, x.id, "handled");
    await sql(`UPDATE content_reports SET handled_at = now() - interval '89 days'`);
    expect(await m.rep.purgeOldReports()).toBe(0);
    await sql(`UPDATE content_reports SET handled_at = now() - interval '91 days'`);
    expect(await m.rep.purgeOldReports()).toBe(1);
    expect(await readdir(process.env.REPORT_MEDIA_DIR!)).toEqual([]);
  });

  it("チャットの動画も写しを取る。元が消えても管理者だけが見られ、期限で消える", async () => {
    const uploads = path.join(process.cwd(), "public", "uploads");
    await mkdir(uploads, { recursive: true });
    const name = `chat-br${stamp}.mp4`;
    const src = path.join(uploads, name);
    await writeFile(src, "0123456789");
    try {
      const say = async (body: string, images: string[], by = BAD) =>
        (await sql(`INSERT INTO chat_messages (author_email, author_name, body, images) VALUES ($1, 'x', $2, $3) RETURNING id`, [by, body, images])).rows[0].id as number;
      const id = await say("", [`/api/media/${name}`]);
      await report(me, "chat", id);
      await report(eve, "chat", id);
      const gone = await say("もう無い", ["/api/media/chat-brgone.mp4"]);
      await report(me, "chat", gone);
      const list = (await m.rep.listReports(ADMIN)).reports;
      const [x, y] = list.filter((r) => r.body === "（動画つき）");
      expect([x.video, y.video].every((v) => /^\/api\/admin\/reports\/media\/r\d+-v\.mp4$/.test(v ?? ""))).toBe(true);
      expect(x).toMatchObject({ images: [], videoMissing: false });
      expect(list.find((r) => r.body.startsWith("もう無い"))).toMatchObject({ video: null, videoMissing: true });
      // 発言を消しても（元のファイルも消える）写しは残る
      expect((await m.rep.actOnReport(ADMIN, x.id, "delete")).status).toBe(200);
      await expect(readFile(src)).rejects.toThrow();
      const f = x.video!.split("/").pop()!;
      const file = await m.rep.reportMediaFile(ADMIN, f);
      expect(file?.type).toBe("video/mp4");
      expect(await readFile(file!.path, "utf8")).toBe("0123456789");
      expect(await m.rep.reportMediaFile(EVE, f)).toBeNull();
      // 窓口: 途中からも返す・管理者でなければ 404
      const { GET } = await import("../../app/api/admin/reports/media/[name]/route");
      const get = (as: string) => {
        viewer = as;
        return GET(new Request("http://x/", { headers: { Range: "bytes=2-4" } }), { params: Promise.resolve({ name: f }) });
      };
      const part = await get(ADMIN);
      expect([part.status, part.headers.get("content-range"), part.headers.get("cache-control"), await part.text()]).toEqual([206, "bytes 2-4/10", "private, no-store", "234"]);
      expect((await get(EVE)).status).toBe(404);
      expect((await get("")).status).toBe(404);
      // 管理者が通報されたとき、その本人には見えない
      await writeFile(src, "0123456789");
      await report(me, "chat", await say("", [`/api/media/${name}`], ADMIN));
      const z = (await m.rep.listReports(ADMIN2)).reports[0].video!.split("/").pop()!;
      expect(await m.rep.reportMediaFile(ADMIN2, z)).not.toBeNull();
      expect(await m.rep.reportMediaFile(ADMIN, z)).toBeNull();
      await sql(`UPDATE content_reports SET created_at = now() - interval '181 days'`);
      await m.rep.purgeOldReports();
      expect(await readdir(process.env.REPORT_MEDIA_DIR!)).toEqual([]);
    } finally {
      await rm(src, { force: true });
    }
  });

  it("通報は 1 時間に 20 回まで（同時に送っても）", async () => {
    const ids = await Promise.all(Array.from({ length: 24 }, (_, i) => sql(`INSERT INTO posts (author_email, author_name, text) VALUES ($1, 'x', $2) RETURNING id`, [BAD, `連投 ${i}`])));
    const r = await Promise.all(ids.map((x) => report(me, "post", x.rows[0].id)));
    expect(r.filter((x) => x.status === 200).length).toBe(m.rep.REPORTS_PER_HOUR);
    expect(r.filter((x) => x.status === 429).length).toBe(4);
  });
});
