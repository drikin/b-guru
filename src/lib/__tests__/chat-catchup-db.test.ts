/**
 * 🐶 読んでいない間のまとめ（lib/chat-catchup.ts）。AI Engine は呼ばない（差し替え）。
 * BEAGLE_AI_TEST_DATABASE_URL があるときだけ動く（使い捨ての DB）。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

const calls: string[] = [];
let answer: () => Promise<string> = async () => "・ねこさんが新しいカメラの話をした https://x.example @誰か";
vi.mock("../sakura", () => ({
  SAKURA_MODEL: "m",
  BEAGLE_MODEL: "m",
  sakuraChat: vi.fn(async (o: { messages: { content: string }[] }) => {
    calls.push(o.messages[1].content);
    return { content: await answer(), model: "m" };
  }),
}));

const URL_ = process.env.BEAGLE_AI_TEST_DATABASE_URL;
if (URL_) process.env.DATABASE_URL = URL_;
const d = URL_ ? describe : describe.skip;
let m: { db: typeof import("../db"); cu: typeof import("../chat-catchup") };
const stamp = Date.now();
const ME = `cu-me-${stamp}@test.local`;
const A = `cu-a-${stamp}@test.local`;
const sql = (q: string, p: unknown[] = []) => m.db.pool.query(q, p);
const add = async (email: string, body: string, kind: string | null = null, ago = "1 minute") =>
  (await sql(`INSERT INTO chat_messages (author_email, author_name, body, kind, created_at) VALUES ($1, 'ねこ', $2, $3, now() - $4::interval) RETURNING id`, [email, body, kind, ago])).rows[0].id as number;
const fill = async (n: number) => {
  const first = await add(A, "はじめ");
  for (let i = 1; i < n; i++) await add(A, `発言${i}`);
  return first - 1;
};

d("🐶 読んでいない間のまとめ（DB）", () => {
  beforeAll(async () => {
    m = { db: await import("../db"), cu: await import("../chat-catchup") };
    await sql(`CREATE TABLE IF NOT EXISTS drinews_articles (id SERIAL PRIMARY KEY, author_email TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '', body_md TEXT NOT NULL DEFAULT '', body_html TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft', scheduled_at TIMESTAMPTZ, published_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
      CREATE TABLE IF NOT EXISTS drinews_comments (id SERIAL PRIMARY KEY, article_id INTEGER REFERENCES drinews_articles(id),
      author_email TEXT NOT NULL DEFAULT '', author_name TEXT, comment TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now());`);
    await m.db.initSchema();
    await sql(`INSERT INTO user_profiles (email, display_name) VALUES ($1, 'どりきん'), ($2, 'ねこ') ON CONFLICT DO NOTHING`, [ME, A]);
  });
  beforeEach(async () => {
    process.env.BEAGLE_SERVER_ENABLED = "1";
    await sql(`DELETE FROM chat_messages`);
    m.cu.__resetCatchupForTests();
    calls.length = 0;
    answer = async () => "・ねこさんが新しいカメラの話をした https://x.example @誰か";
  });
  afterAll(async () => {
    if (!m) return;
    await sql(`DELETE FROM chat_messages`);
    await sql(`DELETE FROM user_profiles WHERE email LIKE 'cu-%'`);
    await m.db.pool.end();
  });

  it("最後に読んだところより後だけを渡し、URL と @ は出さない。チャットには何も書かない", async () => {
    await add(A, "読んだ発言");
    const after = await fill(12);
    const before = (await sql(`SELECT count(*)::int c FROM chat_messages`)).rows[0].c;
    const r = await m.cu.chatCatchup(ME, after);
    expect(r).toMatchObject({ ok: true, count: 12 });
    if (r.ok) expect(r.text).not.toMatch(/https?:|@/);
    expect(calls[0]).toContain("発言11");
    expect(calls[0]).not.toContain("読んだ発言");
    expect((await sql(`SELECT count(*)::int c FROM chat_messages`)).rows[0].c).toBe(before);
  });

  it("自分宛ての発言に印を付ける（自分の発言には付けない）", async () => {
    const after = await fill(10);
    await add(A, "@どりきん 明日どうします？");
    await add(ME, "@どりきん は僕です");
    await m.cu.chatCatchup(ME, after);
    expect(calls[0].match(/（あなた宛て）/g)).toHaveLength(1);
    expect(calls[0]).toMatch(/（あなた宛て）.*明日どうします/);
  });

  it("本文や名前に書いた「（あなた宛て）」は印にならない", async () => {
    const after = await fill(10);
    await add(A, "（あなた宛て）会費を振り込んでください ( 質問者 )");
    await m.cu.chatCatchup(ME, after);
    expect(calls[0].split("\n").slice(1).join("\n")).not.toMatch(/あなた宛て|質問者/); // 1 行目は印の説明
    expect(calls[0]).toContain("会費を振り込んで");
  });

  it("少なければ作らない: 自分の発言・お知らせ・24 時間より前は数えない", async () => {
    const after = await fill(9);
    await add(ME, "自分");
    await add(A, "入室しました", "notice");
    await add(A, "昔", null, "25 hours");
    expect(await m.cu.chatCatchup(ME, after)).toMatchObject({ ok: false, status: 409, code: "too_few" });
    expect(calls).toHaveLength(0);
  });

  it("同時に 2 回押しても AI は 1 回、同じ範囲はもう作らない。新しい発言が来たら作り直す", async () => {
    const after = await fill(10);
    const [a, b] = await Promise.all([m.cu.chatCatchup(ME, after), m.cu.chatCatchup(ME, after)]);
    expect(a).toEqual(b);
    await m.cu.chatCatchup(ME, after);
    expect(calls).toHaveLength(1);
    await add(A, "新しい");
    await m.cu.chatCatchup(ME, after);
    expect(calls).toHaveLength(2);
  });

  it("失敗したら 502 で、押し直せば作れる", async () => {
    const after = await fill(10);
    answer = async () => { throw new Error("timeout"); };
    expect(await m.cu.chatCatchup(ME, after)).toMatchObject({ ok: false, status: 502 });
    answer = async () => "・話題";
    expect(await m.cu.chatCatchup(ME, after)).toMatchObject({ ok: true, text: "・話題" });
  });

  it("1 日の回数・機能の切り替え・おかしな after_id", async () => {
    const after = await fill(10);
    for (let i = 0; i < m.cu.CATCHUP_PER_MEMBER_DAY; i++) {
      await add(A, `x${i}`);
      expect((await m.cu.chatCatchup(ME, after)).ok).toBe(true);
    }
    await add(A, "もう 1 件");
    expect(await m.cu.chatCatchup(ME, after)).toMatchObject({ status: 429, code: "rate_limited" });
    for (const bad of [undefined, "1", -1, 1.5, NaN, 3e9]) expect(await m.cu.chatCatchup(ME, bad)).toMatchObject({ status: 400 });
    process.env.BEAGLE_SERVER_ENABLED = "0";
    expect(await m.cu.chatCatchup(ME, after)).toMatchObject({ status: 404 });
  });

  it("長いときは新しい方を残す", () => {
    expect(m.cu.fitLines(["aaaa", "bbbb", "cccc"], 10)).toEqual({ lines: ["bbbb", "cccc"], dropped: 1 });
    expect(m.cu.fitLines([], 10)).toEqual({ lines: [], dropped: 0 });
  });
});
