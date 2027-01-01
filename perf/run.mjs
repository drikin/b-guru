#!/usr/bin/env node
/**
 * Web とサーバの速さとメモリを、いつも同じ手順で測る（手元だけ。本番には触らない）。
 *
 *   node perf/run.mjs                      今のコミットを測り、前の記録と並べて出す
 *   node perf/run.mjs --save "ひとこと"    上に加えて perf/history.jsonl に 1 行残す
 *   node perf/run.mjs --against <commit>   2 つの版を交互に測って比べる。良し悪しを決めるのはこれだけ
 *                                          （悪化があれば終了コード 1。ときどき古い版とも比べて、少しずつの悪化を見る）
 *   … --ref $(git stash create)            まだコミットしていない変更を測る（作業中のファイルは動かさない）
 *   node perf/run.mjs --quick              回数を減らす（スクリプトの動きを確かめるとき。数字は使わない）
 *   node perf/run.mjs --thread             投稿を開く・戻るの動きだけを確かめる（thread.mjs。--ref と使える。混んでいてもよい）
 *   node perf/run.mjs --scroll [--device pc]   スクロールだけを 1 版 9 回ずつ測る（端末を省くとスマホ相当）。--against と使うと新旧を交互に測る
 *   node perf/run.mjs --feed               過去の投稿の続き読みとリアクションの動きだけを確かめる（feed.mjs。混んでいてもよい）
 *   node perf/run.mjs --typing             続けて一気に打っても止まらないかだけを確かめる（typing.mjs。混んでいてもよい）
 *   node perf/run.mjs --chatvideo          チャットに動画を付ける・送る・見る動きだけを確かめる（chatvideo.mjs。ffmpeg が要る）
 *   node perf/run.mjs --clean              一時フォルダに残してあるビルドを消す
 *
 * 要るもの: Docker（使い捨ての Postgres）と playwright の chromium。初回はビルドを含めて 1 版 5 分ほど。
 * コミットごとに別の場所へ取り出してビルドするので、作業中の変更や .env は入らない。サーバから外への通信は止める。
 *
 * 測るもの（小さいほどよい）:
 *   1 主な API の応答     2 最初の表示（PC・スマホ相当）   3 スクロールのコマ落ち
 *   4 チャットを長く開いた後（文字の入力の遅れ・メモリ・行き来した後に残る量）
 *   5 サーバのメモリ（使った後に残る量・途中で切れた接続の残り）
 * 項目と良し悪しの決め方は judge.mjs。終了コード: 0 よし / 1 悪化 / 2 計測の失敗。
 * 読み方: 「画面のメモリ」は JS の分だけ（画像と要素の分は入らない）。スマホ相当は計算だけ 4 倍遅くしたもので、回線は速いまま。
 */
import { chromium } from "playwright";
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { feed } from "./feed.mjs";
import { thread } from "./thread.mjs";
import { typing } from "./typing.mjs";
import { chatvideo } from "./chatvideo.mjs";
import { META, isWorse, median, summarize } from "./judge.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const HISTORY = path.join(HERE, "history.jsonl");
const arg = (n) => {
  if (!process.argv.includes(n)) return undefined;
  const v = process.argv[process.argv.indexOf(n) + 1];
  if (v && !v.startsWith("--")) return v;
  console.error(`${n} の値がありません（--ref $(git stash create) なら、まだ何も変えていないか、新しいファイルだけです）`);
  process.exit(2);
};
const QUICK = process.argv.includes("--quick");
const ROUNDS = QUICK ? 1 : 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1e9, ...opts }).trim();
const git = (...a) => sh("git", ["-C", ROOT, ...a]);
const log = (...a) => console.error(...a);

const BUILDS = path.join(os.tmpdir(), "bguru-perf");
if (process.argv.includes("--clean")) {
  rmSync(BUILDS, { recursive: true, force: true });
  console.log("消しました:", BUILDS);
  process.exit(0);
}
/** 計測の手順とデータの版。変わったら、前の記録とは比べない。 */
const METHOD = createHash("sha256").update(["run.mjs", "judge.mjs", "preload.cjs", "seed.sql"].map((f) => readFileSync(path.join(HERE, f))).join("\n")).digest("hex").slice(0, 8);

const cleanup = [];
const finish = () => {
  while (cleanup.length) {
    try {
      cleanup.pop()();
    } catch {
      /* 片付けは続ける */
    }
  }
};
process.on("exit", finish);
// 計測の失敗は 2（悪化は 1）
process.on("uncaughtException", (e) => {
  console.error(e);
  process.exit(2);
});
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => process.exit(130));

