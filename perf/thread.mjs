/**
 * 投稿・返信・プロフィールの行き来の動き（node perf/run.mjs --thread）。通信が遅いときに、離れた投稿の返事が後から画面を変えないか。
 * 数えるのは「起きてはいけないこと」の回数。時間ではないので、機械の混み具合に左右されない。
 */
const TRIES = 2;
const LATE = 1500; // 遅い通信のつもりの遅れ
const REPLY = 'textarea[placeholder*="に返信"]';
const FAIL = "計測用の失敗";

/** 開いている投稿の番号。開いていなければ null。 */
const shown = (page) =>
  page.evaluate((sel) => {
    const box = [...document.querySelectorAll(sel)].find((e) => e.offsetParent);
    if (!box) return null;
    // 返信欄と同じ枠にある、計測用データの本文「投稿 <番号>」を読む
    for (let e = box; e; e = e.parentElement) {
      const m = /投稿 (\d+)/.exec(e.textContent);
      if (m) return Number(m[1]);
    }
    return NaN;
  }, REPLY);
const go = (page, id) => page.evaluate((i) => void (location.hash = `#/post/${i}`), id);
const back = (page) => page.evaluate(() => history.back());

/** 返信を書いて送る → 書いた文 */
async function write(page, what) {
  const text = `${what} ${Date.now()}`;
  const box = page.locator(REPLY).first();
  await box.waitFor();
  await box.fill(text);
  await box.press("Meta+Enter");
  await page.waitForTimeout(300);
  return text;
}
const failReply = (page) =>
  page.route(
    (u) => u.pathname === "/api/publish",
    async (r) => {
      await new Promise((ok) => setTimeout(ok, LATE));
      await r.fulfill({ status: 500, json: { error: FAIL } }).catch(() => {});
    }
  );
const slowProfile = (page, id) =>
  page.route(
    (u) => u.pathname === `/api/user/${id}` || u.pathname === `/api/user/${id}/posts`,
    async (r) => {
      await new Promise((ok) => setTimeout(ok, LATE));
      await r.continue().catch(() => {});
    }
  );

/** 投稿 3 を開き、中身が届く前に leave で離れる場面。 */
const leaveBy = (leave) => async (page, slow) => {
  await slow(3);
  await go(page, 3);
  await page.locator(REPLY).first().waitFor();
  await leave(page);
  await page.waitForTimeout(300);
  if ((await shown(page)) !== null) throw new Error("離れても閉じない（場面を作れていない）");
  await page.waitForTimeout(LATE + 1500);
  return (await shown(page)) === null ? null : `投稿 ${await shown(page)} が開き直した`;
};

