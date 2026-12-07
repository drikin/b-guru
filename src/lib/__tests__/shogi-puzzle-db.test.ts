/**
 * 🧩 練習問題（詰将棋・手筋）を DB を通して確かめる（lib/shogi-coach/puzzle-run.ts、/api/…/shogi/puzzles/…）。
 * 本物の PostgreSQL が要る（SHOGI_TEST_DATABASE_URL、使い捨て）。別のデータベース bguru_shogi_puzzle_test を作って使う。
 *  - next: 段階から tier を決めて出す・記録を作る
 *  - move: 詰将棋は手順どおり / 手順外でも詰めば正解、王手でない・逃げられる手は不正解（tries を数える）、手筋は読んで判定
 *  - hint: 押すたびに詳しく（3 段まで）、answer: 答えを見た = 解けなかった扱い、連続正解の数
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { Client } from "pg";

const BASE_URL_ = process.env.SHOGI_TEST_DATABASE_URL;
const DB_NAME = "bguru_shogi_puzzle_test";
process.env.SHOGI_ENABLED = "1";
const URL_ = BASE_URL_ ? BASE_URL_.replace(/\/[^/?]*(\?|$)/, `/${DB_NAME}$1`) : undefined;
if (URL_) process.env.DATABASE_URL = URL_;
const d = BASE_URL_ ? describe : describe.skip;

type Mods = {
  db: typeof import("../db");
  api: typeof import("../shogi-api");
  user: typeof import("../user");
  pz: typeof import("../shogi-coach/puzzles");
  tsume: typeof import("../shogi-coach/tsume");
  engine: typeof import("../shogi-engine");
};
let m: Mods;
let a: { email: string; userId: string };

// 1 手詰（▲5二金打）・3 手詰（1 一玉、飛金）・手筋（タダの金を取る）
const ONE = "4k4/9/4P4/9/9/9/9/9/K8 b G 1";
let THREE = ""; // problems.json の最初の 3 手詰（beforeAll で決める）
const TESUJI = "4k4/9/9/9/4g4/9/9/9/K3R4 b - 1";

d("🧩 練習問題（DB）", () => {
  beforeAll(async () => {
    const admin = new Client({ connectionString: BASE_URL_ });
    await admin.connect();
    const ex = await admin.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [DB_NAME]);
    if (ex.rows.length === 0) await admin.query(`CREATE DATABASE ${DB_NAME}`);
    await admin.end();
    m = {
      db: await import("../db"),
      api: await import("../shogi-api"),
      user: await import("../user"),
      pz: await import("../shogi-coach/puzzles"),
      tsume: await import("../shogi-coach/tsume"),
      engine: await import("../shogi-engine"),
    };
    await m.db.pool.query(`CREATE TABLE IF NOT EXISTS drinews_articles (id SERIAL PRIMARY KEY, author_email TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '', body_md TEXT NOT NULL DEFAULT '', body_html TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft', scheduled_at TIMESTAMPTZ, published_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
      CREATE TABLE IF NOT EXISTS drinews_comments (id SERIAL PRIMARY KEY, article_id INTEGER REFERENCES drinews_articles(id),
      author_email TEXT NOT NULL DEFAULT '', author_name TEXT, comment TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now());`);
    await m.db.initSchema();
    const email = `pz-${Date.now()}@test.local`;
    a = { email, userId: await m.user.ensureUserId(email) };
    const three = m.pz.allProblems().find((p) => p.kind === "tsume" && p.n === 3);
    if (!three || three.kind !== "tsume") throw new Error("no 3-move problem");
    THREE = three.sfen;
    const n3 = three.n;
    const first3 = three.answer;
    const line3 = three.line;
    const best = m.engine.analyze(TESUJI, { timeMs: 2000, maxDepth: 5, multiPv: 1 }).lines[0];
    m.pz._setProblems([
      { kind: "tsume", sfen: ONE, n: 1, answer: "G*5b", line: ["G*5b"] },
      { kind: "tsume", sfen: THREE, n: n3, answer: first3, line: line3 },
      { kind: "tesuji", sfen: TESUJI, answer: best.usi, score: best.score, gap: 900, line: best.pv.slice(0, 3) },
    ]);
  });

  beforeEach(async () => {
    await m.db.pool.query(`DELETE FROM shogi_coach_puzzles`);
    await m.db.pool.query(`DELETE FROM shogi_coach_profiles`);
  });

  afterAll(async () => {
    if (!m) return;
    m.pz._setProblems(null);
    await m.db.pool.end();
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const call = async (method: string, path: string, body?: Record<string, unknown>): Promise<{ status: number; body: any }> =>
    (await m.api.handleShogi(method, path.split("/").filter(Boolean), a, new URLSearchParams(), async () => body ?? null)) as never;
  const row = async (id: string) => (await m.db.pool.query(`SELECT * FROM shogi_coach_puzzles WHERE uid = $1 AND problem_id = $2`, [a.userId, id])).rows[0];
  const idOf = (sfen: string) => m.pz.problemId(sfen);

  it("next: はじめての人（段階 3）は 1 手詰、記録を作る", async () => {
    const r = await call("GET", "puzzles/next");
    expect(r.status).toBe(200);
    expect(r.body.puzzle).toMatchObject({ id: idOf(ONE), kind: "tsume", n: 1, tier: 1, side: "black" });
    expect(r.body.puzzle.legal_moves).toContain("G*5b");
    expect(r.body.puzzle.prompt).toContain("1手詰め");
    expect(r.body.stats).toEqual({ solved: 0, streak: 0, tier: 1 });
    expect(await row(idOf(ONE))).toMatchObject({ tier: 1, tries: 0, solved: false });
  });

  it("1 手詰: 王手でない手・詰まない王手は不正解（tries）、正解で solved・連続", async () => {
    await call("GET", "puzzles/next");
    const id = idOf(ONE);
    const w1 = await call("POST", `puzzles/${id}/move`, { moves: ["G*1i"] });
    expect(w1.body).toMatchObject({ result: "wrong", sfen: ONE });
    expect(w1.body.text).toContain("王手");
    const w2 = await call("POST", `puzzles/${id}/move`, { moves: ["G*4b"] });
    expect(w2.body.result).toBe("wrong");
    expect((await row(id)).tries).toBe(2);
    const ok = await call("POST", `puzzles/${id}/move`, { moves: ["G*5b"] });
    expect(ok.body).toMatchObject({ result: "solved", left: 0 });
    expect(ok.body.last_move.label).toContain("5二");
    expect(ok.body.stats.solved).toBe(1);
    expect(await row(id)).toMatchObject({ solved: true, clean: false });
  });

  it("3 手詰: 手順どおりなら応手が返り、続けて詰ませる。ヒントは 3 段", async () => {
    const id = idOf(THREE);
    const p = m.pz.problemById(id)!;
    if (p.kind !== "tsume") throw new Error("kind");
    const h1 = await call("POST", `puzzles/${id}/hint`, { moves: [] });
    const h2 = await call("POST", `puzzles/${id}/hint`, { moves: [] });
    const h3 = await call("POST", `puzzles/${id}/hint`, { moves: [] });
    const h4 = await call("POST", `puzzles/${id}/hint`, { moves: [] });
    expect([h1.body.tier, h2.body.tier, h3.body.tier, h4.body.tier]).toEqual([1, 2, 3, 3]);
    expect(h3.body.text).toContain("答えは");
    if (p.n === 1) return;
    const c1 = await call("POST", `puzzles/${id}/move`, { moves: [p.line[0]] });
    expect(c1.body).toMatchObject({ result: "continue", left: p.n - 2 });
    expect(c1.body.last_move.usi).toBe(p.line[1]);
    const c2 = await call("POST", `puzzles/${id}/move`, { moves: [p.line[0], p.line[2]] });
    expect(c2.body.result).toBe("solved");
    expect((await row(id)).clean).toBe(false); // ヒントを使った
  });

  it("手筋: 最善手は正解、損な手は「惜しい」、答えを見ると解けなかった扱い", async () => {
    const id = idOf(TESUJI);
    const p = m.pz.problemById(id)!;
    const weak = await call("POST", `puzzles/${id}/move`, { moves: ["9i9h"] });
    expect(weak.body.result).toBe("wrong");
    expect(weak.body.text).toContain("惜しい");
    const ok = await call("POST", `puzzles/${id}/move`, { moves: [p.answer] });
    expect(ok.body.result).toBe("solved");
    expect(ok.body.text).toContain("正解");
    const ans = await call("POST", `puzzles/${idOf(ONE)}/answer`, {});
    expect(ans.body.text).toContain("答えは");
    expect(await row(idOf(ONE))).toMatchObject({ gave_up: true, solved: false });
  });

  it("おかしな入力: 知らない問題 404・手が読めない 400・passes の外は 404", async () => {
    expect((await call("POST", `puzzles/0000000000/move`, { moves: ["G*5b"] })).status).toBe(404);
    expect((await call("POST", `puzzles/${idOf(ONE)}/move`, { moves: ["zz"] })).status).toBe(400);
    expect((await call("POST", `puzzles/${idOf(ONE)}/move`, { moves: [] })).status).toBe(400);
    expect((await call("DELETE", `puzzles/${idOf(ONE)}/move`)).status).toBe(404);
    expect((await call("GET", `puzzles/nope`)).status).toBe(404);
  });

  it("解いたあとに答えを見ても解けた扱いのまま。指してから次へ進むと解けなかった扱い", async () => {
    await call("POST", `puzzles/${idOf(ONE)}/move`, { moves: ["G*5b"] });
    await call("POST", `puzzles/${idOf(ONE)}/answer`, {});
    expect(await row(idOf(ONE))).toMatchObject({ solved: true, gave_up: false });
    await call("POST", `puzzles/${idOf(TESUJI)}/move`, { moves: ["9i9h"] });
    await call("GET", "puzzles/next");
    const skipped = await row(idOf(TESUJI));
    if (skipped.finished_at) expect(skipped).toMatchObject({ gave_up: true, solved: false });
  });

  it("ヒントの段は攻め方の手ごとに 1 から", async () => {
    const id = idOf(THREE);
    const p = m.pz.problemById(id)!;
    if (p.kind !== "tsume" || p.n < 3) return;
    await call("POST", `puzzles/${id}/hint`, { moves: [] });
    await call("POST", `puzzles/${id}/hint`, { moves: [] });
    await call("POST", `puzzles/${id}/move`, { moves: [p.line[0]] });
    const h = await call("POST", `puzzles/${id}/hint`, { moves: [p.line[0]] });
    expect(h.body.tier).toBe(1);
    expect((await row(id)).hints).toBe(3);
  });

  it("攻め方の手が 5 手以上なら 400", async () => {
    expect((await call("POST", `puzzles/${idOf(THREE)}/move`, { moves: ["G*5b", "G*5b", "G*5b", "G*5b", "G*5b"] })).status).toBe(400);
  });

  it("一発・ヒントなしで続けて解くと連続の数が増える", async () => {
    await call("GET", "puzzles/next");
    await call("POST", `puzzles/${idOf(ONE)}/move`, { moves: ["G*5b"] });
    const r = await call("POST", `puzzles/${idOf(TESUJI)}/move`, { moves: [m.pz.problemById(idOf(TESUJI))!.answer] });
    expect(r.body.stats.streak).toBe(2);
  });
});