/* ---------- 版を用意する ---------- */

function build(ref) {
  const sha = git("rev-parse", "--short=9", `${ref}^{commit}`);
  const dir = path.join(BUILDS, sha);
  if (!existsSync(path.join(dir, ".next", "BUILD_ID"))) {
    log(`${sha}: 取り出してビルド中…`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const tar = path.join(os.tmpdir(), `bguru-perf-${sha}.tar`);
    git("archive", "-o", tar, sha);
    sh("tar", ["-xf", tar, "-C", dir]);
    rmSync(tar);
    sh("npm", ["ci", "--no-audit", "--no-fund"], { cwd: dir });
    sh("npm", ["run", "build"], { cwd: dir, env: cleanEnv({ DATABASE_URL: "postgres://x:x@127.0.0.1:1/x" }) });
  }
  mkdirSync(path.join(dir, "public", "uploads"), { recursive: true });
  writeFileSync(path.join(dir, "public", "uploads", "1-perf.mp4"), Buffer.alloc(3_000_000, 7));
  return { sha, dir };
}

/** 鍵や本番の設定を子に渡さない。 */
function cleanEnv(extra) {
  const keep = ["PATH", "HOME", "TMPDIR", "LANG", "USER", "SHELL"];
  return { ...Object.fromEntries(keep.filter((k) => process.env[k]).map((k) => [k, process.env[k]])), NEXT_TELEMETRY_DISABLED: "1", ...extra };
}

const freePort = () =>
  new Promise((res) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });

async function startDb() {
  const port = await freePort();
  const name = `bguru-perf-pg-${process.pid}`;
  sh("docker", ["run", "-d", "--rm", "--name", name, "-e", "POSTGRES_PASSWORD=x", "-p", `127.0.0.1:${port}:5432`, "postgres:16-alpine"]);
  cleanup.push(() => sh("docker", ["stop", "-t", "1", name]));
  for (let i = 0; ; i++) {
    try {
      sh("docker", ["exec", name, "psql", "-h", "127.0.0.1", "-U", "postgres", "-c", "select 1"], { env: { ...process.env } });
      break;
    } catch (e) {
      if (i > 60) throw e;
      await sleep(500);
    }
  }
  return { port, name };
}

async function startApp(v, db, label) {
  const dbName = `perf_${label}`;
  sh("docker", ["exec", db.name, "psql", "-U", "postgres", "-qc", `CREATE DATABASE ${dbName}`]);
  const port = await freePort();
  const stat = await freePort();
  const logFile = path.join(v.dir, "perf-server.log");
  const out = openSync(logFile, "w");
  const child = spawn(process.execPath, ["--expose-gc", "--require", path.join(HERE, "preload.cjs"), "node_modules/next/dist/bin/next", "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: v.dir,
    stdio: ["ignore", out, out],
    env: cleanEnv({
      NODE_ENV: "production",
      DATABASE_URL: `postgres://postgres:x@127.0.0.1:${db.port}/${dbName}`,
      PERF_STAT_PORT: String(stat),
      DM_ENABLED: "1",
      GROUP_DM_ENABLED: "1",
      SHOGI_ENABLED: "1",
      MINIGAME_ENABLED: "1",
      WATCH_ENABLED: "1",
      ROOM_ALLOW_EMAILS: "*",
    }),
  });
  cleanup.push(() => child.kill("SIGKILL"));
  for (let i = 0; !readFileSync(logFile, "utf8").includes("DB schema initialized"); i++) {
    if (i > 120 || child.exitCode !== null) throw new Error(`起動しない: ${logFile}`);
    await sleep(250);
  }
  sh("docker", ["exec", "-i", db.name, "psql", "-U", "postgres", "-d", dbName, "-qv", "ON_ERROR_STOP=1"], { input: readFileSync(path.join(HERE, "seed.sql")), stdio: ["pipe", "pipe", "pipe"] });
  return { ...v, port, url: `http://127.0.0.1:${port}`, stat: async () => (await fetch(`http://127.0.0.1:${stat}/`)).json() };
}

/* ---------- 1 API ---------- */