/** 名前 → 起きてはいけないことが起きたら、その説明を返す（よければ null）。slow(番号, 遅れ, 失敗させるか) */
const SCENES = {
  "開いてすぐ戻る → 開き直さない": async (page, slow) => {
    await slow(3);
    await go(page, 3);
    await page.waitForTimeout(400);
    await back(page);
    await page.waitForTimeout(300);
    if ((await shown(page)) !== null) throw new Error("戻っても閉じない（場面を作れていない）");
    await page.waitForTimeout(LATE + 1500);
    return (await shown(page)) === null ? null : `投稿 ${await shown(page)} が開き直した`;
  },
  "一覧に無い投稿を開いてすぐ戻る → 後から開かない": async (page, slow) => {
    await slow(5000);
    await go(page, 5000);
    await page.waitForTimeout(400);
    await back(page);
    await page.waitForTimeout(LATE + 1500);
    return (await shown(page)) === null ? null : `投稿 ${await shown(page)} が開いた`;
  },
  "A の後すぐ B を開く → A が B を上書きしない": async (page, slow) => {
    await slow(3);
    await go(page, 3);
    await page.waitForTimeout(200);
    await go(page, 4);
    await page.waitForTimeout(300);
    if ((await shown(page)) !== 4) throw new Error("B が開かない（場面を作れていない）");
    await page.waitForTimeout(LATE + 1500);
    return (await shown(page)) === 4 ? null : `投稿 4 のはずが ${await shown(page)}`;
  },
  "A の失敗が、後から開いた B に出ない": async (page, slow) => {
    await slow(3, true);
    await go(page, 3);
    await page.waitForTimeout(200);
    await go(page, 4);
    await page.waitForTimeout(LATE + 1500);
    if ((await shown(page)) !== 4) throw new Error("B が開いていない（場面を作れていない）");
    return (await page.getByText(FAIL).count()) ? "B の返信欄に A の失敗が出た" : null;
  },
  "「タイムラインに戻る」で閉じる → 開き直さない": leaveBy((page) => page.getByRole("button", { name: "タイムラインに戻る" }).click()),
  "左の「タイムライン」で離れる → 開き直さない": leaveBy((page) => page.locator('[data-cx="feedtab"][data-tab="timeline"]').first().click()),
  "プロフィールへ移る → 投稿に戻らない": leaveBy((page) => page.evaluate(() => void (location.hash = "#/user/u7"))),
  "A への返信が失敗 → 後から開いた B の返信欄に入らない": async (page) => {
    await failReply(page);
    await go(page, 3);
    await write(page, "A への返信");
    await go(page, 4);
    await page.waitForTimeout(300);
    await page.locator(REPLY).first().fill("B の書きかけ");
    await page.waitForTimeout(LATE + 1000);
    if ((await shown(page)) !== 4) throw new Error("B が開いていない（場面を作れていない）");
    const box = await page.locator(REPLY).first().inputValue();
    // 書いた文は黙って捨てず、どこかに見せる
    const told = await page.getByText("A への返信").count();
    return box === "B の書きかけ" && told ? null : `B の返信欄が「${box}」・A の文${told ? "は見える" : "が消えた"}`;
  },
  "中身が届く前に送った返信が、画面から消えない": async (page) => {
    // 返信する前の中身を、返信した後に届ける
    let n = 0;
    await page.route(
      (u) => u.pathname === "/api/posts/4",
      async (r) => {
        if (n++) return r.continue();
        const old = await r.fetch();
        await new Promise((ok) => setTimeout(ok, LATE + 1000));
        await r.fulfill({ response: old }).catch(() => {});
      }
    );
    await go(page, 4);
    const text = await write(page, "早い返信");
    const count = () => page.locator("[data-reply-id]").filter({ hasText: text }).count();
    if ((await count()) !== 1) throw new Error("返信が出ない（場面を作れていない）");
    await page.waitForTimeout(LATE + 1500);
    return (await count()) === 1 ? null : `返信の数が ${await count()}`;
  },
  "プロフィールを開いてすぐ戻る → URL が変わらない": async (page) => {
    await slowProfile(page, "u7");
    await page.evaluate(() => void (location.hash = "#/user/u7"));
    await page.waitForTimeout(300);
    await back(page);
    await page.waitForTimeout(LATE + 1000);
    const h = await page.evaluate(() => location.hash);
    return h === "" ? null : `URL が ${h}`;
  },
  "プロフィール A の後すぐ B を開く → B のまま": async (page) => {
    await slowProfile(page, "u7");
    await page.evaluate(() => void (location.hash = "#/user/u7"));
    await page.waitForTimeout(300);
    await page.evaluate(() => void (location.hash = "#/user/u8"));
    await page.waitForTimeout(LATE + 1000);
    const h = await page.evaluate(() => location.hash);
    const other = await page.getByText("会員 7", { exact: true }).count();
    return h === "#/user/u8" && !other ? null : `URL が ${h}・A の名前が ${other} か所`;
  },
};

