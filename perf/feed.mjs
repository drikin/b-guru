/**
 * 一覧の動き（node perf/run.mjs --feed）。過去の投稿の続き読みと、リアクションの表示が今までどおりか。
 * 数えるのは「合わない所」の数。時間ではないので、機械の混み具合に左右されない。
 */
const isPage = (u) => u.pathname === "/api/posts" && u.searchParams.has("before");
const ids = (page) => page.evaluate(() => [...document.querySelectorAll("[data-post-id]")].map((e) => Number(e.dataset.postId)));
/** 画面にある各まとまりの、最初の投稿のリアクション { id: "👍1" } */
const bars = (page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll("[data-post-id]")].map((e) => [
        e.dataset.postId,
        [...(e.querySelector('[data-cx="reaction-bar"]')?.querySelectorAll("[data-reaction]") ?? [])].map((b) => b.dataset.reaction + b.textContent.replace(/\D/g, "") + (b.dataset.mine === "1" ? "*" : "")).join(","),
      ])
    )
  );
async function more(page, n) {
  await page.evaluate(async (want) => {
    const t0 = performance.now();
    while (document.querySelectorAll("[data-post-id]").length < want && performance.now() - t0 < 30000) {
      window.scrollBy(0, 1500);
      await new Promise((ok) => setTimeout(ok, 60));
    }
  }, n);
  await page.waitForTimeout(2500); // リアクションが届くまで
}

export async function feed(open, app) {
  let bad = 0;
  const say = (name, ok, detail = "") => {
    if (!ok) bad++;
    console.log(`${ok ? "よし" : "だめ"}  ${name}${detail ? `（${detail}）` : ""}`);
  };
  const start = async (before) => {
    const o = await open(app);
    const seen = [];
    const want = []; // サーバが返した順の投稿
    const found = new Set(); // そのうち、検索の返事に入っていた投稿
    o.page.on("request", (r) => isPage(new URL(r.url())) && seen.push(new URL(r.url()).searchParams.get("before")));
    o.page.on("response", async (r) => {
      const u = new URL(r.url());
      if (u.pathname !== "/api/posts" || r.request().method() !== "GET") return;
      const d = await r.json().catch(() => null);
      if (d?.posts) want.push(d.posts.map((p) => p.id));
      if (d?.posts && u.searchParams.has("search")) d.posts.forEach((p) => found.add(p.id));
    });
    await before?.(o.page);
    await o.page.goto(app.url, { waitUntil: "load" });
    await o.page.waitForSelector("[data-post-id]");
    await o.page.waitForTimeout(1500);
    return { ...o, seen, want, found };
  };

  {
    const { ctx, page, seen, want } = await start();
    await more(page, 130);
    const got = await ids(page);
    say("過去の投稿が続けて出る", got.length >= 130, `${got.length} 件`);
    say("同じ投稿が 2 回出ない", new Set(got).size === got.length);
    const flat = want.flat();
    const at = got.map((i) => flat.indexOf(i));
    say("サーバの順番のまま並ぶ", at.every((x, i) => x >= 0 && (i === 0 || x > at[i - 1])));
    say("同じページを 2 回読みに行かない", new Set(seen).size === seen.length, `${seen.length} 回`);
    say("画面に出した分より先のページを余分に読まない", want.length <= Math.ceil(got.length / 50) + 1, `${want.length} ページ・${got.length} 件`);

    const server = await page.evaluate(async (list) => (await (await fetch(`/api/reactions?targetType=post&ids=${list.join(",")}`)).json()).reactions, got);
    const dom = await bars(page);
    const expect = (id) => (server[id] ?? []).map((r) => r.emoji + r.count + (r.mine ? "*" : "")).join(",");
    const off = got.filter((id) => dom[id] !== expect(id));
    say("リアクションが全部の投稿で合っている", off.length === 0 && Object.keys(server).length > 50, `ちがい ${off.length} / ${got.length}`);

    for (const [name, id] of [["最初からある投稿", got[2]], ["後から届いた投稿", got[got.length - 3]]]) {
      const chip = page.locator(`[data-post-id="${id}"] [data-cx="reaction-bar"]`).first();
      const was = (await bars(page))[id];
      const press = async (emoji) => {
        const b = chip.locator(`[data-reaction="${emoji}"]`);
        if (await b.count()) return b.click();
        await chip.locator('[data-cx="reaction-add"]').click();
        await page.locator(`[aria-label="${emoji} でリアクション"]`).first().click();
      };
      await page.locator(`[data-post-id="${id}"]`).scrollIntoViewIfNeeded();
      await press("🎉");
      await page.waitForTimeout(800);
      const now = await bars(page);
      say(`${name}に 🎉 を付けると、その投稿だけに出る`, now[id].includes("🎉1*") && got.every((x) => x === id || now[x] === dom[x] || x === got[2]), now[id]);
      await press("🎉");
      await page.waitForTimeout(800);
      say(`${name}の 🎉 をもう一度押すと消える`, (await bars(page))[id] === was);
      await page.route((u) => u.pathname === "/api/reactions", (r) => (r.request().method() === "POST" ? r.fulfill({ status: 500, json: { error: "計測用の失敗" } }) : r.continue()));
      await press("🎉");
      await page.waitForTimeout(800);
      say(`${name}の 🎉 が失敗したら元に戻る`, (await bars(page))[id] === was);
      await page.unroute((u) => u.pathname === "/api/reactions").catch(() => {});
      await page.unrouteAll();
    }
    await ctx.close();
  }
  {
    // 続きが届く前に検索した → 後から届いた続きを、検索の結果に混ぜない
    const { ctx, page, found } = await start((p) =>
      p.route(isPage, async (r) => {
        const late = !new URL(r.request().url()).searchParams.has("search");
        if (late) await new Promise((ok) => setTimeout(ok, 3500));
        await r.continue().catch(() => {});
      })
    );
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(300);
    await page.evaluate(() => window.scrollTo(0, 0)); // 下へ動かすと上の帯が隠れるので戻る
    await page.waitForTimeout(500);
    const box = page.locator('input[placeholder="タイムラインを検索"]').first();
    if (await box.count()) {
      const side = page.locator('[aria-label^="右の列を開く"]'); // 検索欄は右の列の中（閉じている間は打てない）
      if (await side.count()) await side.first().click();
      await box.fill("カメラ");
      await page.waitForTimeout(5000);
      const got = await ids(page);
      const wrong = got.filter((i) => !found.has(i)).length;
      say("続きを待つ間に検索しても、結果に混ざらない", wrong === 0 && got.length > 0 && found.size > 0, `混ざった ${wrong} / ${got.length}`);
    } else say("検索の欄がある", false);
    await ctx.close();
  }
  {
    // 続きの読み込みに失敗した → 「これより古い投稿はない」にせず、もう一度読む
    let fail = 1;
    const { ctx, page, seen } = await start((p) => p.route(isPage, (r) => (fail-- > 0 ? r.fulfill({ status: 502, body: "" }) : r.continue())));
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(8500);
    say("続きに失敗しても、少し待って読み直す", (await ids(page)).length > 50 && seen.length === 2, `${(await ids(page)).length} 件・${seen.length} 回`);
    await ctx.close();
  }
  console.log(`合わない所 ${bad}`);
  return bad;
}