const APIS = {
  feed: "/api/posts?limit=50",
  search: "/api/posts?limit=50&search=" + encodeURIComponent("ガジェット"),
  chat: "/api/chat",
  notifications: "/api/notifications",
  me: "/api/auth/me",
};
async function api(app, n) {
  const out = {};
  for (const [name, p] of Object.entries(APIS)) {
    const ms = [];
    for (let i = 0; i < n + 2; i++) {
      const t = performance.now();
      const r = await fetch(app.url + p, { headers: { cookie: "bsm_session=tok1" } });
      const body = await r.arrayBuffer();
      if (r.status !== 200 || body.byteLength < 20) throw new Error(`${p}: ${r.status} ${body.byteLength}`);
      if (i >= 2) ms.push(performance.now() - t); // 最初の 2 回は温め
    }
    out[`api_${name}_ms`] = median(ms);
  }
  return out;
}

/* ---------- 2〜4 画面 ---------- */

const DEVICES = {
  pc: { ctx: { viewport: { width: 1440, height: 900 } }, cpu: 1 },
  phone: { ctx: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, cpu: 4 },
};
const WATCH = () => {
  window.__perf = { first: 0, long: [], frames: [] };
  new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__perf.long.push(e.duration))).observe({ type: "longtask", buffered: true });
  const look = () => {
    if (document.querySelector("[data-post-id]")) window.__perf.first = performance.now();
    else requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
};
async function open(browser, app, device) {
  const d = DEVICES[device];
  const ctx = await browser.newContext(d.ctx);
  await ctx.addCookies([{ name: "bsm_session", value: "tok1", url: app.url }]);
  await ctx.addInitScript(WATCH);
  if (device === "pc") await ctx.addInitScript(() => localStorage.setItem("bguru-chat-side", "1"));
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Performance.enable");
  if (d.cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: d.cpu });
  return { ctx, page, cdp };
}
/** 片付けられるものを片付けた後の、画面のメモリ・要素・聞き手。 */
async function pageMemory(cdp) {
  for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
  const m = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
  return { heap: m.JSHeapUsedSize, nodes: m.Nodes, listeners: m.JSEventListeners };
}

async function firstView(browser, app, device) {
  const { ctx, page, cdp } = await open(browser, app, device);
  const js = {};
  let bytes = 0;
  cdp.on("Network.responseReceived", (e) => e.type === "Script" && (js[e.requestId] = 1));
  cdp.on("Network.loadingFinished", (e) => js[e.requestId] && (bytes += e.encodedDataLength));
  await page.goto(app.url, { waitUntil: "load" });
  await page.waitForFunction(() => window.__perf.first > 0, null, { timeout: 60000 });
  await page.waitForTimeout(2500);
  const r = await page.evaluate(() => ({ first: window.__perf.first, blocked: window.__perf.long.reduce((n, d) => n + Math.max(0, d - 50), 0) }));
  await ctx.close();
  return { [`${device}_first_post_ms`]: r.first, [`${device}_blocked_ms`]: r.blocked, ...(device === "pc" ? { js_kb: bytes / 1024 } : {}) };
}

async function scroll(browser, app, device = "phone") {
  const { ctx, page } = await open(browser, app, device);
  await page.goto(app.url, { waitUntil: "load" });
  await page.waitForSelector("[data-post-id]");
  await page.waitForTimeout(1500);
  const r = await page.evaluate(async (ms) => {
    const w = window.__perf;
    w.long.length = 0;
    const gaps = [];
    const t0 = performance.now();
    let last = t0;
    await new Promise((done) => {
      const step = (t) => {
        gaps.push(t - last);
        last = t;
        window.scrollBy(0, 150);
        if (t - t0 < ms) requestAnimationFrame(step);
        else done();
      };
      requestAnimationFrame(step);
    });
    return { gaps: gaps.slice(2), posts: document.querySelectorAll("[data-post-id]").length, long: Math.max(0, ...w.long) };
  }, QUICK ? 4000 : 12000);
  await ctx.close();
  if (r.posts <= 50 && !QUICK) throw new Error(`スクロールが続きの読み込みまで届いていない（${r.posts} 件）`);
  const total = r.gaps.reduce((a, b) => a + b, 0);
  // 30 コマ/秒を下回っていた時間の割合と、いちばん長く止まった時間
  return { scroll_slow_pct: (100 * r.gaps.filter((g) => g > 34).reduce((a, b) => a + b, 0)) / total, scroll_longest_ms: r.long };
}

