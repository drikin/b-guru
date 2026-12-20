#!/usr/bin/env node
/**
 * 通知を押したら、その投稿がタイムラインに見えるかを本物のブラウザで確かめる（手元専用）。
 *
 * 隠した部活・削除済みの部活・未設定・古い投稿 × PC 幅/スマホ幅 × 絞り込み中/チャット表示中/検索中。
 * 下の SQL はテーブルを空にするので、使い捨ての DB だけに使うこと。本番には向けない（localhost 以外は断る）。
 *
 *   docker run -d --rm --name bguru-notif-pg -e POSTGRES_PASSWORD=x -p 127.0.0.1:55450:5432 postgres:16-alpine
 *   DATABASE_URL=postgres://postgres:x@127.0.0.1:55450/postgres npx next dev -p 3127   # 1 回開いて表を作る
 *   node scripts/e2e-notif-jump.mjs --seed | docker exec -i bguru-notif-pg psql -U postgres -v ON_ERROR_STOP=1
 *   node scripts/e2e-notif-jump.mjs [名前の一部（例 sp/all）]
 */
import { chromium } from "playwright";

const SEED = `
TRUNCATE posts, notifications, sessions, club_visibility RESTART IDENTITY CASCADE;
INSERT INTO sessions(token,email,expires_at) VALUES('testtoken','me@example.test',now()+interval '1 day');
-- 140 root posts, one per hour back; every 10th is in hidden club car; others chat/photo/null
INSERT INTO posts(author_email,author_name,text,club,created_at)
 SELECT 'other@example.test','テスト会員','投稿 '||g||E'\\n'||repeat('本文の行です。',(g%7)*12),
 CASE WHEN g%10=0 THEN 'car' WHEN g%10=5 THEN 'retiredclub' WHEN g%3=0 THEN 'chat' WHEN g%3=1 THEN 'photo' ELSE NULL END,
 now()-((141-g)||' hours')::interval FROM generate_series(1,140) g;
INSERT INTO posts(author_email,author_name,text,parent_id,created_at) SELECT 'other@example.test','テスト会員','返信 to '||p,p,now()-((141-p)||' hours')::interval+interval '1 minute' FROM unnest(array[130,20,139,15]) p;
INSERT INTO club_visibility(email,club_key,hidden) VALUES('me@example.test','car',true),('me@example.test','__unset__',true);
INSERT INTO notifications(user_email,type,actor_email,actor_name,post_id,reply_id,text) SELECT 'me@example.test','reply','other@example.test','テスト会員',x.p,x.r,'N'||x.n FROM (VALUES
 (1,130,141),(2,20,142),(3,139,143),(4,15,144),(5,4,NULL),(6,110,NULL)) x(n,p,r);
-- deleted clubs, as the admin screen leaves them (active=false)
INSERT INTO clubs(key,name,category,definition,active) VALUES('retiredclub','なくした部','その他','',false),('retired2','なくした部2','その他','',false) ON CONFLICT (key) DO UPDATE SET active=false;
UPDATE posts SET club='retired2' WHERE id IN (25,125);
INSERT INTO club_visibility(email,club_key,hidden) VALUES('me@example.test','retired2',true);
INSERT INTO notifications(user_email,type,actor_email,actor_name,post_id,text) VALUES('me@example.test','reply','other@example.test','テスト会員',25,'N7'),('me@example.test','reply','other@example.test','テスト会員',125,'N8');
`;
if (process.argv[2] === "--seed") {
  process.stdout.write(SEED);
  process.exit(0);
}
const BASE = process.env.BASE_URL || "http://localhost:3127";
if (!["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) {
  console.error("localhost だけ");
  process.exit(2);
}
const only = process.argv[2];
const SIZES = {
  pc: { viewport: { width: 1280, height: 900 } },
  sp: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
};
// 通知の番号 → 飛び先の投稿（1,2,6=隠した車部 3=見える部活 4=削除済み 5=古い投稿 7,8=削除済みで隠した部活）
const TARGETS = { 1: 130, 2: 20, 3: 139, 4: 15, 5: 4, 6: 110, 7: 25, 8: 125 };
const STARTS = { all: "/", car: "/?club=car", chat: "/?club=chat" };
const MODES = ["tl", "chatview", "search", "search0", "searchslow"];

const browser = await chromium.launch();
let failed = 0;
for (const [size, opts] of Object.entries(SIZES))
  for (const [start, path] of Object.entries(STARTS))
    for (const mode of MODES)
      for (const [n, postId] of Object.entries(TARGETS)) {
        const name = `${size}/${start}/${mode}/N${n}`;
        if ((only && !name.includes(only)) || (mode.startsWith("search") && start !== "all")) continue;
        const ctx = await browser.newContext(opts);
        await ctx.addCookies([{ name: "bsm_session", value: "testtoken", url: BASE }]);
        const page = await ctx.newPage();
        let ok = false;
        let note = "";
        try {
          await page.goto(BASE + path);
          await page.waitForSelector("[data-post-id]", { timeout: 30000 });
          await page.waitForTimeout(900);
          if (mode === "chatview") {
            await page.evaluate(() => {
              const bar = document.querySelector('[data-cx="navtabs"]');
              const side = [...document.querySelectorAll('[data-cx="feedtab"]')];
              const useSide = !(bar && bar.offsetParent !== null) && side.length > 0;
              const tabs = useSide ? side : [...document.querySelectorAll('[data-cx="navtabs"] label')];
              tabs.find((t) => t.textContent.includes("チャット"))?.click();
            });
            await page.waitForTimeout(700);
          }
          if (mode.startsWith("search")) {
            const box = page.locator('input[placeholder*="検索"]:visible').first();
            // searchslow: 検索の応答が返る前に通知を押す
            if (mode === "searchslow")
              await page.route(/\/api\/posts\?.*search=/, async (r) => {
                await new Promise((f) => setTimeout(f, 3000));
                await r.continue().catch(() => {});
              });
            await box.fill(mode === "search" ? "投稿 13" : "該当なし");
            await box.press("Enter");
            await page.waitForTimeout(mode === "searchslow" ? 600 : 1200);
          }
          if (size === "sp") {
            await page.locator('[data-cx="header"] button:visible').last().click();
            await page.waitForTimeout(400);
          }
          await page.getByText(`「N${n}」`).first().click({ timeout: 5000 });
          await page.waitForFunction(
            (id) => location.hash || document.querySelector(`[data-post-id="${id}"]`)?.classList.contains("pin-target-flash"),
            postId,
            { timeout: 12000 },
          );
          await page.waitForTimeout(mode === "searchslow" ? 4000 : 700);
          const r = await page.evaluate((id) => {
            const el = document.querySelector(`[data-post-id="${id}"]`);
            const q = el?.getBoundingClientRect();
            const top = q && document.elementFromPoint(q.left + q.width / 2, Math.max(5, Math.min(innerHeight - 5, q.top + q.height / 2)));
            return { seen: !!(top && el.contains(top)), hash: location.hash, search: location.search };
          }, postId);
          ok = r.seen && !r.hash; // hash が付くのは、見つからずスレッド表示に逃げたとき
          note = JSON.stringify(r);
        } catch (e) {
          note = e.message.split("\n")[0];
        }
        if (!ok) failed++;
        console.log(`[${ok ? "PASS" : "FAIL"}] ${name} ${ok ? "" : note}`);
        await ctx.close();
      }
await browser.close();
console.log(failed ? `${failed} 件失敗` : "全部通った");
process.exit(failed ? 1 : 0);
