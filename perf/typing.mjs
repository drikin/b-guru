/**
 * 続けて一気に打っても、画面が止まらないか（node perf/run.mjs --typing）。
 * React は「裏で予約した更新が残ったまま、入力の描画が 50 回続く」と #185 で止める（2026-12-30、投稿欄で実際に出た）。
 * 打つたびに走る effect で毎回 setState していると起きるので、間を空けずに 1 文字ずつ 120 回入れて、エラーが 0 件かを見る。
 */
const burst = (el, n) => {
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
  el.focus();
  for (let i = 1; i <= n; i++) {
    set.call(el, "あ".repeat(i));
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "あ" }));
  }
  // 消していく側（長押しの Backspace）。空と 4 字未満も通る
  for (let i = n - 1; i >= 0; i--) {
    set.call(el, "あ".repeat(i));
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
  }
  // 短いまま（1〜3 字）打ち直し続ける
  for (let i = 0; i < n; i++) {
    set.call(el, "あ".repeat((i % 3) + 1));
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "あ" }));
  }
};

export async function typing(open, app) {
  let bad = 0;
  const { ctx, page } = await open(app);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 160)));
  await page.goto(app.url, { waitUntil: "load" });
  await page.waitForSelector("[data-post-id]");
  let before = 0;
  const check = async (name, box) => {
    before = errors.length;
    await box.waitFor({ timeout: 15000 });
    await box.evaluate((el, src) => (0, eval)(`(${src})`)(el, 120), burst.toString());
    await page.waitForTimeout(1500);
    const v = await box.inputValue().catch(() => null);
    const ok = errors.length === before && v === "あ".repeat(3);
    if (!ok) bad++;
    console.log(`${ok ? "よし" : "だめ"}  ${name}${ok ? "" : `（残った文字 ${JSON.stringify(v)}・エラー ${errors.length - before} 件 ${errors[before] ?? ""}）`}`);
  };
  await check("チャットの欄", page.locator('textarea[placeholder*="メッセージ"]:visible, textarea[aria-label*="メッセージ"]:visible').first());
  await page.getByRole("button", { name: "吠える" }).first().click();
  const box = page.locator('textarea[aria-label*="今なにしてる"]:visible').first();
  await check("投稿の欄", box);

  // 打つたびに消していたもの（重複の警告・Markdown の見本）が、今までどおり出て、消えるか
  const say = (name, ok) => {
    if (!ok) bad++;
    console.log(`${ok ? "よし" : "だめ"}  ${name}`);
  };
  const seen = (l, state) => l.waitFor({ state, timeout: 5000 }).then(() => true, () => false);
  let delay = 0;
  await page.route("**/api/posts/duplicates", async (r) => {
    await new Promise((ok) => setTimeout(ok, delay));
    await r.fulfill({ json: { duplicates: [{ id: 1, authorName: "テスト", excerpt: "同じ話題", exact: true, reason: "text", createdAt: new Date().toISOString() }] } });
  });
  const warn = page.locator('[data-cx="duplicate-warning"]');
  await box.fill("同じ話題の投稿です");
  say("重複の警告が出る", await seen(warn, "visible"));
  await box.fill("同じ");
  say("短くすると警告が消える", await seen(warn, "hidden"));
  await box.fill("同じ話題の投稿です");
  say("同じ文を入れ直すと、警告がまた出る", await seen(warn, "visible"));
  await box.fill("");
  await seen(warn, "hidden");
  delay = 1000;
  const asked = page.waitForRequest("**/api/posts/duplicates");
  await box.fill("同じ話題の投稿です、遅れて届く");
  await asked;
  await box.fill("");
  await page.waitForTimeout(1800);
  say("消した後に届いた古い答えは出さない", (await warn.count()) === 0);
  delay = 0;
  await box.fill("同じ話題の投稿です、もう一度");
  await seen(warn, "visible");
  await page.locator('[data-cx="duplicate-dismiss"]').click();
  say("警告を閉じると消える", await seen(warn, "hidden"));
  await check("投稿の欄（警告を閉じた後）", box);
  const md = page.locator("form h2:visible", { hasText: "見出しの見本" });
  await box.fill("## 見出しの見本\n\n- ひとつ\n- ふたつ\n\n**太字**");
  say("Markdown の見本が出る", await seen(md, "visible"));
  await box.fill("ふつうの文");
  say("ふつうの文に戻すと見本が消える", await seen(md, "hidden"));

  const id = await page.evaluate(() => document.querySelector("[data-post-id]").dataset.postId);
  await page.goto(`${app.url}/#/post/${id}`);
  await page.reload({ waitUntil: "load" });
  await check("返信の欄", page.locator('textarea[aria-label*="返信"]:visible').first());
  say("検査の間、画面のエラーが 0 件", errors.length === 0);
  await ctx.close();
  return bad;
}