const CHAT_BOX = 'textarea[aria-label="チャットメッセージ"]:visible';
async function longChat(browser, app) {
  const { ctx, page, cdp } = await open(browser, app, "pc");
  await page.goto(app.url, { waitUntil: "load" });
  const box = page.locator(CHAT_BOX).first();
  await box.waitFor({ timeout: 30000 });
  await page.waitForTimeout(2000);
  const before = await pageMemory(cdp);
  // ほかの会員が書き続ける
  const n = QUICK ? 100 : 600;
  const send = async (i) => {
    const r = await fetch(app.url + "/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: `bsm_session=tok${100 + (i % 50)}` },
      body: JSON.stringify({ body: `計測 ${i} ${"長く開いたチャット".repeat(1 + (i % 5))}` }),
    });
    if (r.status !== 200) throw new Error(`chat: ${r.status}`);
  };
  for (let i = 0; i < n; i += 5) {
    await Promise.all([0, 1, 2, 3, 4].map((k) => send(i + k)));
    await sleep(40);
  }
  await page.getByText(`計測 ${n - 1} `).first().waitFor({ state: "attached", timeout: 20000 });
  await page.waitForTimeout(1000);
  const after = await pageMemory(cdp);
  // 1 文字打つたびの処理の時間
  await box.click();
  const typed = [];
  for (const ch of QUICK ? "あいう" : "あいうえおかきくけこさしすせそたちつてと") {
    typed.push(
      await page.evaluate(async (c) => {
        const t = performance.now();
        document.execCommand("insertText", false, c);
        await Promise.resolve(); // React はここまでに描き直している
        void document.body.offsetHeight; // 並べ直しも含める（描画の間隔 16.7ms は含めない）
        return performance.now() - t;
      }, ch)
    );
  }
  await box.fill("");
  // 投稿を開いて戻る、を繰り返した後に残る量（温めの後を起点に）
  const reply = page.locator('textarea[placeholder*="に返信"]').first();
  const trips = async (k) => {
    for (let i = 0; i < k; i++) {
      const id = 1 + (i % 5);
      const loaded = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/posts/${id}`, { timeout: 10000 });
      await page.evaluate((id) => (location.hash = `#/post/${id}`), id);
      await reply.waitFor({ timeout: 10000 }); // 開いた（返信の欄が出る）
      await (await loaded).finished(); // 中身が届いてから戻る（ここで測るのは残るメモリ）
      await page.waitForTimeout(150);
      for (let b = 0; b < 3 && (await page.evaluate(() => location.hash.length > 1)); b++) {
        await page.evaluate(() => history.back());
        await page.waitForTimeout(100);
      }
      await reply.waitFor({ state: "detached", timeout: 10000 }); // 閉じた
    }
    await page.waitForTimeout(1500);
    return pageMemory(cdp);
  };
  const warm = await trips(QUICK ? 3 : 10);
  const k = QUICK ? 5 : 30;
  const worn = await trips(k);
  await ctx.close();
  return {
    chat_typing_ms: median(typed),
    chat_kb_per_message: (after.heap - before.heap) / 1024 / n,
    page_heap_mb: after.heap / 1048576,
    trip_kb_left: (worn.heap - warm.heap) / 1024 / k,
    trip_nodes_left: (worn.nodes - warm.nodes) / k,
    trip_listeners_left: (worn.listeners - warm.listeners) / k,
  };
}

/* ---------- 5 サーバ ---------- */

/** つないで waitMs 後に黙って切る。 */
const hangUp = (app, p, waitMs, i) =>
  new Promise((done) => {
    const s = net.connect(app.port, "127.0.0.1", () => {
      s.write(`GET ${p} HTTP/1.1\r\nHost: x\r\nCookie: bsm_session=tok${1 + (i % 400)}\r\n\r\n`);
      setTimeout(() => (s.destroy(), done()), waitMs);
    });
    s.on("error", done);
    s.on("data", () => {});
  });
async function server(app) {
  const use = async (n) => {
    const paths = Object.values(APIS);
    for (let i = 0; i < n; i += 4)
      await Promise.all([0, 1, 2, 3].map((k) => fetch(app.url + paths[(i + k) % paths.length], { headers: { cookie: `bsm_session=tok${1 + ((i + k) % 60)}` } }).then((r) => r.arrayBuffer())));
    await sleep(1500);
    return app.stat();
  };
  const n = QUICK ? 100 : 800;
  const warm = await use(n);
  const worn = await use(n * 2);
  const hang = QUICK ? 40 : 200;
  await hangUp(app, "/api/posts/stream", 300, 1);
  await sleep(1500);
  const b = await app.stat();
  for (let i = 0; i < hang; i++) await hangUp(app, "/api/posts/stream", i % 10, i);
  for (let i = 0; i < hang; i++) await hangUp(app, "/api/media/1-perf.mp4", i % 10, i);
  await sleep(3000);
  const a = await app.stat();
  return {
    server_heap_mb: worn.heap / 1048576,
    server_rss_mb: worn.rss / 1048576,
    server_kb_left_per_1000: ((worn.heap - warm.heap) / 1024 / (n * 2)) * 1000,
    stream_left: a.live === null ? NaN : a.live - b.live,
    files_left: a.files - b.files,
  };
}

