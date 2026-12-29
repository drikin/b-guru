/**
 * 個人情報の守り（オーナー 2026-12-28、規約の下書きと実装の突き合わせで見つけた 5 件）を本物の PostgreSQL で確かめる。
 *  - ビーグルの判断で AI に渡す文と記録に、メールアドレスが入らない（紹介は users.user_id で指す）
 *  - 外部の AI エージェントの鍵では DM・グループ DM・その写真・流れてくる知らせに触れない。アプリの鍵は今までどおり
 *  - ログアウトしたブラウザ・別の人が使い始めたブラウザには通知を送らない
 *  - 投稿を消す・写真を外すとファイルも消え、ほかで使っているファイルは消えない
 * DM_TEST_DATABASE_URL があるときだけ動く（使い捨ての DB）。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import os from "os";
import path from "path";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "fs/promises";
import { NextRequest } from "next/server";

const aiCalls: string[] = [];
let aiAnswer = "{}";
vi.mock("../sakura", () => ({
  SAKURA_MODEL: "m", BEAGLE_MODEL: "m", SAKURA_REASONING_MODEL: "m",
  sakuraChat: async (o: { messages: { content: string }[] }) => (aiCalls.push(o.messages.map((x) => x.content).join("\n")), { content: aiAnswer, model: "m" }),
}));
vi.mock("../ghost", async (orig) => ({
  ...(await orig<typeof import("../ghost")>()),
  listMembers: async () => [],
  findMemberByEmail: async (email: string) => ({ id: email, email, name: "x", status: "paid" }),
}));
vi.mock("../clubs", async (orig) => ({ ...(await orig<typeof import("../clubs")>()), classifyPost: async () => null }));
vi.mock("../push-notify", async (orig) => ({ ...(await orig<typeof import("../push-notify")>()), pushPersonalNotification: async () => {} }));
let web: string | null = null;
vi.mock("@/lib/session", async (orig) => ({ ...(await orig<typeof import("../session")>()), getSessionEmail: async () => web, destroySession: async () => { web = null; } }));
vi.mock("@/lib/neta-auth", async (orig) => ({ ...(await orig<typeof import("../neta-auth")>()), endNetaSession: async () => {} }));

const URL_ = process.env.DM_TEST_DATABASE_URL;
if (URL_) process.env.DATABASE_URL = URL_;
process.env.DM_ENABLED = "1";
process.env.GROUP_DM_ENABLED = "1";
const d = URL_ ? describe : describe.skip;
const stamp = Date.now();
const mail = (n: string) => `pv-${n}-${stamp}@test.local`;
const [ME, YOU] = ["me", "you"].map(mail);
const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));

let m: { db: typeof import("../db"); auth: typeof import("../agent-auth"); posts: typeof import("../posts"); user: typeof import("../user"); push: typeof import("../push"); login: typeof import("../login"); dm: typeof import("../dm") };
const sql = (q: string, p: unknown[] = []) => m.db.pool.query(q, p);
let tmp = "", cwd = "", meId = "", youId = "", app = "", ext = "";
const uploads = () => path.join(tmp, "public", "uploads");
const has = (p: string) => access(p).then(() => true, () => false);

d("個人情報の守り（DB）", () => {
  beforeAll(async () => {
    cwd = process.cwd();
    tmp = await mkdtemp(path.join(os.tmpdir(), "pv-"));
    m = { db: await import("../db"), auth: await import("../agent-auth"), posts: await import("../posts"), user: await import("../user"), push: await import("../push"), login: await import("../login"), dm: await import("../dm") };
    await m.db.initSchema();
    process.chdir(tmp);
    await mkdir(uploads(), { recursive: true });
    meId = await m.user.ensureUserId(ME);
    youId = await m.user.ensureUserId(YOU);
    const scopes = ["read", "read_state", "write", "chat", "post"] as never;
    app = (await m.auth.issueAgentToken({ email: ME, deviceName: "iPhone", scopes, appIssued: true })).token;
    ext = (await m.auth.issueAgentToken({ email: ME, deviceName: "外部の AI", scopes })).token;
  });
  afterAll(async () => {
    process.chdir(cwd);
    await rm(tmp, { recursive: true, force: true });
    // 同じ DB を使うほかのテストに残さない
    await sql(`DELETE FROM push_subscriptions WHERE email = ANY($1)`, [[ME, YOU]]);
    await sql(`DELETE FROM drinews_articles WHERE author_email = $1`, [YOU]);
    await m.db.pool.end();
  });

  describe("ビーグルの判断", () => {
    it("AI に渡す文・記録にメールが入らず、紹介は user_id で届く", async () => {
      await sql(`INSERT INTO user_profiles (email, display_name, bio, updated_at) VALUES ($1, NULL, 'よろしく', now() + interval '1 hour')`, [YOU]);
      await m.posts.createPost({ authorEmail: ME, authorName: ME, text: "ビーグルさん、こんにちは", noPreview: true }); // 名前の欄がメールの人
      const { buildTimelineSignal, getRecentTimeline } = await import("../beagle/observe");
      const { decide } = await import("../beagle/decide");
      const { applyActions } = await import("../beagle/act");
      const signal = await buildTimelineSignal(new Set());
      expect(signal.profileUpdates.some((u) => u.userId === youId)).toBe(true);
      aiAnswer = JSON.stringify({ intent: "post", actions: [{ type: "introduce", userId: youId, text: `ようこそだわん #/user/${youId}` }], learnings: [], next_activity_at: null });
      aiCalls.length = 0;
      const decision = await decide({ agentMd: "", memoryMd: "", signal, news: [], recent: await getRecentTimeline(), now: new Date() });
      expect(aiCalls[0]).toContain(youId);
      expect(aiCalls[0]).toContain("こんにちは");
      for (const s of [aiCalls[0], JSON.stringify(decision)]) expect(s).not.toMatch(/@test\.local/);
      const r = await applyActions(decision, false, new Set(), 3, new Set(), 0);
      expect(r.postedIds).toHaveLength(1);
      expect((await sql(`SELECT text FROM posts WHERE id = $1`, [r.postedIds[0]])).rows[0].text).toContain(`#/user/${youId}`);
      expect((await sql(`SELECT 1 FROM beagle_profile_intros WHERE email = $1`, [YOU])).rows).toHaveLength(1);
      // 二度は紹介しない・知らない ID は何もしない。飛ばした理由にもメールを書かない
      for (const userId of ["nobody", undefined as unknown as string]) {
        const x = await applyActions({ ...decision, actions: [{ type: "introduce", userId, text: "x" }] }, false, new Set(), 3, new Set(), 0);
        expect(x.postedIds).toHaveLength(0);
        expect(JSON.stringify(x.skipped)).not.toContain("@");
      }
    });
  });

  describe("外部の AI エージェントの鍵と DM", () => {
    const req = (token: string, method = "GET", body?: unknown) =>
      new NextRequest("http://x/api", { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });

    it("DM・グループ DM の道は全部、外部の鍵に 403・アプリの鍵はそのまま", async () => {
      const root = path.join(cwd, "src/app/api/agent");
      const files: string[] = [];
      for (const top of ["dm", "gdm"]) for (const f of await readdir(path.join(root, top), { recursive: true })) if (String(f).endsWith("route.ts")) files.push(`${top}/${f}`);
      expect(files.length).toBeGreaterThanOrEqual(13);
      let n = 0;
      for (const f of files) {
        // どの道も withAgent に「…/api/agent/dm|gdm…」の名前で入っている（守りはその名前で効く）
        const src = await readFile(path.join(root, f), "utf8");
        const handlers = [...src.matchAll(/export async function (GET|POST|PATCH|PUT|DELETE)/g)].map((x) => x[1]);
        const mod = await import(/* @vite-ignore */ path.join(root, f));
        for (const h of handlers) {
          n++;
          const params = { params: Promise.resolve({ id: "1", gid: "1", userId: youId }) };
          const out = await mod[h](req(ext, h, h === "GET" ? undefined : { body: "x" }), params);
          expect([f, h, out.status]).toEqual([f, h, 403]);
          expect((await out.json()).error, f).toContain("DM はアプリ");
        }
      }
      expect(n).toBeGreaterThanOrEqual(20);
      await m.dm.sendDm({ email: YOU, userId: youId } as never, meId, "ないしょ");
      const { GET } = await import("@/app/api/agent/dm/[userId]/route");
      const ok = await GET(req(app), { params: Promise.resolve({ userId: youId }) } as never);
      expect(ok.status).toBe(200);
      expect(JSON.stringify(await ok.json())).toContain("ないしょ");
    });

    it("できること（capabilities）と、流れてくる知らせにも出ない", async () => {
      const { GET } = await import("@/app/api/agent/capabilities/route");
      const caps = async (t: string) => (await (await GET(req(t))).json()).features;
      const a = await caps(app), e = await caps(ext);
      expect([a.dm.enabled, a.gdm.enabled, a.stream.events.includes("dm")]).toEqual([true, true, true]);
      expect([e.dm.enabled, e.gdm.enabled, e.stream.events.includes("dm"), e.stream.events.includes("gdm")]).toEqual([false, false, false, false]);
      const { GET: stream } = await import("@/app/api/agent/stream/route");
      const listen = async (t: string) => {
        const ac = new AbortController();
        const res = await stream(new NextRequest("http://x/api/agent/stream", { headers: { Authorization: `Bearer ${t}` }, signal: ac.signal }));
        let text = "";
        const reader = res.body!.getReader();
        void (async () => { for (;;) { const x = await reader.read(); if (x.done) return; text += new TextDecoder().decode(x.value); } })().catch(() => {});
        return { text: () => text, stop: () => ac.abort() };
      };
      const [sa, se] = [await listen(app), await listen(ext)];
      await wait();
      await m.dm.sendDm({ email: YOU, userId: youId } as never, meId, "ながれるないしょ");
      await m.dm.markDmRead({ email: ME, userId: meId } as never, youId, 2_000_000_000);
      await wait();
      sa.stop(); se.stop();
      expect(sa.text()).toContain('"scope":"dm"');
      expect(sa.text()).toContain("ながれるないしょ");
      expect(se.text()).toContain("event: ready");
      expect(se.text()).not.toMatch(/ないしょ|event: g?dm/);
      expect(se.text()).not.toContain('"dm"');
    });

    it("通知の端末は、外部の鍵では登録できず、前に登録されていても送らない", async () => {
      const { POST } = await import("@/app/api/agent/devices/push/route");
      const dev = await import("../push-devices");
      const body = (c: string) => ({ token: c.repeat(64), environment: "production" });
      expect((await POST(req(ext, "POST", body("a")))).status).toBe(403);
      expect((await POST(req(app, "POST", body("b")))).status).toBe(200);
      await sql(`INSERT INTO push_devices (email, agent_token_id, apns_token) SELECT $1, id, $2 FROM agent_tokens WHERE email = $1 AND NOT app_issued`, [ME, "c".repeat(64)]);
      expect((await dev.activePushDevices([ME])).map((x) => x.apnsToken)).toEqual(["b".repeat(64)]);
      await sql(`DELETE FROM push_devices WHERE email = $1`, [ME]);
    });

    it("DM の写真: 外部の鍵には 404、アプリの鍵とブラウザは見られる。投稿の写真は外部の鍵でも見られる", async () => {
      const name = `dm-${stamp}-aaaaaaaaaaaa.gif`;
      const { dmMediaDir } = await import("../dm-media");
      await mkdir(dmMediaDir(), { recursive: true });
      await writeFile(path.join(dmMediaDir(), name), "GIF89a");
      await writeFile(path.join(uploads(), `${stamp}-aaaaaaaaaaaa.gif`), "GIF89a");
      await sql(`INSERT INTO dm_uploads (name, uploader_email) VALUES ($1, $2)`, [name, ME]);
      const { GET } = await import("@/app/api/media/[filename]/route");
      const get = async (t: string | null, filename: string) => (await GET(t ? req(t) : new NextRequest("http://x/"), { params: Promise.resolve({ filename }) })).status;
      web = null;
      expect(await get(ext, name)).toBe(404);
      expect(await get(app, name)).toBe(200);
      expect(await get(ext, `${stamp}-aaaaaaaaaaaa.gif`)).toBe(200);
      expect(await get(null, name)).toBe(401);
      web = ME;
      expect(await get(null, name)).toBe(200);
      web = null;
    });
  });

  describe("ブラウザの通知", () => {
    const EP = `https://fcm.googleapis.com/fcm/send/${stamp}`;
    const who = async (ep: string) => (await sql(`SELECT email FROM push_subscriptions WHERE endpoint = $1 ORDER BY email`, [ep])).rows.map((r) => r.email);
    const logout = async (body?: unknown) => {
      const { POST } = await import("@/app/api/auth/logout/route");
      return (await POST(new NextRequest("http://x/api/auth/logout", { method: "POST", ...(body ? { body: JSON.stringify(body) } : {}) }))).status;
    };

    it("ログアウトしたブラウザの分だけ消える。前の形（本文なし）のログアウトも通る", async () => {
      await m.push.savePushSubscription(ME, EP, "p", "a");
      await m.push.savePushSubscription(ME, `${EP}-other`, "p", "a");
      expect(await logout()).toBe(200);
      expect(await logout({ pushEndpoint: "https://evil.example/x" })).toBe(200);
      expect(await who(EP)).toEqual([ME]);
      expect(await logout({ pushEndpoint: EP })).toBe(200);
      expect(await who(EP)).toEqual([]);
      expect(await who(`${EP}-other`)).toEqual([ME]);
    });

    it("同じブラウザを別の人が使い始めたら、前の人の登録は消える", async () => {
      await m.push.savePushSubscription(ME, EP, "p", "a");
      await m.push.savePushSubscription(YOU, EP, "p", "a");
      expect(await who(EP)).toEqual([YOU]);
    });

    it("全端末ログアウトで、その人の通知は全部止まる", async () => {
      await m.login.destroyAllSessionsFor(ME);
      expect((await sql(`SELECT 1 FROM push_subscriptions WHERE email = $1`, [ME])).rows).toHaveLength(0);
      expect(await who(EP)).toEqual([YOU]);
    });
  });

  describe("投稿のファイル", () => {
    let seq = 0;
    const file = async (ext = "jpg") => {
      const n = `${stamp}-${String(++seq).padStart(12, "0")}.${ext}`;
      await writeFile(path.join(uploads(), n), "x");
      return { n, url: `/api/media/${n}`, at: path.join(uploads(), n) };
    };
    const post = async (extra: Record<string, unknown>, author = ME) => (await m.posts.createPost({ authorEmail: author, authorName: "a", text: "t", noPreview: true, ...extra })).id;

    it("投稿を消すと、返信の分も含めて写真・動画・音声・縮小版が消える", async () => {
      const [a, v, s, r] = [await file(), await file("mp4"), await file("mp3"), await file()];
      const cache = path.join(tmp, "data", "media-cache");
      await mkdir(cache, { recursive: true });
      await writeFile(path.join(cache, `${a.n}__640.jpg`), "x");
      const id = await post({ images: [a.url] });
      const vid = await post({ videoUrl: v.url });
      const snd = await post({ audioUrl: s.url });
      await post({ images: [r.url], parentId: id }, YOU);
      for (const x of [id, vid, snd]) expect((await m.posts.deletePost(x, ME)).ok).toBe(true);
      await wait();
      for (const x of [a, v, s, r]) expect(await has(x.at), x.n).toBe(false);
      expect(await readdir(cache)).toEqual([]);
    });

    it("消せない人が消そうとしても、ファイルは残る", async () => {
      const a = await file();
      const id = await post({ images: [a.url] });
      expect((await m.posts.deletePost(id, YOU)).ok).toBe(false);
      await wait();
      expect(await has(a.at)).toBe(true);
    });

    it("ほかで使っているファイルは残る（ほかの投稿・プロフィール・ドリ日記・本文の URL）", async () => {
      const [a, b, c, e] = [await file(), await file(), await file(), await file()];
      await post({ images: [a.url] }, YOU);
      await sql(`UPDATE user_profiles SET header_image = $1 WHERE email = $2`, [b.url, YOU]);
      await sql(`INSERT INTO drinews_articles (author_email, title, body_md, body_html, status) VALUES ($1, 't', $2, '', 'draft')`, [YOU, `![](https://bsm.backspace.fm${c.url})`]);
      await post({ text: `見て ${e.url}` }, YOU);
      // 人の写真の URL を自分の投稿に付けて消す
      const id = await post({ images: [a.url, b.url, c.url, e.url] });
      await m.posts.deletePost(id, ME);
      await wait();
      for (const x of [a, b, c, e]) expect(await has(x.at), x.n).toBe(true);
    });

    it("投稿用でない名前（アルバム・絵文字・DM・道をさかのぼる名前）には触らない", async () => {
      const names = ["offkai-1-aaaaaaaaaaaa.jpg", "emoji-aaaaaaaaaaaaaaaa.png", "chat-1-aaaaaaaaaaaa.jpg"];
      for (const n of names) await writeFile(path.join(uploads(), n), "x");
      const id = await post({ images: [...names.map((n) => `/api/media/${n}`), "/api/media/..%2f..%2fx", "https://a.example/1.jpg"] });
      await m.posts.deletePost(id, ME);
      await wait();
      for (const n of names) expect(await has(path.join(uploads(), n)), n).toBe(true);
    });

    it("編集で外した写真だけ消える。本文だけの編集では何も消えない", async () => {
      const [a, b] = [await file(), await file()];
      const id = await post({ images: [a.url, b.url] });
      await m.posts.updatePost(id, ME, { text: "x" });
      await wait();
      expect([await has(a.at), await has(b.at)]).toEqual([true, true]);
      await m.posts.updatePost(id, ME, { text: "x", images: [b.url] });
      await wait();
      expect([await has(a.at), await has(b.at)]).toEqual([false, true]);
    });

    it("古い編集画面から、消えた写真は戻らない。消した投稿の写真での投稿は断る", async () => {
      const { editOwnPost } = await import("../post-actions");
      const { publishPost } = await import("../publish");
      const [a, b] = [await file(), await file()];
      const id = await post({ images: [a.url, b.url] });
      await m.posts.updatePost(id, ME, { text: "x", images: [b.url] });
      await wait();
      expect((await editOwnPost(ME, id, { text: "本文だけ直した", images: [a.url, b.url] })).status).toBe(200);
      expect((await sql(`SELECT url FROM post_images WHERE post_id = $1`, [id])).rows.map((r) => r.url)).toEqual([b.url]);
      await m.posts.deletePost(id, ME);
      await wait();
      expect((await publishPost(ME, { text: "もう一度", images: [b.url] } as never)).status).toBe(400);
    });
  });
});
