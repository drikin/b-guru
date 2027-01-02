/**
 * 🎬 チャットの動画（node perf/run.mjs --chatvideo）: 付ける → 送る → 出る → 再生、外す、断る、返信の引用、位置情報が残らない、
 * 通報すると写しが残り、発言を消しても管理者が再生できる。
 * 動画はその場で ffmpeg で作る（検査用の chromium は H.264 を再生できないので、再生は WebM で見る）。
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export async function chatvideo(open, app) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "chatvideo-"));
  const make = (name, ...args) => {
    const f = path.join(dir, name);
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=360x640:rate=15:duration=2", ...args, f]);
    return f;
  };
  const webm = make("a.webm", "-c:v", "libvpx", "-b:v", "300k");
  const mp4 = make("b.mp4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-metadata", "title=SECRETPLACE");
  const avi = path.join(dir, "c.avi");
  writeFileSync(avi, "x");
  const jpg = make("d.jpg", "-frames:v", "1");

  let bad = 0;
  const say = (name, ok, more = "") => {
    if (!ok) bad++;
    console.log(`${ok ? "よし" : "だめ"}  ${name}${ok ? "" : `（${more}）`}`);
  };
  for (const device of ["pc", "phone"]) {
    console.log(`- ${device}`);
    const { ctx, page } = await open(app, device);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message.slice(0, 160)));
    await page.goto(app.url, { waitUntil: "load" });
    await page.waitForSelector("[data-post-id]");
    const input = page.locator('textarea[aria-label="チャットメッセージ"]:visible').first();
    if (!(await input.isVisible().catch(() => false))) {
      await page.getByRole("button", { name: /チャット/ }).filter({ visible: true }).first().click();
    }
    await input.waitFor({ timeout: 15000 });
    const file = page.locator('input[type="file"][accept*="video/mp4"][accept*="image/*"]').first();
    const send = page.getByRole("button", { name: "送信" }).filter({ visible: true }).first();
    const draft = page.locator('[data-cx="chat-video-draft"]');
    const videos = page.locator('[data-cx="chat-video"]');

    await file.setInputFiles(avi);
    say("違う形式は理由を出して付けない", await page.getByText(/対応形式: MP4/).first().isVisible().catch(() => false) && (await draft.count()) === 0);

    await file.setInputFiles(webm);
    await page.getByRole("button", { name: "動画を外す" }).waitFor();
    await draft.locator("video").waitFor({ timeout: 15000 });
    await page.getByRole("button", { name: "動画を外す" }).click();
    say("外せる（空なら送れない）", (await draft.count()) === 0 && (await send.isDisabled()));

    // 動画だけ
    let n = await videos.count();
    await file.setInputFiles(webm);
    await draft.locator("video").waitFor({ timeout: 15000 });
    const posted = page.waitForResponse((r) => r.url().endsWith("/api/chat") && r.request().method() === "POST");
    await send.click();
    const d = await (await posted).json();
    say("動画だけで送れる", /^\/api\/media\/chat-.+\.webm$/.test(d?.message?.video ?? "") && d.message.body === "", JSON.stringify(d).slice(0, 200));
    await page.waitForTimeout(800);
    say("1 つだけ出る・欄は空に戻る", (await videos.count()) === n + 1 && (await draft.count()) === 0, `${n} → ${await videos.count()}`);
    const last = videos.last();
    await last.scrollIntoViewIfNeeded();
    await last.getByRole("button", { name: "動画を再生" }).click();
    await page.waitForTimeout(1200);
    const t = await last.locator("video").evaluate((v) => ({ t: v.currentTime, c: v.controls, w: v.getBoundingClientRect().width, h: v.getBoundingClientRect().height }));
    say("押すと再生され、操作が出る", t.t > 0 && t.c, JSON.stringify(t));
    const box = await last.evaluate((el) => ({ over: document.documentElement.scrollWidth - innerWidth, w: el.getBoundingClientRect().width }));
    say("横にはみ出さない", box.over <= 0 && box.w <= 281, JSON.stringify(box));
    await page.screenshot({ path: path.join(dir, `${device}.png`) });

    // 写真と動画を一度に・本文つき・位置情報
    n = await videos.count();
    await file.setInputFiles([jpg, mp4]);
    await draft.locator("video").waitFor({ timeout: 15000 });
    await page.screenshot({ path: path.join(dir, `${device}-draft.png`) });
    await input.fill("写真と動画");
    const posted2 = page.waitForResponse((r) => r.url().endsWith("/api/chat") && r.request().method() === "POST");
    await send.click();
    const d2 = await (await posted2).json();
    say("写真と動画を一度に送れる", d2?.message?.images?.length === 1 && /\.mp4$/.test(d2.message.video ?? ""), JSON.stringify(d2).slice(0, 300));
    const body = await page.evaluate(async (u) => {
      const r = await fetch(u);
      return { s: r.status, type: r.headers.get("content-type"), txt: new TextDecoder("latin1").decode(await r.arrayBuffer()) };
    }, d2.message.video);
    say("動画の付帯情報（題名・位置など）は残らない", readFileSync(mp4, "latin1").includes("SECRETPLACE") && body.s === 200 && body.type === "video/mp4" && !body.txt.includes("SECRETPLACE"), `${body.s} ${body.type}`);

    await page.reload({ waitUntil: "load" });
    await page.waitForSelector("[data-post-id]");
    if (!(await input.isVisible().catch(() => false))) await page.getByRole("button", { name: /チャット/ }).filter({ visible: true }).first().click();
    await input.waitFor({ timeout: 15000 });
    await videos.first().waitFor({ timeout: 15000 }).catch(() => {});
    say("読み直しても出る", (await videos.count()) >= n + 1 - 0, `${await videos.count()}`);
    say("JS のエラーなし", errors.length === 0, errors[0]);
    await ctx.close();
  }
  // ⚑ 通報の写し: 別の会員が通報 → 管理者が一覧で再生 → 発言を消しても写しは残る
  console.log("- 通報");
  const pg = (db, q) => execFileSync("docker", ["exec", `bguru-perf-pg-${process.pid}`, "psql", "-U", "postgres", "-d", db, "-Atqc", q], { encoding: "utf8" }).trim();
  const admin = /"([^"\s]+@[^"\s]+)"/.exec(readFileSync(path.join(app.dir, "src/lib/admin.ts"), "utf8"))[1];
  for (const db of pg("postgres", "SELECT datname FROM pg_database WHERE datname LIKE 'perf_%'").split("\n")) {
    pg(db, `INSERT INTO sessions(token,email,expires_at) VALUES ('tokadmin','${admin}',now()+interval '1 day') ON CONFLICT DO NOTHING`);
  }
  const as = (tok, p, init = {}) => fetch(app.url + p, { ...init, headers: { cookie: `bsm_session=${tok}`, "Content-Type": "application/json", origin: app.url, ...init.headers } });
  const msg = (await (await as("tok2", "/api/chat")).json()).messages.filter((m) => /\.webm$/.test(m.video ?? "")).at(-1);
  const rep = await as("tok2", "/api/reports", { method: "POST", body: JSON.stringify({ kind: "chat", id: msg.id, reason: "spam" }) });
  say("会員が通報できる", rep.ok, `${rep.status} ${await rep.text()}`);
  const { ctx, page } = await open(app, "phone");
  await ctx.addCookies([{ name: "bsm_session", value: "tokadmin", url: app.url }]);
  await page.goto(`${app.url}/settings/reports`, { waitUntil: "load" });
  const copy = page.locator('[data-cx="report-card"] [data-cx="chat-video"]').first();
  await copy.waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: "発言を消す" }).first().click();
  await page.getByRole("button", { name: "消す", exact: true }).click();
  await page.getByText("消しました").first().waitFor({ timeout: 15000 });
  say("元の動画は消える", (await as("tok2", msg.video)).status === 404);
  await page.reload({ waitUntil: "load" });
  await copy.getByRole("button", { name: "動画を再生" }).click();
  await page.waitForTimeout(1200);
  const src = await copy.locator("video").getAttribute("src");
  say("管理者は写しを再生できる", (await copy.locator("video").evaluate((v) => v.currentTime)) > 0);
  say("ほかの会員は写しを開けない", (await as("tok2", src)).status === 404);
  await page.screenshot({ path: path.join(dir, "report.png") });
  await ctx.close();
  console.log(`画面: ${dir}`);
  return bad;
}