/* ---------- まとめ ---------- */

const fmt = (n) => (Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 10) / 10);
const cut = (s, w) => s + " ".repeat(Math.max(1, w - [...s].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 2 : 1), 0)));

/** then があれば並べる。judge のときだけ良し悪しを付け、悪化の数を返す。 */
function report(now, then, thenLabel, judge) {
  let bad = 0;
  const cell = (v, unit) => cut(`${fmt(v.mid)} ${unit}${v.min !== v.max ? ` (${fmt(v.min)}–${fmt(v.max)})` : ""}`, 28);
  console.log(cut("真ん中の値（いちばん小さい–大きい）", 42) + cut("今回", 28) + (then ? cut(thenLabel, 28) : ""));
  for (const [k, [name, unit]] of Object.entries(META)) {
    const has = then && k in then;
    const flag = !judge || !has ? "" : isWorse(k, now, then) ? "← 悪化" : isWorse(k, then, now) ? "改善" : "";
    if (flag === "← 悪化") bad++;
    console.log(cut(name, 42) + cell(now[k], unit) + (has ? cell(then[k], unit) : "") + flag);
  }
  return bad;
}

const REF = arg("--ref") ?? "HEAD";
const shas = [arg("--against"), REF].filter(Boolean).map(build);
// ビルドは 1 版 800MB ほど。今回の分と、新しいものを合わせて 3 版まで残す
readdirSync(BUILDS)
  .filter((d) => !shas.some((v) => v.sha === d))
  .sort((x, y) => statSync(path.join(BUILDS, y)).mtimeMs - statSync(path.join(BUILDS, x)).mtimeMs)
  .slice(3 - shas.length)
  .forEach((d) => rmSync(path.join(BUILDS, d), { recursive: true, force: true }));