/** 直しても変わってはいけない動き。だめなら Broken（計測の失敗と分け、悪化として数える）。 */
class Broken extends Error {}
const must = (ok, what) => {
  if (!ok) throw new Broken(what);
};
const KEEP = {
  "開くと中身が届き、戻ると閉じる": async (page) => {
    const got = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/posts/3");
    await go(page, 3);
    await (await got).finished();
    await page.waitForTimeout(300);
    must((await shown(page)) === 3, "開かない");
    await back(page);
    await page.waitForTimeout(500);
    must((await shown(page)) === null, "戻っても閉じない");
  },
  "「タイムラインに戻る」で閉じ、もう一度開ける": async (page) => {
    await go(page, 3);
    await page.locator(REPLY).first().waitFor();
    await page.getByRole("button", { name: "タイムラインに戻る" }).click();
    await page.waitForTimeout(500);
    must((await shown(page)) === null, "閉じない");
    must((await page.evaluate(() => location.hash)) === "", "URL に投稿が残る");
    await go(page, 3);
    await page.waitForTimeout(800);
    must((await shown(page)) === 3, "開き直せない");
  },
  "一覧に無い投稿も、遅れて届けば開く": async (page, slow) => {
    await slow(5000);
    await go(page, 5000);
    await page.waitForTimeout(LATE + 1500);
    must((await shown(page)) === 5000, "開かない");
  },
  "戻ってすぐ同じ投稿を開くと、開いたまま": async (page, slow) => {
    await slow(3);
    await go(page, 3);
    await page.waitForTimeout(300);
    await back(page);
    await page.waitForTimeout(200);
    await go(page, 3);
    await page.waitForTimeout(LATE + 1500);
    must((await shown(page)) === 3, "開いていない");
  },
  "開いている投稿の失敗は出る": async (page, slow) => {
    await slow(3, true);
    await go(page, 3);
    await page.waitForTimeout(LATE + 1000);
    must((await page.getByText(FAIL).count()) > 0, "失敗が出ない");
  },
  "開いたままの返信の失敗は、返信欄に文と一緒に戻る": async (page) => {
    await failReply(page);
    await go(page, 3);
    const text = await write(page, "失敗する返信");
    await page.waitForTimeout(LATE + 700);
    must((await page.locator(REPLY).first().inputValue()) === text, "書いた文が戻らない");
    must((await page.getByText(FAIL).count()) > 0, "失敗が出ない");
    must((await page.locator("[data-reply-id]").filter({ hasText: text }).count()) === 0, "送れていない返信が残る");
  },
  "プロフィールは、遅れて届いても開く": async (page) => {
    await slowProfile(page, "u7");
    await page.evaluate(() => void (location.hash = "#/user/u7"));
    await page.waitForTimeout(LATE + 1500);
    must((await page.getByText("会員 7", { exact: true }).count()) > 0, "名前が出ない");
    must((await page.evaluate(() => location.hash)) === "#/user/u7", "URL が違う");
  },
  "返信が送れて、その場に出る": async (page) => {
    await go(page, 4);
    const box = page.locator(REPLY).first();
    await box.waitFor();
    await page.waitForTimeout(500);
    const text = `計測の返信 ${Date.now()}`;
    await box.fill(text);
    const sent = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/publish");
    await box.press("Meta+Enter");
    must((await sent).ok(), "送れない");
    await page.waitForTimeout(500);
    must((await page.locator("[data-reply-id]").filter({ hasText: text }).count()) === 1, "返信が出ない");
  },
};

/** 起きてはいけないことの回数と、変わってしまった動きの数の合計を返す。 */
export async function thread(newPage, app) {
  let bad = 0;
  const run = async (name, fn) => {
    const { ctx, page } = await newPage(app);
    const slow = (id, fail = false) =>
      page.route(
        (u) => u.pathname === `/api/posts/${id}`,
        async (r) => {
          await new Promise((ok) => setTimeout(ok, LATE));
          await (fail ? r.fulfill({ status: 500, json: { error: FAIL } }) : r.continue()).catch(() => {});
        }
      );
    try {
      await page.goto(app.url, { waitUntil: "load" });
      await page.locator("[data-post-id]").first().waitFor({ timeout: 30000 });
      await page.waitForTimeout(1500);
      return await fn(page, slow);
    } catch (e) {
      if (e instanceof Broken) throw e;
      throw new Error(`${name}: ${e.message}`);
    } finally {
      await ctx.close();
    }
  };
  for (const [name, fn] of Object.entries(SCENES)) {
    const hits = [];
    for (let i = 0; i < TRIES; i++) hits.push(await run(name, fn));
    const n = hits.filter(Boolean).length;
    bad += n;
    console.log(`${n}/${TRIES}  ${name}${n ? `（${hits.find(Boolean)}）` : ""}`);
  }
  console.log(`合計 ${bad}/${Object.keys(SCENES).length * TRIES}（目標 0）\n今までの動き:`);
  for (const [name, fn] of Object.entries(KEEP)) {
    try {
      await run(name, fn);
      console.log(`  ok  ${name}`);
    } catch (e) {
      if (!(e instanceof Broken)) throw e;
      bad++;
      console.log(`  変わった  ${name}（${e.message}）`);
    }
  }
  return bad;
}