const cores = os.cpus().length;
let peak = 0; // 測り始めたときに、ほかの処理が使っていたコア数のいちばん高かった値
const db = await startDb();
const apps = [];
for (const [i, v] of shas.entries()) apps.push(await startApp(v, db, `v${i}`));
const browser = await chromium.launch();
cleanup.push(() => browser.close());
if (process.argv.includes("--thread")) {
  let n = 0;
  for (const app of apps) {
    console.log(`\n${app.sha}`);
    n = await thread((a) => open(browser, a, "pc"), app); // 合否は最後の版（--ref）で決める
  }
  process.exit(n ? 1 : 0);
}
const rows = apps.map(() => []);
/** いま使われているコア数（30 秒の平均）。uptime の負荷は、待っているだけの処理も数えて実際よりずっと大きく出るので使わない。 */
async function usedCores() {
  const sum = () => os.cpus().reduce(([b, t], { times: c }) => [b + c.user + c.nice + c.sys + c.irq, t + c.user + c.nice + c.sys + c.irq + c.idle], [0, 0]);
  const [b0, t0] = sum();
  await sleep(30_000);
  const [b1, t1] = sum();
  return ((b1 - b0) / (t1 - t0)) * cores;
}
/** ほかの重い処理が終わるのを待つ（最長 60 分）。使っているコアが半分を超えたままなら、その記録は残さない。 */
let busy = false;
async function quiet() {
  for (let i = 0; !busy; i++) {
    const used = await usedCores();
    if (used <= cores / 2) return void (peak = Math.max(peak, used));
    if (i === 0) log(`  マシンが混んでいるので待ちます（${cores} コアのうち ${used.toFixed(1)} を使用中）`);
    if (i >= 120) return void (busy = true);
  }
}
if (process.argv.includes("--feed")) {
  let n = 0;
  for (const app of apps) {
    console.log(`\n${app.sha}`);
    n = await feed((a) => open(browser, a, "pc"), app); // 合否は最後の版（--ref）で決める
  }
  process.exit(n ? 1 : 0);
}
if (process.argv.includes("--chatvideo")) {
  let n = 0;
  for (const app of apps) {
    console.log(`\n${app.sha}`);
    n = await chatvideo((a, d) => open(browser, a, d), app);
  }
  process.exit(n ? 1 : 0);
}
if (process.argv.includes("--typing")) {
  let n = 0;
  for (const app of apps) {
    console.log(`\n${app.sha}`);
    n = await typing((a) => open(browser, a, "pc"), app); // 合否は最後の版（--ref）で決める
  }
  process.exit(n ? 1 : 0);
}
if (process.argv.includes("--scroll")) {
  const device = arg("--device") ?? "phone";
  if (!DEVICES[device]) throw new Error(`--device は ${Object.keys(DEVICES).join(" か ")}`);
  const all = apps.map(() => []);
  const TIMES = QUICK ? 1 : 9;
  for (let r = 0; r < TIMES; r++) {
    if (!QUICK) await quiet();
    // 後に測るほうが得をしないよう、毎回順番を入れ替える
    for (const i of r % 2 ? [...apps.keys()].reverse() : apps.keys()) all[i].push(await scroll(browser, apps[i], device));
    log(`${r + 1}/${TIMES}: ${apps.map((a, i) => `${a.sha} ${fmt(all[i].at(-1).scroll_longest_ms)} ms`).join(" / ")}`);
  }
  await browser.close();
  console.log(`スクロール（${device === "pc" ? "PC" : "スマホ相当"}・${TIMES} 回・使用中 最大 ${peak.toFixed(1)} コア）`);
  for (const [i, app] of apps.entries())
    for (const k of ["scroll_longest_ms", "scroll_slow_pct"]) {
      const v = all[i].map((x) => x[k]);
      console.log(`${app.sha} ${META[k][0]}: 真ん中 ${fmt(median(v))} ${META[k][1]}（${fmt(Math.min(...v))}–${fmt(Math.max(...v))}） ${v.map(fmt).join(" ")}`);
    }
  if (busy) log("注意: 混んだまま測りました。数字は使えません");
  process.exit(busy ? 2 : 0);
}
for (let r = 0; r < ROUNDS; r++) {
  for (const i of r % 2 ? [...apps.keys()].reverse() : apps.keys()) {
    const app = apps[i];
    if (!QUICK) await quiet();
    log(`${r + 1}/${ROUNDS} 周目: ${app.sha}`);
    const t0 = performance.now();
    const a = await api(app, QUICK ? 5 : 20);
    const pc = await firstView(browser, app, "pc");
    const phone = await firstView(browser, app, "phone");
    const s = await scroll(browser, app);
    const c = await longChat(browser, app);
    const sv = await server(app);
    log(`  ${Math.round((performance.now() - t0) / 1000)} 秒`);
    rows[i].push({ ...a, ...pc, ...phone, ...s, ...c, ...sv });
  }
}
await browser.close();
const result = rows.map(summarize);
const now = result.at(-1);
const env = { mac: os.cpus()[0].model, cores, os: `${os.platform()} ${os.release()}`, node: process.version, chromium: browser.version(), used: Math.round(peak * 10) / 10 };
const sameEnv = (e) => ["mac", "os", "node", "chromium"].every((k) => e[k] === env[k]);

let bad = 0;
if (apps.length === 2) bad = report(now, result[0], apps[0].sha, true);
else {
  // 日を分けた記録は、混み具合が違うので並べて見るだけ（決めるのは --against）
  const past = existsSync(HISTORY) ? readFileSync(HISTORY, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const prev = past.filter((p) => p.method === METHOD && sameEnv(p.env)).at(-1);
  report(now, prev?.result, prev ? `${prev.date} ${prev.commit.slice(0, 7)}` : "", false);
  if (past.length && !prev) log("同じ手順・同じ環境の記録がないので、前の数字は出していません");
}
if (busy) log("注意: 混んだまま測りました。時間の数字は使えません（記録も残しません）");
if (arg("--save") !== undefined && !QUICK && !busy) {
  const measured = new Date().toLocaleString("sv-SE").slice(0, 16);
  const short = Object.fromEntries(Object.entries(now).map(([k, v]) => [k, { mid: fmt(v.mid), min: fmt(v.min), max: fmt(v.max) }]));
  appendFileSync(HISTORY, JSON.stringify({ date: measured.slice(0, 10), measured, commit: git("rev-parse", REF), note: arg("--save"), method: METHOD, env, result: short }) + "\n");
  log(`記録しました: ${path.relative(ROOT, HISTORY)}`);
}
if (apps.length === 2 && !busy) console.log(bad ? `\n${bad} 件が前より悪くなっています` : "\n悪くなったものはありません");
process.exit(busy ? 2 : bad ? 1 : 0); // 混んだままなら合否を出さない
