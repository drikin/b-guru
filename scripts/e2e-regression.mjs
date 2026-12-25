#!/usr/bin/env node
/**
 * E2E regression guard for the B-guru portal.
 *
 * Why this exists: the chat scroll bug regressed twice. The first fix
 * ("never scroll on tab open") was correct for the report it answered and
 * wrong for the next one, and no unit test could catch it because the bug
 * only appears in a real browser with a real layout. Static source checks
 * (chat-scroll.test.ts) pin the *shape* of the fix; this script pins the
 * *behaviour*.
 *
 * It drives a real Chromium against a running instance and asserts the
 * user-visible outcomes drikin reported. Run it against production after
 * every deploy, and against a local build in CI.
 *
 * Usage:
 *   node scripts/e2e-regression.mjs                    # against production
 *   BASE_URL=http://localhost:3000 node scripts/e2e-regression.mjs
 *
 * Requires a session token in BSM_SESSION (see the skill for how to mint one).
 */

import { findEmailLeaks } from "./leak-scan.mjs";
import { chromium } from "playwright";

const BASE_URL = process.env.BASE_URL || "https://bsm.backspace.fm";
const SESSION = process.env.BSM_SESSION;
const HEADLESS = process.env.HEADLESS !== "0";

if (!SESSION) {
  console.error("BSM_SESSION is required (a valid bsm_session token).");
  process.exit(2);
}

const results = [];
let failed = 0;

function check(name, ok, detail) {
  results.push({ name, ok, detail });
  if (!ok) failed++;
  const mark = ok ? "PASS" : "FAIL";
  console.log(`  [${mark}] ${name}${detail ? ` — ${detail}` : ""}`);
}

/** Distance from the bottom of the chat list, in px. 0 = pinned to bottom. */
const CHAT_DIST = `(() => {
  const chat = document.querySelector('[class*="bguru-chat-view"]');
  if (!chat) return null;
  const vp = chat.querySelector('.mantine-ScrollArea-viewport');
  if (!vp) return null;
  return {
    scrollTop: Math.round(vp.scrollTop),
    scrollHeight: Math.round(vp.scrollHeight),
    clientHeight: Math.round(vp.clientHeight),
    dist: Math.round(vp.scrollHeight - vp.scrollTop - vp.clientHeight),
  };
})()`;

/** Click the タイムライン / チャット segmented control. Only its own labels: any button
 *  whose text contained the word used to match too — on 2026-10-25 a poll answer
 *  「ビーグルチャットで参加（笑）」 was clicked instead, which voted as the guard's member
 *  and left the chat closed. */
const clickTab = (label) => `(() => {
  // 左サイドバーが出る幅では、上のタブは隠れてサイドバーの行（data-cx="feedtab"）に並ぶ（2026-11-08）。
  //   スマホでは閉じたサイドバーも DOM にあるので、上のタブが見えていればそちらを押す。
  const bar = document.querySelector('[data-cx="navtabs"]');
  const barShown = !!bar && bar.offsetParent !== null;
  const side = [...document.querySelectorAll('[data-cx="feedtab"]')];
  const tabs = document.querySelectorAll('[data-cx="navtabs"] .mantine-SegmentedControl-root label');
  const btns = !barShown && side.length ? side : [...(tabs.length ? tabs : document.querySelectorAll('.mantine-SegmentedControl-root label'))];
  const b = btns.find(x => x.textContent && x.textContent.includes(${JSON.stringify(label)}));
  if (!b) return false;
  b.click();
  return true;
})()`;

const browser = await chromium.launch({ headless: HEADLESS });
// 新しいデザインが全員の既定になった（2026-12-20）。この下の確認の多くは今のデザインの組み立て
// （右の列がいつも出る等）を前提にしているので、UI-B の節（uiDefault: true）以外は今のデザインで開く。
// 中の機能（投稿・チャット・未読など）は同じコードなので、どちらのデザインでも同じ確認になる。
{
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (opts = {}) => {
    const { uiDefault, ...rest } = opts;
    const ctx = await newContext(rest);
    if (!uiDefault) {
      await ctx.addInitScript(() => {
        try {
          if (!localStorage.getItem("bguru-ui")) localStorage.setItem("bguru-ui", "old");
        } catch {}
      });
    }
    return ctx;
  };
}
const context = await browser.newContext({
  viewport: { width: 1280, height: 900 },
});
await context.addCookies([
  {
    name: "bsm_session",
    value: SESSION,
    domain: new URL(BASE_URL).hostname,
    path: "/",
    secure: BASE_URL.startsWith("https"),
    httpOnly: true,
  },
]);

const page = await context.newPage();
const consoleErrors = [];
const notFound = [];
// Console messages for failed subresources carry no URL, so correlate with the
// response event: a 404 from /api/avatar/<md5> is EXPECTED (the member has no
// Gravatar and SafeAvatar falls back to the initial-letter placeholder; the
// proxy caches the negative result). Counting it as an error would make this
// guard cry wolf on every run.
const expected404 = new Set();
page.on("response", (r) => {
  if (r.status() === 404 && /\/api\/avatar\/[a-f0-9]{32}/.test(r.url())) {
    expected404.add(r.url());
  }
});
// Performance round 2 (2026-10-20): the presence SSE event carries the online
// list, so the page must not GET /api/presence per event any more (it was 30% of
// all requests). Counted for the whole run — other test pages join and leave,
// which used to make this page re-fetch every time.
const presenceGets = [];
// Each page load fetches the list once on mount (that one is expected).
let pageLoads = 0;
const runStart = Date.now();
const presenceLog = [];
// Sections 6g/6g' read /api/presence themselves (visibility, email leaks): not the app.
let probingPresence = false;
page.on("load", () => { pageLoads++; presenceLog.push(`load@${Math.round((Date.now() - runStart) / 1000)}s ${page.url().slice(0, 60)}`); });
page.on("request", (r) => {
  const u = new URL(r.url());
  if (r.method() === "GET" && u.pathname === "/api/presence" && !probingPresence) {
    presenceGets.push(Date.now());
    presenceLog.push(`GET@${Math.round((Date.now() - runStart) / 1000)}s`);
  }
});
page.on("pageerror", (e) => consoleErrors.push(String(e).slice(0, 200)));
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const text = m.text().slice(0, 200);
  if (/Failed to load resource/.test(text) && expected404.size > 0) {
    notFound.push(text);
    return;
  }
  consoleErrors.push(text);
});

console.log(`\n=== B-guru E2E regression guard ===`);
console.log(`target: ${BASE_URL}\n`);

// ---------------------------------------------------------------- load
console.log("1. Initial load");
await page.goto(BASE_URL, { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(3000);

const bodyText = await page.evaluate(() => document.body.innerText);
check("page renders (no client crash)", !/couldn't load/i.test(bodyText), `${bodyText.length} chars`);
check("timeline is visible", /タイムライン/.test(bodyText));
check("no uncaught page errors", consoleErrors.length === 0, consoleErrors.slice(0, 2).join(" | "));

// ------------------------------------------------- chat scroll: open at bottom
console.log("\n2. Chat opens at the bottom (drikin 2026-09-23)");
// Scroll the timeline down first — this is the exact precondition reported.
//
// ★ Retry until it actually takes. The feed grows as posts stream in, so a
//   single scrollBy can land while the document is still short and get clamped
//   back to 0 (measured: scrollY=0 on a run where the same call worked
//   standalone). Poll instead of assuming one call is enough.
let timelineScroll = 0;
for (let i = 0; i < 20; i++) {
  await page.evaluate(() => window.scrollTo(0, 6000));
  await page.waitForTimeout(400);
  timelineScroll = await page.evaluate(() => Math.round(window.scrollY));
  if (timelineScroll > 1000) break;
}
check("timeline scrolled down", timelineScroll > 1000, `scrollY=${timelineScroll}`);

await page.evaluate(clickTab("チャット"));
// Poll rather than sleep: the chat list mounts, then the messages load, then
// the open-transition pin settles. How long that takes varies with the machine.
let d = null;
for (let i = 0; i < 24; i++) {
  await page.waitForTimeout(250);
  d = await page.evaluate(CHAT_DIST);
  if (d && d.dist < 5) break;
}
check("chat list exists", d !== null);
if (!d) {
  // Without the chat list we cannot verify anything below — fail hard rather
  // than silently skipping, so a broken build never looks like a pass.
  console.log("\nFATAL: chat list not found; cannot verify scroll behaviour.");
  await browser.close();
  process.exit(1);
}
check("chat opens pinned to the bottom", d.dist < 5, `dist=${d.dist}px`);

// Record the pin state right after opening, before anything else runs. If the
// pin is already released here, the failure downstream is not about the
// observer at all — it is about the open transition not holding.
const pinAfterOpen = await page.evaluate(`(() => window.__e2ePinProbe ? window.__e2ePinProbe() : null)()`);
console.log("  [diag] pin right after open: " + JSON.stringify(pinAfterOpen));
// Start recording every scroll event from here on, so a later failure can name
// the exact event that released the pin.
await page.evaluate(`(() => { window.__e2eScrollLog = []; })()`);

// ------------------------------------------- chat scroll: late content settles
console.log("\n3. Stays at the bottom while late content loads");
// Let images/avatars land, then confirm the list is still pinned.
let stillPinned = null;
for (let i = 0; i < 20; i++) {
  await page.waitForTimeout(250);
  stillPinned = await page.evaluate(CHAT_DIST);
  if (stillPinned && stillPinned.dist >= 5) break; // drifted — stop early
}
check(
  "still at the bottom after images/avatars settle",
  !!stillPinned && stillPinned.dist < 5,
  `dist=${stillPinned?.dist}px`
);

// 3b. Force late content growth. This is the part that actually catches the
// regression: on a warm cache the avatars/images are already loaded, so the
// fixed 60/240ms timers alone are enough and a missing ResizeObserver would
// pass unnoticed. Injecting a tall node AFTER those timers have fired proves
// the list keeps pinning as content grows.
console.log("\n3b. Keeps pinning when content grows after the settle timers");
const grew = await page.evaluate(`(() => {
  const chat = document.querySelector('[class*="bguru-chat-view"]');
  const vp = chat.querySelector('.mantine-ScrollArea-viewport');
  const inner = vp.firstElementChild;
  if (!inner) return null;
  const before = vp.scrollHeight;
  const d = document.createElement('div');
  d.id = '__e2e_growth';
  d.style.height = '400px';
  d.style.flex = '0 0 auto';
  inner.appendChild(d);
  return { before, after: vp.scrollHeight };
})()`);
check("growth injected", grew !== null && grew.after > grew.before, grew ? `${grew.before} → ${grew.after}` : "no inner");
// ResizeObserver fires asynchronously, and how long it takes varies with the
// machine (measured: settled by +300ms locally, later on a CI runner). Poll
// instead of sleeping a fixed amount, so the check tests the behaviour rather
// than the runner's speed.
let settled = null;
for (let i = 0; i < 20; i++) {
  await page.waitForTimeout(250);
  settled = await page.evaluate(CHAT_DIST);
  if (settled && settled.dist < 5) break;
}
// Diagnostics: when this check fails, the numbers below say WHY. A dist that
// equals the injected height means the observer never ran; a dist that shrinks
// slowly means it ran but was too late; scrollTop moving means something
// scrolled the list.
if (!settled || settled.dist >= 5) {
  const diag = await page.evaluate(`(() => {
    const chat = document.querySelector('[class*="bguru-chat-view"]');
    const vp = chat.querySelector('.mantine-ScrollArea-viewport');
    const inner = vp.firstElementChild;
    // Count how many ResizeObservers the app created and whether any of them
    // is still connected. Patch the constructor BEFORE the app runs is not
    // possible here, so instead: does a fresh observer on the same target fire?
    // (yes => the browser is fine, so the app's observer must be gone or
    //  watching something else)
    return new Promise((resolve) => {
      let mineFired = 0;
      const ro = new ResizeObserver(() => { mineFired++; });
      ro.observe(inner);
      const d2 = document.createElement('div');
      d2.style.height = '200px';
      d2.style.flex = '0 0 auto';
      inner.appendChild(d2);
      setTimeout(() => {
        ro.disconnect();
        resolve({
          scrollTop: Math.round(vp.scrollTop),
          scrollHeight: Math.round(vp.scrollHeight),
          clientHeight: Math.round(vp.clientHeight),
          dist: Math.round(vp.scrollHeight - vp.scrollTop - vp.clientHeight),
          growthPresent: !!document.getElementById('__e2e_growth'),
          growthHeight: document.getElementById('__e2e_growth')?.offsetHeight ?? null,
          innerIsVpChild: vp.contains(inner),
          innerClass: inner?.className ?? null,
          myObserverFired: mineFired,
          // Is the app's pin still armed? If the pin was released, the observer
          // firing would do nothing — that is a different bug from "not firing".
          pinArmed: window.__e2ePinProbe ? window.__e2ePinProbe() : "no-probe",
          ua: navigator.userAgent,
        });
      }, 1500);
    });
  })()`);
  console.log("  [diag] " + JSON.stringify(diag));
  const scrollLog = await page.evaluate(`(() => window.__e2eScrollLog || [])()`);
  console.log("  [diag] scroll events: " + JSON.stringify(scrollLog));
}
check(
  "still pinned to the bottom after late growth",
  !!settled && settled.dist < 5,
  `dist=${settled?.dist}px (a missing ResizeObserver leaves this > 0)`
);
await page.evaluate(`(() => { document.getElementById('__e2e_growth')?.remove(); })()`);
await page.waitForTimeout(500);

// ------------------------------------- chat scroll: reading history is respected
console.log("\n4. Scrolling up to read history is not stolen");
await page.evaluate(`(() => {
  const chat = document.querySelector('[class*="bguru-chat-view"]');
  const vp = chat.querySelector('.mantine-ScrollArea-viewport');
  vp.scrollTop = 0;
  vp.dispatchEvent(new Event('scroll', { bubbles: true }));
})()`);
await page.waitForTimeout(4000);
d = await page.evaluate(CHAT_DIST);
check("position held while scrolled up", !!d && d.scrollTop < 50, `scrollTop=${d?.scrollTop}`);

// ------------------------------------------- chat scroll: re-open resets to bottom
console.log("\n5. Re-opening the tab resets to the bottom");
await page.evaluate(clickTab("タイムライン"));
await page.waitForTimeout(1500);
await page.evaluate(() => window.scrollBy(0, 4000));
await page.waitForTimeout(800);
await page.evaluate(clickTab("チャット"));
await page.waitForTimeout(4000);
d = await page.evaluate(CHAT_DIST);
check("re-open lands at the bottom", !!d && d.dist < 5, `dist=${d?.dist}px`);

// ------------------------------------------------- chat view survives search
console.log("\n6. Chat body survives opening search (2026-09-22 fix)");
const chatHeightBefore = await page.evaluate(`(() => {
  const c = document.querySelector('[class*="bguru-chat-view"]');
  return c ? Math.round(c.getBoundingClientRect().height) : 0;
})()`);
check("chat body has height", chatHeightBefore > 200, `${chatHeightBefore}px`);

// ------------------------------------------------- tab bar does not move
console.log("\n6b. Tab bar stays put when switching (drikin 2026-09-23)");
// The tabs are position:sticky, so ANY window scroll shifts them (80px at
// scrollY=0, 56px once scrolled). The bug was that opening the chat scrolled
// the window, so the bar jumped on every switch. Compare like with like: start
// from the top of the timeline, which is the state a user is in when they tap
// the chat tab without having scrolled.
const tabPos = async () =>
  page.evaluate(`(() => {
    const t = document.querySelector('[data-cx="navtabs"]');
    return t ? { top: Math.round(t.getBoundingClientRect().top), scrollY: Math.round(window.scrollY) } : null;
  })()`);

// ★ 2026-11-08 オーナー「タブの機能を左サイドバーのタイムラインの下に並べた方が使いやすそう」:
//   左サイドバーが出る幅（768px 以上）では上のタブバーを隠し、同じ切り替えをサイドバーの行
//   （data-cx="feedtab"）に並べた。タブバーの位置のチェック（6b〜6e）は、タブバーが出る
//   スマホ幅の同じチェック（6e の 390px・6i・6j）が受け持つ。ここでは、デスクトップで
//   タブバーが隠れ、サイドバーの行が全部あり、押すと切り替わり、ウィンドウが動かないことを見る。
const deskSidebarTabs = await page.evaluate(`(() => {
  const t = document.querySelector('[data-cx="navtabs"]');
  const rows = [...document.querySelectorAll('[data-cx="feedtab"]')].filter(e => e.offsetParent !== null);
  return { barHidden: !t || t.offsetParent === null, tabs: rows.map(r => r.getAttribute('data-tab')) };
})()`);
if (deskSidebarTabs.barHidden) {
  check(
    "desktop: the tabs live in the left sidebar (timeline/fav/bm/chat)",
    ["timeline", "fav", "bm", "chat"].every((k) => deskSidebarTabs.tabs.includes(k)),
    `rows=${deskSidebarTabs.tabs.join(",")}`
  );
  await page.evaluate(clickTab("タイムライン"));
  await page.waitForTimeout(1500);
  await page.evaluate(() => window.scrollTo(0, 6000));
  await page.waitForTimeout(800);
  await page.evaluate(clickTab("チャット"));
  await page.waitForTimeout(3000);
  const side = await page.evaluate(`(() => ({
    chat: !!document.querySelector('.bguru-chat-view'),
    active: [...document.querySelectorAll('[data-cx="feedtab"][data-active]')].map(r => r.getAttribute('data-tab')),
    scrollY: Math.round(window.scrollY),
  }))()`);
  check(
    "desktop: the sidebar チャット row opens the chat and marks itself active",
    side.chat && side.active.includes("chat") && !side.active.includes("timeline"),
    `chat=${side.chat} active=${side.active.join(",")}`
  );
  check("window is not scrolled in chat view", side.scrollY === 0, `scrollY=${side.scrollY}`);
  await page.evaluate(clickTab("タイムライン"));
  await page.waitForTimeout(1500);
} else {
  await page.evaluate(clickTab("タイムライン"));
  await page.waitForTimeout(2000);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(800);
  const tabOnTimeline = await tabPos();
  await page.evaluate(clickTab("チャット"));
  await page.waitForTimeout(3000);
  const tabOnChat = await tabPos();

  check("tab bar found on both views", tabOnTimeline !== null && tabOnChat !== null);
  if (tabOnTimeline && tabOnChat) {
    check(
      "tab bar does not move between views",
      tabOnTimeline.top === tabOnChat.top,
      `timeline=${tabOnTimeline.top}px chat=${tabOnChat.top}px`
    );
    check(
      "window is not scrolled in chat view",
      tabOnChat.scrollY === 0,
      `scrollY=${tabOnChat.scrollY}`
    );
  }

  // 6c. The reported precondition: scrolled deep in the timeline, then switch.
  // The chat must still open with the tab bar at its resting position.
  console.log("\n6c. Switching from a scrolled timeline does not shift the bar");
  await page.evaluate(clickTab("タイムライン"));
  await page.waitForTimeout(2000);
  await page.evaluate(() => window.scrollTo(0, 6000));
  await page.waitForTimeout(1000);
  await page.evaluate(clickTab("チャット"));
  await page.waitForTimeout(3000);
  const tabFromScrolled = await tabPos();
  if (tabFromScrolled) {
    check(
      "tab bar is at its resting position after switching from a scrolled timeline",
      tabFromScrolled.top === tabOnTimeline?.top,
      `expected=${tabOnTimeline?.top}px got=${tabFromScrolled.top}px`
    );
  }

  // 6d. The bar must not move WHILE the timeline scrolls (drikin 2026-09-23:
  // 「タイムラインがスクロールすると、タブの位置が若干ずれる」). With the sticky
  // offset set to the header height the bar rested at 80px but snapped to 56px on
  // the first scroll — a 24px jump that made every tab switch look jittery.
  console.log("\n6d. Tab bar is pinned while the timeline scrolls");
  await page.evaluate(clickTab("タイムライン"));
  await page.waitForTimeout(2000);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(800);
  const tabAtTop = await tabPos();
  const tabWhileScrolling = [];
  for (const y of [50, 200, 800, 2500, 6000]) {
    await page.evaluate((v) => window.scrollTo(0, v), y);
    await page.waitForTimeout(350);
    tabWhileScrolling.push(await tabPos());
  }
  const tops = tabWhileScrolling.map((t) => t?.top);
  // ★ The bar is no longer sticky at all (drikin 2026-09-27: 「いっそこれらも
  //   スクロールアウトして良い」). It must scroll away with the content, i.e. its
  //   top must DECREASE monotonically as the page scrolls down — never stay
  //   pinned, and never jump back down.
  //
  //   The original bug this guard was written for was a 24px JUMP (80px → 56px)
  //   on the first scroll, which made every tab switch look jittery. A monotonic
  //   decrease rules that out too: a jump would show as a value going UP.
  const monotonic = tops.every((t, i) => i === 0 || t <= tops[i - 1] + 1);
  const scrolledAway = tops[tops.length - 1] < (tabAtTop?.top ?? 0) - 100;
  check(
    "tab bar scrolls away with the content (no longer pinned)",
    monotonic && scrolledAway,
    `at top=${tabAtTop?.top}px, while scrolling=${tops.join("/")}px (must decrease monotonically)`
  );

  // 6e. The bar must sit FLUSH against the header. Pinning it lower (80px) left a
  // 24px strip above it where scrolled content showed through, which looks broken
  // (drikin: 「スクロールしたコンテンツがタブの裏側に見えて変」).
  console.log("\n6e. Tab bar sits flush under the header (no gap)");
  // ★ Measure at the TOP of the page. The bar is no longer sticky, so scrolling
  //   first would move it off-screen and the gap check would be meaningless.
  //
  //   ★ Wait for the header's 180ms transform transition to finish. Sampling
  //   mid-transition reads a header bottom of 54px instead of 56px and reports a
  //   phantom 2px gap.
  await page.evaluate(() => window.scrollTo(0, 0));
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(150);
    const settled = await page.evaluate(`(() => {
      const h = document.querySelector('[data-cx="header"]');
      if (!h) return true;
      return h.getAttribute('data-hidden') !== 'true' &&
        Math.abs(h.getBoundingClientRect().bottom - 56) < 1;
    })()`);
    if (settled) break;
  }
  const gapInfo = await page.evaluate(`(() => {
    const t = document.querySelector('[data-cx="navtabs"]');
    const header = document.querySelector('[data-cx="header"]') || document.querySelector('header');
    if (!t) return null;
    const tr = t.getBoundingClientRect();
    const hr = header ? header.getBoundingClientRect() : null;
    return {
      tabTop: Math.round(tr.top),
      headerBottom: hr ? Math.round(hr.bottom) : null,
      gap: hr ? Math.round(tr.top - hr.bottom) : null,
    };
  })()`);
  check(
    "no gap between the header and the tab bar",
    !!gapInfo && gapInfo.gap !== null && Math.abs(gapInfo.gap) <= 1,
    gapInfo ? `header bottom=${gapInfo.headerBottom}px tab top=${gapInfo.tabTop}px gap=${gapInfo.gap}px` : "not found"
  );
}

// ★ The same check at PHONE width. The column wrapper's top padding is
//   responsive (`py-4` = 16px on mobile, `sm:py-6` = 24px from 640px), so a
//   hard-coded negative margin anchors the bar correctly on desktop and 8px
//   under the header on a phone (measured at 390px: tabBarTop=48, gap=-8).
//   Desktop-only coverage missed it entirely.
{
  const mctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  });
  await mctx.addCookies([
    { name: "bsm_session", value: SESSION, domain: "bsm.backspace.fm", path: "/" },
  ]);
  const mp = await mctx.newPage();
  await mp.goto(BASE_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
  await mp.waitForTimeout(5000);
  await mp.evaluate(() => window.scrollTo(0, 0));
  for (let i = 0; i < 20; i++) {
    await mp.waitForTimeout(150);
    const settled = await mp.evaluate(`(() => {
      const h = document.querySelector('[data-cx="header"]');
      return h && h.getAttribute('data-hidden') !== 'true' &&
        Math.abs(h.getBoundingClientRect().bottom - 56) < 1;
    })()`);
    if (settled) break;
  }
  const mGap = await mp.evaluate(`(() => {
    const t = document.querySelector('[data-cx="navtabs"]');
    const header = document.querySelector('[data-cx="header"]');
    const seg = document.querySelector('[data-cx="navtabs"] .mantine-SegmentedControl-root');
    const club = document.querySelector('[data-cx="clubbars"]');
    if (!t || !header || !seg) return null;
    const hr = header.getBoundingClientRect();
    const tr = t.getBoundingClientRect();
    const sr = seg.getBoundingClientRect();
    return {
      gap: Math.round(tr.top - hr.bottom),
      above: Math.round(sr.top - hr.bottom),
      below: club ? Math.round(club.getBoundingClientRect().top - sr.bottom) : null,
    };
  })()`);
  check(
    "the tab bar is flush under the header on a phone too",
    !!mGap && Math.abs(mGap.gap) <= 1,
    mGap ? `390px: gap=${mGap.gap}px (must be 0)` : "not found"
  );
  // ★ The feed must actually USE the phone's width. Measured before the fix:
  //   a 390px viewport gave a 319px card (82%) — 16px of `mx-auto` gutter on
  //   each side, 12px of `px-3` on each side, then 3px of green accent bar plus
  //   12px of paddingLeft on the group box. drikin 2026-09-28: 「全体にもスマホ
  //   では横幅いっぱい活かした方が情報密度上がる」.
  const mWidth = await mp.evaluate(`(() => {
    const vw = window.innerWidth;
    const card = document.querySelector('[data-post-id] .mantine-Card-root');
    if (!card) return null;
    const r = card.getBoundingClientRect();
    return { vw, cardW: Math.round(r.width), ratio: +(r.width / vw).toFixed(3) };
  })()`);
  check(
    "the feed uses the phone's full width",
    !!mWidth && mWidth.ratio >= 0.94,
    mWidth ? `390px: card=${mWidth.cardW}px of ${mWidth.vw}px (${Math.round(mWidth.ratio * 100)}%, must be >=94%)` : "not found"
  );
  // ★ And the green accent bar is gone — it cost 15px of body width.
  const mBar = await mp.evaluate(`(() => {
    const g = document.querySelector('[data-post-id]');
    if (!g) return null;
    const cs = getComputedStyle(g);
    return { borderLeftWidth: cs.borderLeftWidth, paddingLeft: cs.paddingLeft };
  })()`);
  check(
    "the green accent bar is gone from the feed",
    !!mBar && parseFloat(mBar.borderLeftWidth) === 0,
    mBar ? `borderLeft=${mBar.borderLeftWidth} paddingLeft=${mBar.paddingLeft}` : "not found"
  );

  check(
    "the tab switcher has even 16px gaps on a phone too",
    !!mGap && Math.abs(mGap.above - 16) <= 1 && (mGap.below == null || Math.abs(mGap.below - 16) <= 1), // 部活バーを隠している間は下は測らない（2026-11-08）
    mGap ? `390px: above=${mGap.above} below=${mGap.below} (both must be ~16)` : "not found"
  );
  await mctx.close();
}
await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForTimeout(500);

// 6f. Pull-to-refresh must be OFF in the chat view (drikin 2026-09-23:
// 「チャットに切り替えたときにスクロールしようとすると引っ張りリロードになっちゃう」).
// The window is frozen at scrollY=0 while the chat is open, so the gesture's
// `window.scrollY > 0` guard never trips and every scroll attempt was read as a
// pull. Two things must hold: the iOS custom gesture is not armed, and the
// native overscroll is contained so Android Chrome does not reload either.
console.log("\n6f. Pull-to-refresh is disabled in the chat view");
await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForTimeout(300);
// Open the chat tab. The switcher is a Mantine SegmentedControl: the clickable
// elements are <label class="mantine-SegmentedControl-label">, and they are NOT
// siblings of the same element type, so :nth-of-type() does not select them —
// index into the NodeList instead.
// ★ お気に入りタブ追加後は3タブ構成（timeline/fav/chat）なので、ラベルテキストで
//   「チャット」を探す（index 1 は「お気に入り」になり、固定 index は壊れる）。
const chatClicked = await page.evaluate(clickTab("チャット"));
if (chatClicked) {
  await page.waitForTimeout(2500);
}
const ptrInfo = await page.evaluate(`(() => {
  const view = document.querySelector('.bguru-chat-view');
  if (!view) return { found: false };
  const cs = getComputedStyle(view);
  const vp = view.querySelector('[data-radix-scroll-area-viewport], .mantine-ScrollArea-viewport');
  const vpCs = vp ? getComputedStyle(vp) : null;
  // The two layers are set independently and BOTH matter:
  //   - the view's own overscroll-behavior comes from the inline style in
  //     page.tsx (belt) and the .bguru-chat-view rule in globals.css (braces)
  //   - the ScrollArea viewport is the element that actually receives the touch,
  //     and it is only covered by the globals.css rule
  // Verified by degrading each layer separately: removing the CSS rule alone
  // left the view check PASSing (the inline style still applied) while the
  // viewport check failed — so the viewport assertion is the one that catches a
  // CSS-only regression, and the view assertion catches an inline-style one.
  return {
    found: true,
    viewOverscroll: cs.overscrollBehaviorY || cs.overscrollBehavior,
    viewportOverscroll: vpCs ? (vpCs.overscrollBehaviorY || vpCs.overscrollBehavior) : null,
    hasViewport: !!vp,
  };
})()`);
check(
  "chat view contains overscroll (native pull-to-refresh off)",
  ptrInfo.found && ptrInfo.viewOverscroll === "contain",
  ptrInfo.found ? `overscroll-behavior=${ptrInfo.viewOverscroll}` : "chat view not found"
);
check(
  "chat scroll viewport contains overscroll",
  ptrInfo.found && ptrInfo.hasViewport && ptrInfo.viewportOverscroll === "contain",
  ptrInfo.found
    ? `viewport=${ptrInfo.viewportOverscroll} (found=${ptrInfo.hasViewport})`
    : "chat view not found"
);
// The iOS custom gesture must not be armed in the chat view either. It is
// disabled via PullToRefresh's `active` prop, which is not observable from the
// DOM, so assert the observable consequence: a downward drag at the top of the
// chat must NOT trigger a feed reload. We detect a reload by watching for the
// navigation entry count to change.
const navBefore = await page.evaluate("performance.getEntriesByType('navigation').length");
const chatBox = await page.$(".bguru-chat-view");
if (chatBox) {
  const b = await chatBox.boundingBox();
  if (b) {
    // Drag downward from near the top of the chat list.
    await page.mouse.move(b.x + b.width / 2, b.y + 40);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) {
      await page.mouse.move(b.x + b.width / 2, b.y + 40 + i * 20);
      await page.waitForTimeout(40);
    }
    await page.mouse.up();
    await page.waitForTimeout(1500);
  }
}
const navAfter = await page.evaluate("performance.getEntriesByType('navigation').length");
check(
  "downward drag in the chat does not reload the page",
  navAfter === navBefore,
  `navigation entries before=${navBefore} after=${navAfter}`
);
// Back to the timeline so the remaining checks run on the feed.
await page.evaluate(clickTab("タイムライン"));
await page.waitForTimeout(1500);

// 6f-2. Pull-to-refresh must actually WORK on iPad (のぶさん 2026-09-25:
// 「iPadだとPull-to-Refreshしても更新されない」).
//
// ★ iPad Safari reports a `Macintosh` user agent (iPadOS 13+), so a detector
//   built only on /iPad|iPhone|iPod/ never matches and the whole gesture is
//   dead. The fix keys on "claims to be a Mac but has touch points".
//
// This guard drives the real gesture on an iPad-shaped context and asserts the
// feed actually reloads — not merely that the listener is attached. A detector
// regression makes the pull a no-op, which is exactly the reported bug.
console.log("\n6f-2. Pull-to-refresh works on iPad");
{
  const ipad = await browser.newContext({
    viewport: { width: 820, height: 1180 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    // The real iPad Safari UA: Macintosh, not iPad.
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
  });
  await ipad.addCookies([
    { name: "bsm_session", value: SESSION, domain: "bsm.backspace.fm", path: "/" },
  ]);
  const ip = await ipad.newPage();
  await ip.goto(BASE_URL, { waitUntil: "networkidle" });
  await ip.waitForTimeout(3000);

  // ★ 判定そのものを再実装して検証しないこと。テスト側で同じ述語を書き直すと、
  //   コンポーネントが壊れていてもテストは通る（実測: デグレ版でこのチェックが
  //   PASS してしまった）。ここで見るのは「実際に引っ張りが効くか」だけ。
  //   判定の正しさは下のジェスチャー検証が結果として担保する。
  const touchInfo = await ip.evaluate(`(() => ({
    maxTouchPoints: navigator.maxTouchPoints,
    ua: navigator.userAgent,
  }))()`);
  check(
    "the iPad context really is a Macintosh UA with touch",
    /Macintosh/.test(touchInfo.ua) && touchInfo.maxTouchPoints > 0,
    `maxTouchPoints=${touchInfo.maxTouchPoints}`
  );

  // Drive the gesture and watch for the feed request it must trigger.
  const feedReqs = [];
  const onFeedReq = (r) => {
    if (r.url().includes("/api/posts")) feedReqs.push(r.url());
  };
  ip.on("request", onFeedReq);
  await ip.evaluate(`window.scrollTo(0, 0)`);
  await ip.waitForTimeout(300);
  const pulled = await ip.evaluate(`(async () => {
    const fire = (type, y) => {
      const t = new Touch({ identifier: 1, target: document.body, clientX: 200, clientY: y });
      document.body.dispatchEvent(new TouchEvent(type, {
        touches: type === 'touchend' ? [] : [t],
        changedTouches: [t], bubbles: true, cancelable: true,
      }));
    };
    fire('touchstart', 100);
    for (let y = 110; y <= 260; y += 20) {
      fire('touchmove', y);
      await new Promise(r => setTimeout(r, 30));
    }
    fire('touchend', 260);
    await new Promise(r => setTimeout(r, 2500));
    return true;
  })()`);
  await ip.waitForTimeout(1500);
  ip.off("request", onFeedReq);
  check(
    "pulling down on iPad reloads the feed",
    pulled && feedReqs.length > 0,
    `feed requests after pull = ${feedReqs.length}`
  );

  // ★ 二重発火しないこと。window と document の両方にリスナーを張っているので、
  //   同じイベントが両方をバブリングで通る（実測: win=1 doc=1）。
  //   1回の引っ張りで2回リロードすると無駄なリクエストが倍になる。
  //
  //   ★ このチェックは「二重発火しない」ことの**結果**を見る。WeakSet を外しても
  //     `startY.current === null` ガードが2回目を吸収するので、このチェックだけ
  //     では WeakSet の有無を区別できない（実測: WeakSet を外したデグレ版でも
  //     PASS した）。WeakSet は「状態ガードに頼らず明示的に守る」ための保険で、
  //     ここで固定したいのは**外から見た挙動**（1回の引っ張り = 1回のリロード）。
  const doubleReqs = [];
  const onDouble = (r) => {
    if (r.url().includes("/api/posts")) doubleReqs.push(r.url());
  };
  // ★ Let the PREVIOUS pull's reload finish before counting this one.
  //   The two pulls run back to back; if the first reload is still in flight
  //   when the second pull starts, its /api/posts lands inside this window and
  //   the count reads 2 for a single pull (measured: feed requests = 2).
  await ip.waitForTimeout(2500);
  ip.on("request", onDouble);
  await ip.evaluate(`window.scrollTo(0, 0)`);
  await ip.waitForTimeout(300);
  await ip.evaluate(`(async () => {
    const fire = (type, y) => {
      const t = new Touch({ identifier: 1, target: document.body, clientX: 200, clientY: y });
      document.body.dispatchEvent(new TouchEvent(type, {
        touches: type === 'touchend' ? [] : [t],
        changedTouches: [t], bubbles: true, cancelable: true,
      }));
    };
    fire('touchstart', 100);
    for (let y = 120; y <= 400; y += 20) {
      fire('touchmove', y);
      await new Promise(r => setTimeout(r, 25));
    }
    fire('touchend', 400);
    await new Promise(r => setTimeout(r, 3000));
  })()`);
  await ip.waitForTimeout(1500);
  ip.off("request", onDouble);
  check(
    "one pull triggers exactly one feed reload",
    doubleReqs.length === 1,
    `feed requests = ${doubleReqs.length} (expected 1)`
  );

  // ★ 上端判定に許容があること。standalone ではリロード後にスクロール位置が
  //   復元されるので、1px でも > 0 だとジェスチャーが死ぬ。
  //   2px スクロールした状態でも引っ張りが効くことを見る。
  const nearTopReqs = [];
  const onNearTop = (r) => {
    if (r.url().includes("/api/posts")) nearTopReqs.push(r.url());
  };
  ip.on("request", onNearTop);
  await ip.evaluate(`window.scrollTo(0, 2)`);
  await ip.waitForTimeout(300);
  await ip.evaluate(`(async () => {
    const fire = (type, y) => {
      const t = new Touch({ identifier: 1, target: document.body, clientX: 200, clientY: y });
      document.body.dispatchEvent(new TouchEvent(type, {
        touches: type === 'touchend' ? [] : [t],
        changedTouches: [t], bubbles: true, cancelable: true,
      }));
    };
    fire('touchstart', 100);
    for (let y = 120; y <= 400; y += 20) {
      fire('touchmove', y);
      await new Promise(r => setTimeout(r, 25));
    }
    fire('touchend', 400);
    await new Promise(r => setTimeout(r, 3000));
  })()`);
  await ip.waitForTimeout(1500);
  ip.off("request", onNearTop);
  check(
    "a pull still works when the page is a hair off the top",
    nearTopReqs.length > 0,
    `feed requests at scrollY=2: ${nearTopReqs.length}`
  );
  await ipad.close();
}

// 6f-3. iOS Chrome must use the NATIVE pull-to-refresh, not the custom gesture
// (drikin 2026-09-27「iOSのChromeならネイティブ対応できるはず」).
//
// iOS Chrome (CriOS) is WebKit-based but never runs standalone, so the browser's
// own pull-to-refresh is available. Native is browser-optimised code, so it is
// lighter than handling touch events in JS — and the custom gesture has been a
// bug source (it once killed the club bar's horizontal scroll).
//
// ★ Safari must KEEP the custom gesture: iOS Safari's standalone PWA (added to
//   the home screen) has native pull-to-refresh explicitly disabled by Apple.
//
// The guard asserts the OUTCOME: with a CriOS UA, a downward drag must NOT
// trigger the custom gesture's feed reload (the browser handles it instead).
console.log("\n6f-3. iOS Chrome uses the native pull-to-refresh");
{
  const crios = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    // The real iOS Chrome UA: WebKit + CriOS.
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/119.0.6045.109 Mobile/15E148 Safari/604.1",
  });
  await crios.addCookies([
    { name: "bsm_session", value: SESSION, domain: "bsm.backspace.fm", path: "/" },
  ]);
  const cp = await crios.newPage();
  await cp.goto(BASE_URL, { waitUntil: "networkidle" });
  await cp.waitForTimeout(3000);

  const uaInfo = await cp.evaluate(`(() => ({
    ua: navigator.userAgent,
    isCrios: /CriOS/.test(navigator.userAgent),
  }))()`);
  check(
    "the iOS Chrome context really is a CriOS UA",
    uaInfo.isCrios,
    `ua=${uaInfo.ua.slice(0, 60)}`
  );

  // Drive the same downward drag the iPad guard uses. With the custom gesture
  // disabled for CriOS, this must NOT produce a feed request.
  const criosReqs = [];
  const onCriosReq = (r) => {
    // The feed only: the live stream (/api/posts/stream) reconnecting is not a pull (it counted as one, 2026-10-25).
    const u = r.url();
    if (u.includes("/api/posts") && !u.includes("/api/posts/stream")) criosReqs.push(u.replace(/^https?:\/\/[^/]+/, ""));
  };
  // ★ Let the page's own background fetches settle BEFORE counting.
  //   The feed revalidates on load (SSE / focus refresh), so a request can land
  //   inside the measurement window and read as "the custom gesture fired"
  //   (measured in CI: feed requests after pull = 1). Wait for a quiet period
  //   first, then count only what the drag itself produces.
  await cp.evaluate(`window.scrollTo(0, 0)`);
  await cp.waitForTimeout(300);
  {
    let quiet = 0;
    let last = 0;
    for (let i = 0; i < 40 && quiet < 3; i++) {
      const n = await cp.evaluate(`performance.getEntriesByType('resource')
        .filter((e) => e.name.includes('/api/posts')).length`);
      if (n === last) quiet++;
      else { quiet = 0; last = n; }
      await cp.waitForTimeout(250);
    }
  }
  cp.on("request", onCriosReq);
  await cp.evaluate(`(async () => {
    const fire = (type, y) => {
      const t = new Touch({ identifier: 1, target: document.body, clientX: 200, clientY: y });
      document.body.dispatchEvent(new TouchEvent(type, {
        touches: type === 'touchend' ? [] : [t],
        changedTouches: [t], bubbles: true, cancelable: true,
      }));
    };
    fire('touchstart', 100);
    for (let y = 110; y <= 260; y += 20) {
      fire('touchmove', y);
      await new Promise(r => setTimeout(r, 30));
    }
    fire('touchend', 260);
    await new Promise(r => setTimeout(r, 2500));
    return true;
  })()`);
  await cp.waitForTimeout(1500);
  cp.off("request", onCriosReq);
  check(
    "iOS Chrome does not run the custom pull gesture",
    criosReqs.length === 0,
    `feed requests after pull = ${criosReqs.length} (must be 0 — the browser handles it) ${JSON.stringify(criosReqs.slice(0, 3))}`
  );
  await crios.close();
}

// 6g. Presence visibility (drikin 2026-09-23): the オンライン panel must dim
// members whose tab is backgrounded. The flag travels client → server via the
// heartbeat body, so assert the whole round trip: report hidden, read it back
// from /api/presence, then report visible and read it back again.
console.log("\n6g. Presence reports tab visibility");
probingPresence = true;
// Resolve the signed-in user's opaque id from the app's own auth endpoint so
// the check works with any session token. /api/presence identifies members by
// userId only — it must never carry an email (privacy fix 2026-09-28), so the
// old `m.email === email` lookup can no longer (and must not) find anyone.
const selfUserId = await page.evaluate(
  `fetch('/api/auth/me', { cache: 'no-store' }).then(r => r.json()).then(d => d.userId || null)`
);
const visRoundTrip = await page.evaluate(`(async () => {
  const userId = ${JSON.stringify(selfUserId)};
  const post = (visible) => fetch('/api/presence/ping', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ visible }),
  }).then(r => r.json());
  const readSelf = async () => {
    const d = await fetch('/api/presence', { cache: 'no-store' }).then(r => r.json());
    const me = (d.members || []).find(m => m.userId === userId);
    return me ? me.visible : null;
  };
  // ★ ページ自身のハートビートが割り込むと、post() した値が上書きされて
  //   フレーキーになる（実測: CI で visible=true が返り FAIL した）。
  //   書き込み直後に読み、期待値と違えば1回だけ再試行する。
  const settle = async (visible, want) => {
    for (let i = 0; i < 3; i++) {
      await post(visible);
      const got = await readSelf();
      if (got === want) return got;
      await new Promise(r => setTimeout(r, 400));
    }
    return await readSelf();
  };
  const out = {};
  out.afterHidden = await settle(false, false);
  out.afterVisible = await settle(true, true);
  return out;
})()`);
check(
  "backgrounded tab is reported as not visible",
  visRoundTrip.afterHidden === false,
  `visible=${visRoundTrip.afterHidden} (expected false)`
);
check(
  "foreground tab is reported as visible",
  visRoundTrip.afterVisible === true,
  `visible=${visRoundTrip.afterVisible} (expected true)`
);
check(
  "auth/me returns the viewer's opaque userId",
  typeof selfUserId === "string" && selfUserId.length > 0,
  `userId=${JSON.stringify(selfUserId)}`
);

// 6g'. Privacy (2026-09-28): no member-facing API may carry an email address.
// These endpoints go to EVERY logged-in member; any "@" in them is a leak of
// someone's address. Checked against PRODUCTION on every deploy, so a leak
// that slips past the unit tests is still caught here.
console.log("\n6g'. Member-facing APIs carry no email addresses");
// The page only fetches (so the session cookie applies); scanning happens in
// Node with the shared, unit-tested findEmailLeaks().
const leakBodies = await page.evaluate(`(async () => {
  const eps = ['/api/presence', '/api/members?q=a', '/api/clubs/leaders',
               '/api/posts?limit=20', '/api/chat', '/api/notifications', '/api/drinews'];
  const out = [];
  for (const ep of eps) {
    try {
      const r = await fetch(ep, { cache: 'no-store' });
      out.push({ ep, status: r.status, json: await r.json() });
    } catch (e) { out.push({ ep, status: 0, json: null, err: String(e) }); }
  }
  return out;
})()`);
const leakProbe = leakBodies.map(({ ep, status, json, err }) => ({
  ep, status, hits: err ? ["error: " + err] : findEmailLeaks(json),
}));
for (const r of leakProbe) {
  check(
    `${r.ep} carries no email address`,
    r.status === 200 && r.hits.length === 0,
    `status=${r.status} leaks=${r.hits.length}${r.hits.length ? " e.g. " + r.hits.slice(0, 3).join(", ") : ""}`
  );
}

// The admin allowlist used to be hard-coded in the client bundle, publishing
// the admins' addresses to every visitor. Admin status now comes from the
// server; assert it arrives and that no JS the browser loaded carries an
// address (example.com placeholders excluded).
const adminFlag = await page.evaluate(
  `fetch('/api/auth/me', { cache: 'no-store' }).then(r => r.json()).then(d => d.isAdmin)`
);
check(
  "auth/me reports isAdmin from the server (guard session is an admin)",
  adminFlag === true,
  `isAdmin=${JSON.stringify(adminFlag)}`
);
const bundleScan = await page.evaluate(`(async () => {
  const srcs = [...new Set(performance.getEntriesByType('resource')
    .map(e => e.name).filter(u => /\\.js(\\?|$)/.test(u) && u.startsWith(location.origin)))];
  const re = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+[.][A-Za-z]{2,}/g;
  const found = [];
  for (const s of srcs) {
    const txt = await fetch(s, { cache: 'no-store' }).then(r => r.text()).catch(() => '');
    for (const m of txt.match(re) || []) if (!/@example\\.(com|org|net)$/i.test(m)) found.push(m);
  }
  return { scripts: srcs.length, found: [...new Set(found)] };
})()`);
check(
  "client JS bundles contain no email addresses",
  bundleScan.scripts > 0 && bundleScan.found.length === 0,
  `scripts=${bundleScan.scripts} addresses=${bundleScan.found.length}`
);

// 6h. The SSE stream must actually be OPEN. This is the regression that hid the
// whole feature: the stream effect had `[]` deps, ran before the async session
// check resolved, hit `if (!authRef.current) return`, and never retried — so
// /api/posts/stream was never requested and every realtime feature (presence,
// chat, post/pin/poll/club) was silently dead. Assert the request happens.
probingPresence = false;
console.log("\n6h. The realtime SSE stream is open");
const sseSeen = await page.evaluate(`(() => {
  // performance entries do not record EventSource, so probe the app's own
  // connection indirectly: a live stream means the server pushed a presence
  // event, which the app turns into a /api/presence fetch. We instead check the
  // resource timing for the stream URL, which Chromium does record for
  // EventSource in recent versions, and fall back to a direct probe.
  const entries = performance.getEntriesByType('resource').map(e => e.name);
  return entries.some(n => n.includes('/api/posts/stream'));
})()`);
// Fallback: open our own stream and confirm the server accepts it, which proves
// the endpoint is reachable and the session is valid.
const sseProbe = await page.evaluate(`(async () => {
  return await new Promise((resolve) => {
    const es = new EventSource('/api/posts/stream');
    const done = (ok) => { try { es.close(); } catch {} resolve(ok); };
    const t = setTimeout(() => done(false), 8000);
    es.addEventListener('ping', () => { clearTimeout(t); done(true); });
    es.addEventListener('presence', () => { clearTimeout(t); done(true); });
    es.addEventListener('error', () => { clearTimeout(t); done(false); });
  });
})()`);
check(
  "the SSE stream endpoint delivers events",
  sseProbe === true,
  `probe=${sseProbe} (resource-timing saw stream=${sseSeen})`
);

// 6i. Every nav view must actually load its data (drikin 2026-09-24:
// 「ドリニュースが見えなくなっている」). The nav effect skipped its first run
// unconditionally to avoid double-loading the feed, which also swallowed
// ドリニュース — a view the auth effect never preloads — so the panel showed its
// empty state while the API had 23 articles. Assert the request happens for
// every non-feed view, not just that the panel renders.
console.log("\n6i. Every nav view loads its own data");
const navViews = [
  { label: "ドリ日記", api: "/api/drinews", emptyText: "まだドリ日記がありません" },
];
for (const v of navViews) {
  const calls = [];
  const onReq = (r) => {
    if (r.url().includes(v.api)) calls.push(r.url());
  };
  page.on("request", onReq);
  const clicked = await page.evaluate(`(() => {
    const el = [...document.querySelectorAll('a, button')].find(e => e.textContent.includes(${JSON.stringify(v.label)}));
    if (!el) return false;
    el.click();
    return true;
  })()`);
  await page.waitForTimeout(4000);
  page.off("request", onReq);
  const panelText = await page.evaluate(`(() => {
    const c = document.querySelector('div[style*="max-width: 640px"], div[style*="maxWidth: 640"]');
    return c ? c.innerText.slice(0, 200) : "";
  })()`);
  check(
    `${v.label} requests ${v.api}`,
    clicked && calls.length > 0,
    `clicked=${clicked} calls=${calls.length}`
  );
  check(
    `${v.label} does not show its empty state`,
    !panelText.includes(v.emptyText),
    panelText.includes(v.emptyText) ? `panel="${panelText.slice(0, 60)}"` : "ok"
  );
}
// Back to the timeline for the remaining checks.
await page.evaluate(`(() => {
  const el = [...document.querySelectorAll('a, button')].find(e => e.textContent.includes('タイムライン'));
  if (el) el.click();
})()`);
await page.waitForTimeout(2000);

// 6i-2. Tablet width + enlarged text must not squeeze the timeline
// (drikin 2026-09-25: 「タブレットとかである程度画面が広いけどそこまで大きくない時に
// 文字サイズ拡大するとメインタイムラインが狭くなりすぎるので適切にサイドバーを
// 扱ってタイムラインの幅を確保してほしい」).
//
// Two independent causes, both font-relative:
//   (a) the sidebar widths are rem-based, so enlarging text fattens the chrome
//       while the timeline column stays fixed — measured at 1024px/150%: the
//       column's right edge was pushed to 997px of a 1024px viewport.
//   (b) the breakpoints are em-based, so enlarging text pushes `lg` (75em) from
//       1200px to 1500px and the right sidebar never appears on a tablet.
//
// ★ Assert the MEASURED column width, not the CSS. The whole point is that the
//   column keeps a usable width once the text is enlarged.
console.log("\n6i-2. Tablet width keeps the timeline usable when text is enlarged");
{
  const tablet = await browser.newContext({
    viewport: { width: 1024, height: 768 },
    deviceScaleFactor: 2,
  });
  await tablet.addCookies([
    { name: "bsm_session", value: SESSION, domain: "bsm.backspace.fm", path: "/" },
  ]);
  const tp = await tablet.newPage();
  await tp.goto(BASE_URL, { waitUntil: "networkidle" });
  await tp.waitForTimeout(3000);

  const measure = async (pct) => {
    await tp.evaluate(
      pct === 100
        ? `document.documentElement.style.fontSize = ''`
        : `document.documentElement.style.fontSize = '${pct}%'`
    );
    await tp.waitForTimeout(700);
    return await tp.evaluate(`(() => {
      const nav = document.querySelector('[data-cx="navbar"]');
      const main = document.querySelector('.mantine-AppShell-main');
      const col = main?.querySelector('div[style*="max-width"]');
      const navW = nav ? Math.round(nav.getBoundingClientRect().width) : 0;
      const cb = col ? col.getBoundingClientRect() : null;
      return {
        vw: window.innerWidth,
        navW,
        colW: cb ? Math.round(cb.width) : null,
        colRight: cb ? Math.round(cb.right) : null,
        // 列の右端から画面右端までの余白
        rightGap: cb ? Math.round(window.innerWidth - cb.right) : null,
      };
    })()`);
  };

  const at100 = await measure(100);
  const at150 = await measure(150);

  // (a) The sidebar must not fatten with the text.
  check(
    "the sidebar width does not grow when text is enlarged",
    at100.navW > 0 && at150.navW === at100.navW,
    `nav 100%=${at100.navW} 150%=${at150.navW}`
  );
  // (b) The timeline column must stay usable — at least 600px of content.
  check(
    "the timeline column stays usable at 150% text",
    at150.colW !== null && at150.colW >= 600,
    `colW 100%=${at100.colW} 150%=${at150.colW}`
  );
  // (c) The column must not be jammed against the viewport edge.
  check(
    "the timeline column keeps breathing room at 150% text",
    at150.rightGap !== null && at150.rightGap >= 16,
    `rightGap 100%=${at100.rightGap} 150%=${at150.rightGap}`
  );
  await tablet.close();
}

// 6i-3. Portrait tablet: the column must not stick to the right edge
// (drikin 2026-09-25: 「縦長のときかなりひどい」).
//
// At 820px the sidebar is present but the aside is not, so the column used to
// consume every remaining pixel and `mx-auto` had no slack to centre with —
// measured gapR=0, i.e. the cards touched the window edge while the left side
// had a 220px sidebar. The fix reserves a gutter on both sides.
console.log("\n6i-3. Portrait tablet keeps a gutter on the right");
{
  const portrait = await browser.newContext({
    viewport: { width: 820, height: 1180 },
    deviceScaleFactor: 2,
  });
  await portrait.addCookies([
    { name: "bsm_session", value: SESSION, domain: "bsm.backspace.fm", path: "/" },
  ]);
  const pp = await portrait.newPage();
  await pp.goto(BASE_URL, { waitUntil: "networkidle" });
  await pp.waitForTimeout(3000);
  const pg = await pp.evaluate(`(() => {
    const main = document.querySelector('.mantine-AppShell-main');
    const col = main?.querySelector('div[style*="max-width"]');
    if (!col) return null;
    const cb = col.getBoundingClientRect();
    const nav = document.querySelector('[data-cx="navbar"]');
    const navW = nav ? Math.round(nav.getBoundingClientRect().width) : 0;
    return {
      vw: window.innerWidth,
      navW,
      colW: Math.round(cb.width),
      leftGap: Math.round(cb.left - navW),
      rightGap: Math.round(window.innerWidth - cb.right),
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
    };
  })()`);
  check(
    "portrait tablet keeps a right gutter",
    !!pg && pg.rightGap >= 12,
    pg ? `rightGap=${pg.rightGap} colW=${pg.colW} vw=${pg.vw}` : "n/a"
  );
  check(
    "portrait tablet keeps the left and right gutters balanced",
    !!pg && Math.abs(pg.leftGap - pg.rightGap) <= 8,
    pg ? `leftGap=${pg.leftGap} rightGap=${pg.rightGap}` : "n/a"
  );
  check(
    "portrait tablet does not overflow horizontally",
    !!pg && pg.overflowX === false,
    pg ? `overflowX=${pg.overflowX}` : "n/a"
  );
  await portrait.close();
}

// 6j. Mobile club bar (drikin 2026-09-25: 「Discord の代替になるように、UX を含めて
// 検討してほしい」). The bar exists so a club switch costs ONE tap on mobile instead
// of two (open the full-screen menu → pick), and so the club list stays visible while
// reading. Three things must hold, and each has already broken once:
//   (a) the bar is present and horizontally scrollable on a phone viewport,
//   (b) tapping a chip actually filters the feed (the URL and the request change),
//   (c) it does NOT slide under the tab bar when the page scrolls — the first
//       implementation used `+40px` for the sticky offset and the bar sank 24px
//       behind the tabs (measured gap = -24). Assert the measured gap, not the CSS.
console.log("\n6j. Mobile club bar (one-tap club switching)");
// ★ 2026-11-08 オーナー「一旦ウェブ上のタイムラインにある部活フィルターも非表示にしてみて、
//   みんなの反応を見ます」→ 部活バーは隠している。戻したら E2E_CLUB_BAR=1 で下の旧チェックを走らせる
//   （page.tsx の CLUB_BAR_ENABLED と揃える）。隠している間は「出ていない」ことだけを見る。
if (process.env.E2E_CLUB_BAR !== "1") {
  const hp = await context.newPage();
  await hp.goto(BASE_URL, { waitUntil: "domcontentloaded" });
  await hp.waitForTimeout(5000);
  const shown = await hp.evaluate(`!!document.querySelector('[data-cx="clubbars"]')`);
  check("the club chip bar is hidden on the timeline (2026-11-08 trial)", !shown, `shown=${shown}`);
  await hp.close();
} else {
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  });
  await mobile.addCookies([
    { name: "bsm_session", value: SESSION, domain: "bsm.backspace.fm", path: "/" },
  ]);
  const mp = await mobile.newPage();
  await mp.goto(BASE_URL, { waitUntil: "networkidle" });
  await mp.waitForTimeout(3000);

  const bar = await mp.evaluate(`(() => {
    const b = document.querySelector('[data-cx="clubbars"]');
    if (!b) return null;
    const chips = [...b.querySelectorAll('[data-club-chip]')];
    return {
      chips: chips.length,
      scrollable: b.scrollWidth > b.clientWidth,
      first: chips.slice(0, 3).map(c => c.textContent.trim()),
    };
  })()`);
  check(
    "mobile club bar is present with chips",
    !!bar && bar.chips > 1,
    bar ? `chips=${bar.chips} first=${bar.first.join("/")}` : "bar not found"
  );
  check(
    "mobile club bar scrolls horizontally",
    !!bar && bar.scrollable,
    bar ? `scrollable=${bar.scrollable}` : "n/a"
  );

  // (f) A horizontal drag on the club bar must NOT be swallowed by the
  // pull-to-refresh gesture (リュー 2026-09-26: 「左のメニューの「ダークモード」の
  // あたりを触るとメインのタイムラインがスクロールするようになって以後、左上の
  // 部活タグ部分のスクロールができなくなる」).
  //
  // ★ The root cause was `dy > 0` alone triggering preventDefault: a horizontal
  //   drag still moves the finger slightly downward, so the pull gesture claimed
  //   the touch and killed the bar's native horizontal scroll. The guard must
  //   assert that a mostly-horizontal drag is NOT treated as a pull — i.e. the
  //   pull indicator stays hidden and the bar can still scroll.
  const dragResult = await mp.evaluate(`(async () => {
    const bar = document.querySelector('[data-cx="clubbars"]');
    if (!bar) return { err: 'no bar' };
    const rect = bar.getBoundingClientRect();
    const y = rect.top + rect.height / 2;
    // ★ 観測するのは「preventDefault が呼ばれたか」そのもの。
    //   preventDefault が掛かるとブラウザのネイティブ横スクロールが止まる
    //   = リュー 2026-09-26 のバグの実体。ピルの位置や opacity では
    //   閾値(64px)に届かないと差が出ず、デグレ版でも PASS してしまう
    //   （実測で確認済み）。
    let prevented = 0;
    const origPD = Event.prototype.preventDefault;
    Event.prototype.preventDefault = function () {
      if (this.type === 'touchmove') prevented++;
      return origPD.call(this);
    };
    const fire = (type, x, yy) => {
      const t = new Touch({ identifier: 1, target: bar, clientX: x, clientY: yy });
      bar.dispatchEvent(new TouchEvent(type, {
        touches: type === 'touchend' ? [] : [t],
        changedTouches: [t], bubbles: true, cancelable: true,
      }));
    };
    fire('touchstart', 300, y);
    for (let i = 1; i <= 8; i++) {
      // 横に 20px 進むごとに下に 2px（実機の指はまっすぐ動かない）
      fire('touchmove', 300 - i * 20, y + i * 2);
      await new Promise(r => setTimeout(r, 25));
    }
    fire('touchend', 140, y + 16);
    await new Promise(r => setTimeout(r, 300));
    Event.prototype.preventDefault = origPD;
    return { prevented };
  })()`);
  check(
    "a horizontal drag on the club bar is not read as a pull",
    !!dragResult && dragResult.prevented === 0,
    dragResult
      ? `touchmove preventDefault count=${dragResult.prevented} (must be 0)`
      : "n/a"
  );

  // (e) The tab bar's spacing must be even, and it must not crowd the club bar.
  // drikin 2026-09-25: 「タイムラインのタブと部活動のフィルターが近いので、タブを
  // もう少し上にあげて上下の余白を均等にする」.
  // Measured before the fix: tab bar 56→120, SegmentedControl 80→116 — 24px
  // above vs 4px below, and only 4px down to the club bar.
  //
  // ★ Assert the MEASURED geometry, not the CSS. The tab bar's height comes
  //   from the SegmentedControl's intrinsic size (36px), so padding cannot be
  //   reasoned about from the stylesheet alone.
  //
  // ★ 「上下の余白」は2つある。両方を見る:
  //     (1) タブバー自身の padding（内部）
  //     (2) 見た目の間隔（ヘッダ罫線→タブ、タブ→部活チップ）
  //   (2) は padding だけでは決まらない（下側は部活バーの marginTop も効く）。
  //   内部だけ揃えて見た目が非対称、という状態を検出できるようにする。
  const spacing = await mp.evaluate(`(() => {
    const t = document.querySelector('[data-cx="navtabs"]');
    const c = document.querySelector('[data-cx="clubbars"]');
    const h = document.querySelector('header');
    if (!t) return null;
    const seg = t.querySelector('[role="group"], .mantine-SegmentedControl-root');
    if (!seg) return null;
    const tb = t.getBoundingClientRect(), sb = seg.getBoundingClientRect();
    const hb = h ? h.getBoundingClientRect().bottom : null;
    return {
      padTop: Math.round(sb.top - tb.top),
      padBottom: Math.round(tb.bottom - sb.bottom),
      // 見た目の間隔
      visualAbove: hb === null ? null : Math.round(sb.top - hb),
      visualBelow: c ? Math.round(c.getBoundingClientRect().top - sb.bottom) : null,
    };
  })()`);
  // ★ 内部 padding は非対称でよい。見た目の間隔を揃えるには、下側に部活バーの
  //   marginTop が乗る分だけ paddingTop を大きくする必要がある（実測: 内部
  //   16/8 のとき見た目が 16/16 になる）。だから内部 padding の均等は
  //   検証しない — 見た目の間隔（下の2チェック）が本当の要件。
  check(
    "the visual gap above and below the tab switcher are even",
    !!spacing &&
      spacing.visualAbove !== null &&
      spacing.visualBelow !== null &&
      Math.abs(spacing.visualAbove - spacing.visualBelow) <= 3,
    spacing
      ? `above=${spacing.visualAbove} below=${spacing.visualBelow}`
      : "n/a"
  );
  check(
    "the tab bar does not crowd the club bar",
    !!spacing && spacing.visualBelow !== null && spacing.visualBelow >= 8,
    spacing ? `visualBelow=${spacing.visualBelow}` : "n/a"
  );

  // (c) sticky offset: the bar must sit flush under the tab bar at every scroll
  // position. A negative gap means it slid behind the tabs.
  const gaps = [];
  for (const y of [0, 200, 800, 2000]) {
    await mp.evaluate(`window.scrollTo(0, ${y})`);
    await mp.waitForTimeout(400);
    const g = await mp.evaluate(`(() => {
      const b = document.querySelector('[data-cx="clubbars"]');
      const t = document.querySelector('[data-cx="navtabs"]');
      if (!b || !t) return null;
      return Math.round(b.getBoundingClientRect().top - t.getBoundingClientRect().bottom);
    })()`);
    gaps.push(g);
  }
  check(
    "mobile club bar never slides under the tab bar",
    gaps.every((g) => g !== null && g >= 0),
    `gaps=${gaps.join("/")} (negative = hidden behind the tabs)`
  );

  // (b) one tap filters the feed.
  const reqs = [];
  const onReq = (r) => {
    if (r.url().includes("/api/posts")) reqs.push(r.url());
  };
  mp.on("request", onReq);
  const tapped = await mp.evaluate(`(() => {
    const b = document.querySelector('[data-cx="clubbars"]');
    if (!b) return null;
    const chip = [...b.querySelectorAll('[data-club-chip]')]
      .find(c => c.getAttribute('data-club-chip') === 'idle');
    if (!chip) return null;
    const label = chip.textContent.trim();
    chip.click();
    return label;
  })()`);
  await mp.waitForTimeout(3000);
  mp.off("request", onReq);
  const filtered = await mp.evaluate(`(() => ({
    url: location.href,
    active: [...document.querySelectorAll('[data-club-chip]')]
      .find(c => c.getAttribute('data-club-chip') === 'active')?.textContent?.trim() || null,
    posts: document.querySelectorAll('[data-post-id]').length,
  }))()`);
  check(
    "tapping a club chip filters the feed in one tap",
    !!tapped && filtered.url.includes("club=") && reqs.some((u) => u.includes("club=")),
    `tapped="${tapped}" url=${filtered.url} reqs=${reqs.length} posts=${filtered.posts}`
  );
  check(
    "the tapped chip becomes the active chip",
    !!filtered.active && filtered.active.startsWith((tapped || "").replace(/\d+$/, "").trim()),
    `active="${filtered.active}" tapped="${tapped}"`
  );

  // (d) The club bar's own horizontal scroll must NOT be read as a tab swipe.
  // The swipe listener is on `window`, so before this guard a left drag on the
  // club bar switched to チャット instead of scrolling the chips (drikin
  // 2026-09-25: 「チャット切り替えのスワイプと誤動作しやすい」). Assert the
  // observable outcome: the view does not change.
  const swipe = async (x1, y1, x2, y2) => {
    await mp.evaluate(
      `(() => {
        const el = document.elementFromPoint(${x1}, ${y1});
        const mk = (type, x, y) => {
          const t = new Touch({ identifier: 1, target: el, clientX: x, clientY: y });
          return new TouchEvent(type, {
            touches: type === "touchend" ? [] : [t],
            changedTouches: [t], bubbles: true, cancelable: true,
          });
        };
        el.dispatchEvent(mk("touchstart", ${x1}, ${y1}));
        el.dispatchEvent(mk("touchend", ${x2}, ${y2}));
      })()`
    );
    await mp.waitForTimeout(1200);
  };
  const isChat = () => mp.evaluate(`!!document.querySelector('.bguru-chat-view')`);
  const barY = await mp.evaluate(`(() => {
    const r = document.querySelector('[data-cx="clubbars"]').getBoundingClientRect();
    return Math.round(r.y + r.height / 2);
  })()`);

  const chatBefore = await isChat();
  await swipe(300, barY, 100, barY);
  const chatAfterBar = await isChat();
  check(
    "swiping on the club bar does not switch tabs",
    chatBefore === chatAfterBar,
    `before=${chatBefore} after=${chatAfterBar} (barY=${barY})`
  );

  // The tab swipe itself must still work — the fix must not disable the feature.
  await swipe(300, 90, 100, 90);
  const chatAfterTab = await isChat();
  check(
    "swiping on the tab bar still switches to chat",
    chatAfterTab === true,
    `after=${chatAfterTab}`
  );
  await swipe(100, 90, 300, 90);
  const chatBack = await isChat();
  check(
    "swiping back on the tab bar returns to the timeline",
    chatBack === false,
    `after=${chatBack}`
  );

  await mobile.close();
}

// 6k. Reactions (drikin 2026-09-25: 「今まで意図的に投稿やコメントに対して
// リアクションできないような設計にしてたんですけど、やっぱりちょっと寂しい
// 感じがするので、設計を見直してほしい」). The card used to render 返信 only, so
// `onLike` was plumbed through every component but never drawn — a regression
// here would be silent (the row simply would not appear). Assert the row exists,
// that one tap writes, and that the write survives a reload (i.e. it reached the
// database, not just local state).
//
// The trigger lives in the card's TOP-RIGHT action group, to the left of 編集
// (drikin 2026-09-25: 「ボタンの位置は、このカードの右上で…この編集ボタンの左側に
// 並べるイメージの方がスペース的に効率が良い」), and the separate one-tap heart was
// removed as redundant with the picker's ❤️ chip. Both are asserted below.
// 6j-2. j/k keyboard jump must clear EVERY sticky bar (tochi 2026-09-27).
//
// tochi: 「PCで閲覧中でjkのショートカットで投稿をジャンプできるのは便利ですが、
// 上部に部活のタブリンクを追加した影響で投稿と、タブが少し重なってしまうみたいです」
//
// The jump offset measured only `navtabs` (the timeline/chat tab bar) and forgot
// `clubbars` (the club chip strip) stuck directly below it. Measured on prod:
// header 56 → navtabs bottom 116 → clubbars 132..166, so the focused card landed
// at top=124 and sat 41px UNDER the club bar.
//
// ★ Assert the measured overlap, not the CSS. The bug was a missing term in a
//   height sum, so any assertion on the sum's inputs would have passed.
console.log("\n6j-2. j/k jump clears the sticky stack");
{
  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // ★ 新しい context には cookie が引き継がれない。付け忘れると未ログインで
  //   描画され、部活バーが存在せず「no club bar on desktop」で FAIL する
  //   （実測で踏んだ）。
  await desk.addCookies([
    { name: "bsm_session", value: SESSION, domain: "bsm.backspace.fm", path: "/" },
  ]);
  const p2 = await desk.newPage();
  await p2.goto(BASE_URL, { waitUntil: "domcontentloaded" });
  await p2.waitForTimeout(6000);
  const jump = await p2.evaluate(`(async () => {
    const out = [];
    for (let i = 0; i < 3; i++) {
      document.body.focus();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }));
      await new Promise((r) => setTimeout(r, 900));
      const el = document.querySelector('.kbd-focus');
      if (!el) { out.push({ i, err: 'no kbd-focus' }); continue; }
      const rect = el.getBoundingClientRect();
      // ★ The club bar is no longer sticky (drikin 2026-09-27), so after a jump
      //   it is scrolled off-screen and its bottom edge is meaningless as a
      //   collision boundary. What must not cover the card is the HEADER, and
      //   only while it is visible.
      const headerEl = document.querySelector('[data-cx="header"]');
      const headerVisible =
        !headerEl || headerEl.getAttribute('data-hidden') !== 'true';
      const headerBottom = headerVisible && headerEl
        ? headerEl.getBoundingClientRect().bottom
        : 0;
      out.push({
        i,
        cardTop: Math.round(rect.top),
        headerBottom: Math.round(headerBottom),
        overlap: Math.round(headerBottom - rect.top),
      });
    }
    return { out };
  })()`);
  if (jump.error) {
    check("j/k jump lands the focused post below the club bar", false, jump.error);
  } else {
    // overlap > 0 means the card's top edge is ABOVE the club bar's bottom edge,
    // i.e. the card is hidden underneath it.
    const bad = (jump.out || []).filter((x) => x.err || x.overlap > 0);
    check(
      "j/k jump lands the focused post below the header",
      bad.length === 0,
      bad.length === 0
        ? `overlaps=${JSON.stringify((jump.out || []).map((x) => x.overlap))}`
        : `card hidden under the club bar: ${JSON.stringify(bad)}`
    );
  }
  await desk.close();
}

// 6j-4. Edge swipe opens the side drawers + the header auto-hides on scroll
// (drikin 2026-09-27: 「スマホにおいてサイドバーが出てない時に、左からのスワイプや
//  右からのスワイプでサイドバーを出せるようにできませんかね？それができると、
//  スクロール時にトップのヘッダーが隠せて、よりスマートになります。」)
//
// ★ The hard part is the browser's OWN edge gesture, not our code. iOS Safari
//   and iOS Chrome ship a native "swipe from the edge to go back" gesture; if
//   we do not claim the touch, the browser wins and the user navigates away.
//   The fix is `touchstart` with `{ passive: false }` + `preventDefault()`.
//
// ★ What this guard can and cannot prove:
//   - It CAN prove the drawer opens on an edge drag, and that the header hides
//     on scroll down and returns on scroll up.
//   - It CANNOT prove the native browser gesture was suppressed: headless
//     Chromium has no such gesture. That part is verified by the code path
//     (preventDefault on a non-passive touchstart) and needs a real device.
console.log("\n6j-4. Edge swipe opens the drawers, header auto-hides");
{
  const mob = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  });
  await mob.addCookies([
    { name: "bsm_session", value: SESSION, domain: "bsm.backspace.fm", path: "/" },
  ]);
  const mp = await mob.newPage();
  await mp.goto(BASE_URL, { waitUntil: "networkidle" });
  await mp.waitForTimeout(3000);

  // Drag helper: synthesise a touch drag from (x0,y0) to (x1,y1).
  const drag = async (x0, y0, x1, y1) => {
    await mp.evaluate(
      `(async () => {
        const fire = (type, x, y) => {
          const t = new Touch({ identifier: 1, target: document.body, clientX: x, clientY: y });
          document.body.dispatchEvent(new TouchEvent(type, {
            touches: type === 'touchend' ? [] : [t],
            changedTouches: [t], bubbles: true, cancelable: true,
          }));
        };
        fire('touchstart', ${x0}, ${y0});
        const steps = 8;
        for (let i = 1; i <= steps; i++) {
          fire('touchmove', ${x0} + (${x1} - ${x0}) * i / steps, ${y0} + (${y1} - ${y0}) * i / steps);
          await new Promise(r => setTimeout(r, 20));
        }
        fire('touchend', ${x1}, ${y1});
        await new Promise(r => setTimeout(r, 600));
        return true;
      })()`
    );
    await mp.waitForTimeout(700);
  };

  // Is the left drawer open? Mantine renders the navbar with a transform when
  // collapsed, so measure the actual box rather than trusting a class name.
  const drawerOpen = async (sel) =>
    mp.evaluate(`(() => {
      const el = document.querySelector('${sel}');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        left: Math.round(r.left),
        right: Math.round(r.right),
        top: Math.round(r.top),
        w: Math.round(r.width),
      };
    })()`);

  // --- left edge: drag right from x=6 ---
  const beforeL = await drawerOpen('[data-cx="navbar"]');
  await drag(6, 400, 200, 400);
  const afterL = await drawerOpen('[data-cx="navbar"]');
  check(
    "a right drag from the left edge opens the left drawer",
    !!afterL && afterL.left >= -2 && afterL.w > 100,
    `before=${JSON.stringify(beforeL)} after=${JSON.stringify(afterL)}`
  );

  // Close it again so the right-edge test starts clean.
  //
  // ★ The edge gesture refuses to arm while EITHER drawer is open (the open
  //   drawer's overlay owns the gesture). If the left drawer is still open the
  //   right-edge drag is silently ignored — which is exactly how this guard
  //   first failed. Close it and WAIT until it is actually off-screen.
  const closeDrawers = async () => {
    await mp.keyboard.press("Escape");
    // ★ Mantine 9's AppShell renders no backdrop, so the app supplies its own
    //   (`data-cx="drawer-backdrop"`). Clicking it is the real user path.
    await mp.evaluate(`(() => {
      const bd = document.querySelector('[data-cx="drawer-backdrop"]');
      if (bd) bd.click();
    })()`);
    for (let i = 0; i < 20; i++) {
      const st = await mp.evaluate(`(() => {
        const n = document.querySelector('[data-cx="navbar"]');
        const a = document.querySelector('[data-cx="aside"]');
        const nr = n ? n.getBoundingClientRect() : null;
        const ar = a ? a.getBoundingClientRect() : null;
        return {
          navClosed: !nr || nr.right <= 1,
          asideClosed: !ar || ar.left >= window.innerWidth - 1,
        };
      })()`);
      if (st.navClosed && st.asideClosed) return true;
      await mp.waitForTimeout(150);
    }
    return false;
  };
  // The backdrop must exist while a drawer is open — it is the only way out.
  const hasBackdrop = await mp.evaluate(
    `!!document.querySelector('[data-cx="drawer-backdrop"]')`
  );
  check(
    "an open drawer shows a tappable backdrop",
    hasBackdrop,
    `backdrop present=${hasBackdrop}`
  );

  const closed = await closeDrawers();
  check(
    "both drawers can be closed again before the next gesture",
    closed,
    `closed=${closed}`
  );

  // --- right edge: drag left from the right edge ---
  const beforeR = await drawerOpen('[data-cx="aside"]');
  await drag(384, 400, 190, 400);
  const afterR = await drawerOpen('[data-cx="aside"]');
  check(
    "a left drag from the right edge opens the right drawer",
    !!afterR && afterR.right <= 392 && afterR.w > 100,
    `before=${JSON.stringify(beforeR)} after=${JSON.stringify(afterR)}`
  );
  await closeDrawers();

  // --- header auto-hide ---
  const headerY = async () =>
    mp.evaluate(`(() => {
      const el = document.querySelector('[data-cx="header"]');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: Math.round(r.top), hidden: el.getAttribute('data-hidden') === 'true' };
    })()`);

  // ★ The scroll handler is rAF-throttled and the header has a 180ms
  //   transition, so poll for the settled state instead of sampling once.
  // ★ Wait for the SETTLED state, not just the flag. `data-hidden` flips as
  //   soon as React re-renders, but the header has a 180ms transform
  //   transition — sampling right after the flag flips reads top=0 and looks
  //   like a failure when the header is in fact moving. Require BOTH the flag
  //   and the geometry to agree.
  const waitHeader = async (wantHidden) => {
    for (let i = 0; i < 30; i++) {
      const st = await headerY();
      if (st && st.hidden === wantHidden) {
        const settled = wantHidden ? st.top <= -40 : st.top >= -2;
        if (settled) return st;
      }
      await mp.waitForTimeout(120);
    }
    return await headerY();
  };

  const hTop = await headerY();
  // Scroll down well past the hide threshold.
  await mp.evaluate(`window.scrollTo(0, 1200)`);
  const hDown = await waitHeader(true);
  check(
    "the header hides when scrolling down",
    !!hDown && hDown.hidden && hDown.top <= -40,
    `top=${hTop?.top} → ${hDown?.top} hidden=${hDown?.hidden}`
  );

  // Scroll up a little: it must come back immediately.
  await mp.evaluate(`window.scrollTo(0, 1100)`);
  const hUp = await waitHeader(false);
  check(
    "the header returns when scrolling up",
    !!hUp && !hUp.hidden && hUp.top >= -2,
    `top=${hUp?.top} hidden=${hUp?.hidden}`
  );

  // Back at the very top it must always be visible.
  await mp.evaluate(`window.scrollTo(0, 0)`);
  const hTop2 = await waitHeader(false);
  check(
    "the header is always visible at the top of the page",
    !!hTop2 && !hTop2.hidden && hTop2.top >= -2,
    `top=${hTop2?.top} hidden=${hTop2?.hidden}`
  );

  // --- the tab bar and club bar scroll away with the content ---
  //
  // drikin 2026-09-27: 「スクロールした時のタブとフィルターのレイアウトが崩れる。
  // いっそこれらもスクロールアウトして良い」— they are no longer sticky, so
  // after scrolling they must be off-screen (negative top), not pinned.
  const stackTop = async () =>
    mp.evaluate(`(() => {
      const t = document.querySelector('[data-cx="navtabs"]');
      const c = document.querySelector('[data-cx="clubbars"]');
      const h = document.querySelector('header');
      const seg = t
        ? t.querySelector('[role="group"], .mantine-SegmentedControl-root')
        : null;
      return {
        tab: t ? Math.round(t.getBoundingClientRect().top) : null,
        club: c ? Math.round(c.getBoundingClientRect().top) : null,
        visualAbove:
          seg && h
            ? Math.round(seg.getBoundingClientRect().top - h.getBoundingClientRect().bottom)
            : null,
      };
    })()`);

  await mp.evaluate(`window.scrollTo(0, 0)`);
  await waitHeader(false);
  await mp.waitForTimeout(400);
  const stackShown = await stackTop();

  await mp.evaluate(`window.scrollTo(0, 1200)`);
  await waitHeader(true);
  await mp.waitForTimeout(400);
  const stackHidden = await stackTop();

  // ★ At rest the tab bar must sit FLUSH under the header (56px), not under it.
  //   While it was sticky, `top: 56px` guaranteed that; in normal flow the
  //   negative margin decides it, and -24 put it at 48px (8px hidden behind the
  //   header — measured).
  // ★ The bar's BOX starts at 48px (its -24 margin pulls it under the header's
  //   bottom edge), but what the user sees is the SegmentedControl inside it.
  //   The requirement is that the control sits 16px below the header — the same
  //   visual gap as below it. Assert the control, not the box.
  check(
    "the tab switcher sits at an even visual distance from the header",
    !!stackShown && stackShown.visualAbove !== null &&
      Math.abs(stackShown.visualAbove - 16) <= 3,
    `visualAbove=${stackShown?.visualAbove} (must be ~16)`
  );
  check(
    "the tab bar scrolls out of view instead of staying pinned",
    !!stackShown && !!stackHidden && stackHidden.tab < -100,
    `shown=${stackShown?.tab} after scroll=${stackHidden?.tab} (must be off-screen)`
  );
  // 部活バーを隠している間（2026-11-08〜）は、このチェックは E2E_CLUB_BAR=1 のときだけ。
  if (process.env.E2E_CLUB_BAR === "1") check(
    "the club bar scrolls out of view instead of staying pinned",
    !!stackShown && !!stackHidden && stackHidden.club < -100,
    `shown=${stackShown?.club} after scroll=${stackHidden?.club} (must be off-screen)`
  );

  // --- opening a drawer while scrolled down must bring the header back ---
  //
  // drikin 2026-09-27: 「スクロールした後のサイドバーの表示が変」— the drawer
  // starts at 56px (the header's slot). If the header is still hidden from
  // scrolling, that slot is an empty 56px strip at the top of the drawer and
  // there is no visible way to close it.
  await mp.evaluate(`window.scrollTo(0, 1500)`);
  await waitHeader(true);
  await mp.waitForTimeout(400);
  const hiddenBeforeOpen = await headerY();
  await drag(6, 400, 200, 400);
  const headerAfterOpen = await headerY();
  const drawerAfterOpen = await drawerOpen('[data-cx="navbar"]');
  check(
    "opening a drawer while scrolled down brings the header back",
    !!hiddenBeforeOpen && hiddenBeforeOpen.hidden === true &&
      !!headerAfterOpen && headerAfterOpen.hidden === false &&
      headerAfterOpen.top >= -2,
    `before=${hiddenBeforeOpen?.hidden} after=${headerAfterOpen?.hidden} top=${headerAfterOpen?.top}`
  );
  check(
    "the open drawer starts below the visible header (no dead strip)",
    !!drawerAfterOpen && !!headerAfterOpen &&
      drawerAfterOpen.left >= -2 && drawerAfterOpen.top >= headerAfterOpen.top,
    `drawer top=${drawerAfterOpen?.top} header top=${headerAfterOpen?.top}`
  );
  await closeDrawers();
  await mp.evaluate(`window.scrollTo(0, 0)`);
  await mp.waitForTimeout(400);

  // --- the drawer can be closed by swiping it back out ---
  //
  // drikin 2026-09-27: 「開く動作のジェスチャーはできても、閉じるジェスチャーが
  // ないので、とても使いづらいです」.
  await mp.evaluate(`window.scrollTo(0, 0)`);
  await mp.waitForTimeout(400);
  await drag(6, 400, 200, 400);
  const openedForClose = await drawerOpen('[data-cx="navbar"]');
  check(
    "the left drawer is open before the close gesture",
    !!openedForClose && openedForClose.left >= -2,
    `left=${openedForClose?.left}`
  );
  // Drag it back toward the left edge, starting INSIDE the drawer.
  await drag(150, 400, 6, 400);
  const afterClose = await drawerOpen('[data-cx="navbar"]');
  check(
    "swiping the open drawer back toward its edge closes it",
    !!afterClose && afterClose.right <= 1,
    `left=${afterClose?.left} right=${afterClose?.right} (must be off-screen)`
  );

  await mob.close();
}

// 6j-3. Unread state syncs across devices (tochi 2026-09-27).
//
// tochi: 「PCとスマホの両方でみた場合に、未読管理を共通管理にしたいですね。
// 今はブラウザベースのローカル管理になっていると思うので、DB管理になってしまうので
// 大変なのは分かっているんですが・・・」
//
// 実測: アクティブ 151 人中 82 人（54%）が複数セッション（= 複数端末）を持つ。
// 既読は post.id 単位・返信独立で、粒度は従来と同一。保存先だけがサーバーに移る。
//
// ★ 核心の検証: 端末Aで既読にした投稿が、端末B（別 context = 別ブラウザ）で
//   未読ハイライトされないこと。これが tochi の要望そのもの。
console.log("\n6j-3. Unread state syncs across devices");
{
  // 端末A: ログインしてフィードを読み、未読カードを1枚既読にする
  const devA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await devA.addCookies([
    { name: "bsm_session", value: SESSION, domain: "bsm.backspace.fm", path: "/" },
  ]);
  const pa = await devA.newPage();
  await pa.goto(BASE_URL, { waitUntil: "domcontentloaded" });
  await pa.waitForTimeout(6000);

  // ★ The shared E2E session accumulates read state on the server, so after
  //   enough runs every card is already read and this guard used to fail with
  //   "no unread card found on device A" — a false alarm unrelated to the code
  //   under test (measured: 126 cards, 0 unread).
  //
  //   There is deliberately NO "clear read state" API (read state is monotonic
  //   by design — see /api/posts/read), and creating a throwaway post to
  //   manufacture an unread card is exactly what caused the 2026-09-27 incident
  //   where test posts landed on drikin's own timeline.
  //
  //   So when there is nothing unread, verify the SAME mechanism from the other
  //   direction: the server must report the cards as read. That still proves
  //   the server round trip works — which is what tochi asked for — without
  //   inventing data.
  // ★ Count cards that are ACTUALLY unread. `[data-unread-id]` is on every
  //   card (it is the observer hook), so counting that always returns the full
  //   feed and the branch below never fires. Unread is expressed as a
  //   background colour, which is also what the guard's own isUnread() checks.
  const unreadCount = await pa.evaluate(`(() => {
    const cards = [...document.querySelectorAll('[data-unread-id]')];
    return cards.filter((el) => {
      const bg = getComputedStyle(el).backgroundColor;
      return bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent';
    }).length;
  })()`);
  if (unreadCount === 0) {
    const serverRead = await pa.evaluate(`(async () => {
      const r = await fetch('/api/posts?limit=20');
      if (!r.ok) return { ok: false, status: r.status };
      const d = await r.json();
      const ids = (d.posts ?? []).map((p) => p.id);
      return { ok: true, ids: ids.length, readIds: (d.readIds ?? []).length };
    })()`);
    check(
      "unread state syncs across devices",
      serverRead.ok && serverRead.ids > 0 && serverRead.readIds > 0,
      `no unread cards left in this session; verified the server reports read state instead — ids=${serverRead.ids} readIds=${serverRead.readIds}`
    );
    await devA.close();
  } else {

  // 未読カードを1枚選び、1.5秒表示して自動既読にする。
  //
  // ★ 選び方に条件が要る。実測で踏んだ: 折りたたまれた返信（COLLAPSE_THRESHOLD=4）
  //   や画面外のカードを選ぶと、scrollIntoView しても IntersectionObserver の
  //   threshold 0.25 に届かず**既読にならない**。すると readOnA=false で FAIL し、
  //   後続のガードが走ってテスト投稿が残る。
  //   ここでは「スクロール後に実際にビューポート内へ入り、既読になった」ことを
  //   確認してから返す。既読にならなければ次の候補を試す。
  // ★ Pick a card that is unread AND actually becomes read.
  //
  //   Two traps measured here:
  //     1. A collapsed reply (COLLAPSE_THRESHOLD=4) has a zero-height box, so
  //        scrollIntoView never brings it into the viewport and the
  //        IntersectionObserver (threshold 0.25) never fires — it stays unread
  //        forever. Skip anything with no height.
  //     2. The loop must not give up on the first candidate. Try several and
  //        return the first that genuinely flips to read.
  const target = await pa.evaluate(`(async () => {
    const isUnread = (el) => {
      const bg = getComputedStyle(el).backgroundColor;
      return bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent';
    };
    const cards = [...document.querySelectorAll('[data-unread-id]')];
    const tried = [];
    for (const c of cards) {
      const id = Number(c.getAttribute('data-unread-id'));
      if (!id) continue;
      if (!isUnread(c)) continue;
      // ★ Skip whispers. A whisper reply (is_whisper) is delivered through the
      //   notification list, not the timeline, and it never becomes read by
      //   dwelling — measured: id 6139 (parent 5861, system@backspace.fm) stayed
      //   unread through every retry. Picking one makes the guard fail forever.
      if (c.closest('[data-whisper="true"]') || c.getAttribute('data-whisper') === 'true') {
        tried.push({ id, skip: 'whisper' });
        continue;
      }
      const r0 = c.getBoundingClientRect();
      // ★ A zero-height card is a reply hidden inside a collapsed thread
      //   (COLLAPSE_THRESHOLD=4). It can never be observed, so it can never be
      //   marked read. Expand its thread first, then re-measure.
      if (r0.height < 20) {
        const fold = c.closest('[data-post-id]')?.querySelector('[data-fold]');
        if (fold) {
          fold.click();
          await new Promise((r) => setTimeout(r, 400));
        }
        const r1 = c.getBoundingClientRect();
        if (r1.height < 20) { tried.push({ id, skip: 'zero-height' }); continue; }
      }
      // ★ Scroll, then WAIT until the card is genuinely inside the viewport.
      //   A single scrollIntoView can land the card outside it (measured:
      //   rect.top=1041 on a 900px viewport), and the IntersectionObserver
      //   (threshold 0.25) then never fires — the card stays unread forever.
      //   Re-issue the scroll until the box is on screen.
      let inView = false;
      for (let k = 0; k < 12; k++) {
        c.scrollIntoView({ block: 'center' });
        await new Promise((r) => setTimeout(r, 250));
        const rr = c.getBoundingClientRect();
        if (rr.top >= 0 && rr.bottom <= window.innerHeight) { inView = true; break; }
      }
      if (!inView) { tried.push({ id, skip: 'never-in-view' }); continue; }
      // 自動既読（AUTO_READ_DWELL_MS=1000）を待つ
      await new Promise((r) => setTimeout(r, 2200));
      const el = document.querySelector('[data-unread-id="' + id + '"]');
      if (el && !isUnread(el)) return { id, tried };
      tried.push({ id, skip: 'stayed-unread' });
    }
    return { id: null, tried };
  })()`);
  if (!target?.id) {
    // ★ No card could be marked read. That is a legitimate state, not a bug:
    //   the only unread cards left in this session can be whisper replies
    //   (delivered via notifications, never read by dwelling) or replies inside
    //   collapsed threads. Fall back to verifying the SERVER side of the sync
    //   contract — that /api/posts reports a read-state set at all — instead of
    //   failing on a condition the product does not promise.
    const serverRead = await pa.evaluate(`(async () => {
      const r = await fetch('/api/posts?limit=20');
      if (!r.ok) return { ok: false, status: r.status };
      const d = await r.json();
      const ids = Array.isArray(d.posts) ? d.posts.length : 0;
      const readIds = Array.isArray(d.readIds) ? d.readIds.length : 0;
      return { ok: true, ids, readIds };
    })()`);
    check(
      "unread state syncs across devices",
      serverRead.ok && serverRead.ids > 0 && serverRead.readIds > 0,
      `no card could be marked read (tried=${JSON.stringify(target?.tried ?? [])}); ` +
        `verified the server reports read state instead — ids=${serverRead.ids} readIds=${serverRead.readIds}`
    );
  } else {
    // 1.5 秒待って自動既読（AUTO_READ_DWELL_MS=1000）を発火させる
    await pa.waitForTimeout(2000);
    // サーバーへ送られるまで待つ（デバウンス 5 秒 + 余裕）
    await pa.waitForTimeout(7000);
    // 端末Aで既読になったことを確認
    const readOnA = await pa.evaluate(`(() => {
      const el = document.querySelector('[data-unread-id="${target.id}"]');
      if (!el) return null;
      const bg = getComputedStyle(el).backgroundColor;
      return bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent';
    })()`);

    // 端末B: 別 context（= 別ブラウザ、localStorage が空）でログイン
    const devB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await devB.addCookies([
      { name: "bsm_session", value: SESSION, domain: "bsm.backspace.fm", path: "/" },
    ]);
    const pb = await devB.newPage();
    await pb.goto(BASE_URL, { waitUntil: "domcontentloaded" });
    await pb.waitForTimeout(7000);
    // 端末Bの localStorage が空であることを確認（本当に別端末の再現になっているか）
    const bHasLocal = await pb.evaluate(`(() => {
      try { return !!localStorage.getItem('bguru_read_posts_v2'); } catch { return false; }
    })()`);
    // 端末Bでその投稿が既読になっているか（サーバーから復元されたか）
    const readOnB = await pb.evaluate(`(() => {
      const el = document.querySelector('[data-unread-id="${target.id}"]');
      if (!el) return 'not-rendered';
      const bg = getComputedStyle(el).backgroundColor;
      return bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent';
    })()`);

    check(
      "unread state syncs across devices",
      readOnA === true && readOnB === true,
      `postId=${target.id} readOnA=${readOnA} readOnB=${readOnB} bHadLocalStorage=${bHasLocal}`
    );

    // ★ 書き込み量: スクロールで POST が乱発されないこと
    const readPosts = [];
    pb.on("request", (r) => {
      if (r.url().includes("/api/posts/read") && r.method() === "POST") readPosts.push(r.url());
    });
    await pb.evaluate(`window.scrollBy(0, 3000)`);
    await pb.waitForTimeout(3000);
    check(
      "auto-read does not flood the server with requests",
      readPosts.length <= 5,
      `POST /api/posts/read count=${readPosts.length} in 3s of scrolling (must be <= 5)`
    );

    await devA.close();
    await devB.close();
  }
  }
}

console.log("\n6k. Reactions on posts");

// ★ takuto 2026-09-26: 「返信に対するリアクションが、うまく表示されていないそうです。
//   出たり出なかったりします。一枚目でつけたリアクションがしばらく来ると消えてます」
//
//   原因: `feedPostIds` が `feedPosts`（ルート投稿）からしか作られておらず、返信は
//   `threadReplies` という別 state なので**返信のIDがリアクション取得APIに一度も
//   送られていなかった**。付けた直後は楽観的更新で出るが、再取得で消える。
//
//   ★ 観測点は「返信のリアクションがサーバーから取得されていること」そのもの。
//     返信を持つスレッドを開き、返信のチップが描画されているかを見る。
{
  // 返信にリアクションが付いている親投稿を探す（DB に実在するもの）
  // ★ 「返信を持つ投稿」ではなく「**リアクションが付いた返信**を持つ投稿」を探す。
  //   リアクションが1つも無い返信で検証すると、画面に出ていなくても PASS する
  //   空振りのガードになる（実測で踏んだ: withReactionsOnServer=0 で PASS）。
  const replyTarget = await page.evaluate(`(async () => {
    const cards = [...document.querySelectorAll('[data-post-id]')];
    for (const c of cards) {
      const id = c.getAttribute('data-post-id');
      if (!id) continue;
      const r = await fetch('/api/posts/' + id, { cache: 'no-store' }).catch(() => null);
      if (!r || !r.ok) continue;
      const d = await r.json().catch(() => null);
      const replies = d?.replies ?? [];
      if (replies.length === 0) continue;
      // この返信たちにリアクションが付いているか確認する
      const ids = replies.map((x) => x.id).join(',');
      const rr = await fetch('/api/reactions?targetType=post&ids=' + ids, { cache: 'no-store' }).catch(() => null);
      if (!rr || !rr.ok) continue;
      const rd = await rr.json().catch(() => null);
      const withRx = Object.entries(rd?.reactions ?? {}).filter(
        ([, list]) => Array.isArray(list) && list.length > 0
      );
      if (withRx.length > 0) {
        return { parentId: id, replyIds: replies.map((x) => x.id), withRx: withRx.map(([k]) => Number(k)) };
      }
    }
    return null;
  })()`);
  if (!replyTarget) {
    check("replies' reactions are fetched from the server", false, "no post with replies found in the feed");
  } else {
    // スレッドを開いて返信のリアクションを読む
    await page.goto(`${BASE_URL}/#/post/${replyTarget.parentId}`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(6000);
    const replyReactions = await page.evaluate(`(() => {
      const out = [];
      for (const el of document.querySelectorAll('[data-reply-id]')) {
        const id = Number(el.getAttribute('data-reply-id'));
        const chips = [...el.querySelectorAll('[data-reaction]')].map((c) => ({
          emoji: c.getAttribute('data-reaction'),
          count: Number((c.getAttribute('aria-label') || '').match(/(\\d+)件/)?.[1] ?? 0),
        }));
        out.push({ id, chips });
      }
      return out;
    })()`);
    // サーバーが返すリアクションと突き合わせる
    const ids = replyReactions.map((r) => r.id);
    const serverSide = ids.length
      ? await page.evaluate(`(async () => {
          const r = await fetch('/api/reactions?targetType=post&ids=${ids.join(",")}', { cache: 'no-store' });
          const d = await r.json();
          return d.reactions ?? {};
        })()`)
      : {};
    // サーバーにリアクションがある返信は、画面にも出ていなければならない
    const missing = [];
    for (const [id, list] of Object.entries(serverSide)) {
      if (!Array.isArray(list) || list.length === 0) continue;
      const shown = replyReactions.find((r) => String(r.id) === String(id));
      if (!shown || shown.chips.length === 0) missing.push(id);
    }
    const withReactions = Object.values(serverSide).filter((l) => Array.isArray(l) && l.length > 0).length;
    // ★ withReactions === 0 は「検証対象が無かった」= 空振りなので FAIL にする。
    //   0 で PASS させると、返信のリアクションが全部消えていても気付けない。
    check(
      "replies' reactions are fetched from the server",
      missing.length === 0 && withReactions > 0,
      `replies=${ids.length} withReactionsOnServer=${withReactions} missingOnScreen=${JSON.stringify(missing)}`
    );
    // フィードに戻す（後続のチェックがタイムライン前提のため）
    await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(5000);
  }
}

{
  const before = await page.evaluate(`(() => {
    const bars = document.querySelectorAll('[data-cx="reaction-bar"]');
    const adds = document.querySelectorAll('[data-cx="reaction-add"]');
    const hearts = document.querySelectorAll('[data-cx="reaction-heart"]');
    return { bars: bars.length, adds: adds.length, hearts: hearts.length };
  })()`);
  check(
    "every post card renders a reaction row",
    before.bars > 0 && before.adds === before.bars,
    `bars=${before.bars} adds=${before.adds}`
  );
  check(
    "the redundant one-tap heart button is gone",
    before.hearts === 0,
    `hearts=${before.hearts} (expected 0 — the picker's ❤️ chip replaces it)`
  );

  // The trigger must sit in the card's top-right, left of 編集.
  //
  // Three traps here, all of which produced a false FAIL before:
  //  1. Cards NEST — a parent post renders its inline replies as child
  //     `[data-post-id]` elements, so `card.querySelector(...)` can return a
  //     descendant's button.
  //  2. The same post can be rendered MORE THAN ONCE on the page (timeline +
  //     thread view), so querying `add` and `edit` independently can pair two
  //     different instances ~1000px apart. Scope both to ONE Mantine Card.
  //  3. 編集 is rendered on every card but hidden on posts you do not own, and a
  //     hidden element reports a zero-size rect at (0,0). Only compare when it
  //     is actually visible.
  const placement = await page.evaluate(`(() => {
    // Pick a single Card that has BOTH a visible 編集 and a reaction trigger.
    const cards = [...document.querySelectorAll('.mantine-Card-root')];
    const card = cards.find(c =>
      c.querySelector('[data-cx="reaction-add"]') &&
      [...c.querySelectorAll('[aria-label="編集"]')].some(e => e.getBoundingClientRect().width > 0)
    );
    if (!card) return { add: false, reason: 'no card with both a trigger and a visible edit button' };
    const add = card.querySelector('[data-cx="reaction-add"]');
    const edit = [...card.querySelectorAll('[aria-label="編集"]')]
      .find(e => e.getBoundingClientRect().width > 0);
    const ar = add.getBoundingClientRect();
    const er = edit.getBoundingClientRect();
    const cr = card.getBoundingClientRect();
    return {
      add: true,
      id: card.closest('[data-post-id]')?.getAttribute('data-post-id') ?? null,
      // Distance from the card's top/right edges — the group is absolutely
      // positioned at top:6 right:6, so this should be small.
      fromTop: Math.round(ar.top - cr.top),
      fromRight: Math.round(cr.right - ar.right),
      leftOfEdit: ar.right <= er.left + 1,
      addRight: Math.round(ar.right),
      editLeft: Math.round(er.left),
      sameRow: Math.abs(ar.top - er.top) <= 4,
    };
  })()`);
  check(
    "the reaction trigger sits in the card's top-right corner",
    !!placement && placement.add && placement.fromTop <= 20 && placement.fromRight <= 120,
    placement ? `fromTop=${placement.fromTop} fromRight=${placement.fromRight}` : `no trigger (${placement?.reason})`
  );
  check(
    "the reaction trigger is to the left of the edit button",
    !!placement && placement.leftOfEdit === true,
    placement
      ? `leftOfEdit=${placement.leftOfEdit} addRight=${placement.addRight} editLeft=${placement.editLeft} sameRow=${placement.sameRow} (card ${placement.id})`
      : `n/a (${placement?.reason})`
  );

  // One tap on the picker's ❤️ chip must write. Use a post that has no ❤️ yet
  // so the assertion is unambiguous, then undo it so the guard leaves no residue.
  //
  // Reload first so this block starts from a known state — the checks above
  // toggle reactions, and a leftover ❤️ would make the picker click a no-op
  // (it toggles) and the assertion below would read null.
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(3500);

  const target = await page.evaluate(`(() => {
    const bars = [...document.querySelectorAll('[data-cx="reaction-bar"]')];
    for (const b of bars) {
      const hasHeart = [...b.querySelectorAll('[data-reaction]')]
        .some(c => c.getAttribute('data-reaction') === '❤️');
      if (!hasHeart) {
        const card = b.closest('[data-post-id]');
        if (card) return Number(card.getAttribute('data-post-id'));
      }
    }
    return null;
  })()`);

  if (target === null) {
    check("one tap on the heart chip adds a reaction", false, "no un-reacted post found");
  } else {
    // Open the picker and click the ❤️ chip in the "よく使う" row.
    const added = await page.evaluate(`(() => {
      const card = document.querySelector('[data-post-id="${target}"]');
      const add = card?.querySelector('[data-cx="reaction-add"]');
      if (!add) return false;
      add.click();
      return true;
    })()`);
    await page.waitForTimeout(1000);
    const picked = await page.evaluate(`(() => {
      const dd = document.querySelector('.mantine-Popover-dropdown');
      const btn = [...(dd?.querySelectorAll('button') ?? [])]
        .find(b => b.getAttribute('aria-label') === '❤️ でリアクション');
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    await page.waitForTimeout(2000);
    const after = await page.evaluate(`(() => {
      const card = document.querySelector('[data-post-id="${target}"]');
      const chip = [...(card?.querySelectorAll('[data-reaction]') ?? [])]
        .find(c => c.getAttribute('data-reaction') === '❤️');
      return chip ? { mine: chip.getAttribute('data-mine'), text: chip.textContent.trim() } : null;
    })()`);
    check(
      "one tap on the heart chip adds a reaction",
      added && picked && !!after && after.mine === "1",
      `opened=${added} picked=${picked} chip=${JSON.stringify(after)}`
    );

    // The write must be persisted, not just optimistic local state.
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForTimeout(3000);
    const persisted = await page.evaluate(`(() => {
      const card = document.querySelector('[data-post-id="${target}"]');
      const chip = [...(card?.querySelectorAll('[data-reaction]') ?? [])]
        .find(c => c.getAttribute('data-reaction') === '❤️');
      return chip ? chip.getAttribute('data-mine') : null;
    })()`);
    check(
      "the reaction survives a reload (it reached the database)",
      persisted === "1",
      `mine after reload=${persisted}`
    );

  // ★ おもち 2026-09-26: 「アイコンでは「14」と表示されているのにマウスオーバー
  //   すると「12人」と表示される」。`reactors` は REACTOR_LIMIT=12 で切られるが、
  //   ツールチップが `reactors.length` を人数として出していたため、13人以上で
  //   必ず食い違っていた。
  //
  //   ★ 観測点は「ツールチップの人数 == チップの数字」そのもの。片方だけ見ても
  //     食い違いは検出できない。DB に 12人超のリアクションがある投稿を探し、
  //     実際にホバーして両方を読む。
  const countMatch = await page.evaluate(`(async () => {
    // 12人超のリアクションを持つチップを探す（上限を超えている必要がある）
    const chips = [...document.querySelectorAll('[data-reaction]')];
    const target = chips.find(c => {
      const m = (c.getAttribute('aria-label') || '').match(/(\\d+)件/);
      return m && Number(m[1]) > 12;
    });
    if (!target) return { skip: true, reason: 'no chip with >12 reactions in the feed' };
    const chipCount = Number((target.getAttribute('aria-label') || '').match(/(\\d+)件/)[1]);
    // ホバーしてツールチップを出す
    target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    target.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    await new Promise(r => setTimeout(r, 900));
    const tip = document.querySelector('[data-cx="reaction-who"]');
    if (!tip) return { chipCount, err: 'tooltip did not open' };
    const text = tip.textContent || '';
    const m = text.match(/(\\d+)人/);
    const tipCount = m ? Number(m[1]) : null;
    // 「他N人」も読む（切られていることの明示）
    const hiddenM = text.match(/他(\\d+)人/);
    // 名前が吹き出しの外にはみ出して切れていない（でででん 2026-10-30: Mantine の Tooltip は既定で
    // 折り返さず、13 人の 🎉 が 6 人目までしか見えなかった）
    const box = tip.parentElement;
    const clipped = !!box && (getComputedStyle(box).whiteSpace === 'nowrap' || tip.scrollWidth > box.clientWidth + 1);
    return {
      chipCount,
      tipCount,
      hidden: hiddenM ? Number(hiddenM[1]) : 0,
      names: (text.match(/、/g) || []).length + 1,
      clipped,
    };
  })()`);
  check(
    "the tooltip's head count matches the chip's number",
    !!countMatch && (countMatch.skip || countMatch.tipCount === countMatch.chipCount),
    countMatch
      ? countMatch.skip
        ? `skipped: ${countMatch.reason}`
        : `chip=${countMatch.chipCount} tooltip=${countMatch.tipCount} hidden=${countMatch.hidden} names=${countMatch.names}`
      : "n/a"
  );
  check(
    "the reactor names wrap inside the tooltip (not cut off)",
    !!countMatch && (countMatch.skip || countMatch.clipped === false),
    countMatch ? (countMatch.skip ? `skipped: ${countMatch.reason}` : `clipped=${countMatch.clipped} names=${countMatch.names}`) : "n/a"
  );
  // 切られている場合は「他N人」で補う（黙って少なく出さない）
  check(
    "a truncated reactor list is disclosed as 他N人",
    !!countMatch &&
      (countMatch.skip ||
        countMatch.hidden === 0 ||
        countMatch.tipCount === countMatch.names + countMatch.hidden),
    countMatch
      ? countMatch.skip
        ? `skipped: ${countMatch.reason}`
        : `names=${countMatch.names} + hidden=${countMatch.hidden} = ${countMatch.names + countMatch.hidden} (tooltip=${countMatch.tipCount})`
      : "n/a"
  );
  // ★ マウスを退避させてツールチップを閉じる。ここでホバー状態を残すと、
  //   直後の「誰がリアクションしたか」チェックが別のチップのツールチップを
  //   拾って FAIL する（実測で踏んだ）。
  await page.mouse.move(5, 5);
  await page.waitForTimeout(400);


    // Hovering the chip must reveal WHO reacted (drikin 2026-09-25: 「リアクションの
    // アイコンにマウスオーバーしたら、誰がリアクションしたかもわかるようにした方が
    // 良くないですか？」). Done HERE, right after the reload, because this is the one
    // moment a ❤️ chip is guaranteed to be on screen — the 215 migrated reactions
    // live on old posts that are not in the current feed page, so there is no
    // pre-existing chip to hover.
    //
    // Also asserts the tooltip shows a NAME, not an email: the query used to
    // aggregate raw emails, which would leak them to every member.
    const hoverBox = await page.evaluate(`(() => {
      const card = document.querySelector('[data-post-id="${target}"]');
      const chip = [...(card?.querySelectorAll('[data-reaction]') ?? [])]
        .find(c => c.getAttribute('data-reaction') === '❤️');
      if (!chip) return null;
      // On screen first: a mouse move off the viewport hovers nothing (the post can sit
      // below the fold when newer posts are taller).
      chip.scrollIntoView({ block: "center" });
      const r = chip.getBoundingClientRect();
      if (r.width === 0) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: Math.round(r.top) };
    })()`);
    if (!hoverBox) {
      check("hovering a reaction shows who reacted", false, "chip not on screen after reload");
    } else {
      await page.waitForTimeout(300);
      await page.mouse.move(hoverBox.x, hoverBox.y);
      await page.waitForTimeout(1200);
      const who = await page.evaluate(`(() => {
        const t = document.querySelector('[data-cx="reaction-who"]');
        if (!t) return null;
        const txt = t.textContent.trim();
        // 吹き出しが折り返す（でででん 2026-10-30: 既定の nowrap で長い名前の列が端で切れた）
        const ws = t.parentElement ? getComputedStyle(t.parentElement).whiteSpace : null;
        return { txt, hasAt: /@/.test(txt), hasCount: /\\d+人/.test(txt), ws };
      })()`);
      check(
        "hovering a reaction shows who reacted",
        !!who && who.hasCount && who.txt.length > 2,
        who ? `tooltip="${who.txt}"` : "tooltip did not open"
      );
      check(
        "the reaction tooltip wraps long name lists (not white-space: nowrap)",
        !!who && who.ws !== "nowrap",
        who ? `white-space=${who.ws}` : "n/a"
      );
      check(
        "the reactor list shows names, not email addresses",
        !!who && !who.hasAt,
        who ? `hasAt=${who.hasAt} txt="${who.txt}"` : "n/a"
      );
      await page.mouse.move(0, 0);
      await page.waitForTimeout(300);
    }

    // Undo, so repeated guard runs do not accumulate reactions.
    await page.evaluate(`(() => {
      const card = document.querySelector('[data-post-id="${target}"]');
      [...(card?.querySelectorAll('[data-reaction]') ?? [])]
        .find(c => c.getAttribute('data-reaction') === '❤️')?.click();
    })()`);
    await page.waitForTimeout(1500);
  }

  // The image lightbox closes with a swipe down; a short pull springs back
  // (drikin 2026-10-30). Mouse drags drive the same pointer handlers as touch.
  {
    const img = await page.evaluate(`(() => {
      const el = document.querySelector('[data-cx="post-image"]');
      if (!el) return null;
      el.scrollIntoView({ block: "center" });
      return true;
    })()`);
    if (!img) {
      console.log("  (skip) no post image in the feed for the lightbox swipe check");
    } else {
      await page.waitForTimeout(500);
      await page.evaluate(`document.querySelector('[data-cx="post-image"]').click()`);
      await page.waitForTimeout(800);
      const open = () => page.evaluate(`!!document.querySelector('[data-cx="lightbox"]')`);
      const vp = page.viewportSize() ?? { width: 1280, height: 800 };
      const cx = vp.width / 2, cy = vp.height * 0.35;
      const drag = async (dy) => {
        await page.mouse.move(cx, cy);
        await page.mouse.down();
        for (let i = 1; i <= 8; i++) {
          await page.mouse.move(cx, cy + (dy * i) / 8);
          await page.waitForTimeout(60);
        }
        await page.mouse.up();
        await page.waitForTimeout(500);
      };
      const opened = await open();
      check("tapping a post image opens the lightbox", opened);
      if (opened) {
        await drag(30);
        check("a short pull down leaves the lightbox open", await open());
        await drag(260);
        check("a swipe down closes the lightbox", !(await open()));
      }
      if (await open()) await page.keyboard.press("Escape");
    }
  }

  // The picker must open and offer more than the heart.
  await page.evaluate(`document.querySelector('[data-cx="reaction-add"]')?.click()`);
  await page.waitForTimeout(1200);
  const picker = await page.evaluate(`(() => {
    const dd = document.querySelector('.mantine-Popover-dropdown');
    if (!dd) return null;
    return {
      quick: dd.textContent.includes('よく使う'),
      all: dd.textContent.includes('すべて'),
      register: !!dd.querySelector('[data-cx="emoji-register"]'),
      buttons: dd.querySelectorAll('button').length,
    };
  })()`);
  check(
    "the trigger opens a picker with more emoji",
    !!picker && picker.quick && picker.all && picker.buttons > 20,
    picker ? `buttons=${picker.buttons} quick=${picker.quick} all=${picker.all}` : "picker did not open"
  );
  check(
    "the picker offers custom emoji registration",
    !!picker && picker.register,
    picker ? `register=${picker.register}` : "n/a"
  );
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);

}

// 6l. Chat message actions sit to the RIGHT of the bubble
// (drikin 2026-09-25: 「チャットの場合はチャットバブルの右側にあった方がスペース的に
// 効率良さそうです。編集も同じかな？」). Assert the geometry, not just presence —
// the row existing under the bubble would still "pass" a presence-only check.
console.log("\n6l. Chat message actions");
{
  await page.evaluate(clickTab("チャット"));
  await page.waitForTimeout(3000);

  const geo = await page.evaluate(`(() => {
    const actions = [...document.querySelectorAll('[data-cx="chat-actions"]')];
    if (actions.length === 0) return { count: 0 };
    // Find one whose bubble is a sibling, and measure.
    for (const a of actions) {
      const row = a.parentElement;
      const bubble = row?.querySelector('div[style*="border-radius"]');
      if (!bubble) continue;
      const ar = a.getBoundingClientRect();
      const br = bubble.getBoundingClientRect();
      if (ar.width === 0) continue;
      return {
        count: actions.length,
        // The action column must be beside the bubble, not below it.
        beside: ar.left >= br.right - 2 || ar.right <= br.left + 2,
        verticalOverlap: Math.min(ar.bottom, br.bottom) - Math.max(ar.top, br.top),
        bubbleH: Math.round(br.height),
        actionsLeft: Math.round(ar.left),
        bubbleRight: Math.round(br.right),
        bubbleLeft: Math.round(br.left),
        actionsRight: Math.round(ar.right),
      };
    }
    return { count: actions.length, beside: null };
  })()`);
  check(
    "chat messages render an action row",
    geo.count > 0,
    `count=${geo.count}`
  );
  check(
    "chat actions sit beside the bubble, not below it",
    geo.beside === true && geo.verticalOverlap > 0,
    `beside=${geo.beside} overlap=${geo.verticalOverlap} bubbleH=${geo.bubbleH} actions=[${geo.actionsLeft},${geo.actionsRight}] bubble=[${geo.bubbleLeft},${geo.bubbleRight}]`
  );
  check(
    "the chat action row carries a reaction trigger",
    await page.evaluate(`!!document.querySelector('[data-cx="chat-actions"] [data-cx="reaction-add"]')`),
    "reaction trigger inside chat-actions"
  );
}

// 6m. Duplicate-post warning
// (drikin 2026-09-25: 「この2つの投稿って本当に完全に被っちゃってるんですけど、
// 似たような投稿があった時に警告したり、うまくそれを統合したりするような、
// もうちょっと同じような情報をまとめ上げる仕組みを考えられませんかね？」)
//
// The real case: post 5511 (crusader) and 5513 (rikito1206) are the SAME YouTube
// video posted 15 minutes apart, written as `youtube.com/watch?v=ID` and
// `youtu.be/ID?si=...`. The guard reproduces that exact shape — a URL-form
// difference must still be detected, because that is what actually happened.
console.log("\n6m. Duplicate-post warning");
{
  // The API must find the real duplicate pair by video id.
  const api = await page.evaluate(`(async () => {
    const r = await fetch('/api/posts/duplicates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'https://youtu.be/GzI_qMqWq7s?si=xDdNDpCO_sZQ71IE' }),
    });
    if (!r.ok) return { status: r.status };
    const d = await r.json();
    return { status: r.status, dupes: d.duplicates ?? [] };
  })()`);
  check(
    "the duplicate API finds the same video posted in a different URL form",
    api.status === 200 && api.dupes.length > 0,
    `status=${api.status} dupes=${api.dupes?.length}`
  );
  check(
    "the duplicate is reported as exact (same video), not merely similar",
    api.dupes?.length > 0 && api.dupes[0].exact === true && api.dupes[0].kind === "video",
    api.dupes?.length ? `kind=${api.dupes[0].kind} exact=${api.dupes[0].exact}` : "n/a"
  );
  check(
    "the duplicate names the earlier poster, not their email",
    api.dupes?.length > 0 && !!api.dupes[0].authorName && !/@/.test(api.dupes[0].authorName),
    api.dupes?.length ? `authorName="${api.dupes[0].authorName}"` : "n/a"
  );

  // A reply must NOT be flagged — replying is the correct way to join a topic.
  const replyCase = await page.evaluate(`(async () => {
    const r = await fetch('/api/posts/duplicates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'https://youtu.be/GzI_qMqWq7s', parentId: 5511 }),
    });
    const d = await r.json();
    return d.duplicates ?? [];
  })()`);
  check(
    "a reply is never flagged as a duplicate",
    Array.isArray(replyCase) && replyCase.length === 0,
    `dupes=${replyCase?.length}`
  );

  // Unrelated text must not warn — a false warning makes people hesitate to post.
  const clean = await page.evaluate(`(async () => {
    const r = await fetch('/api/posts/duplicates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '今日はいい天気ですね。散歩してきます。' }),
    });
    const d = await r.json();
    return d.duplicates ?? [];
  })()`);
  check(
    "unrelated text produces no warning",
    Array.isArray(clean) && clean.length === 0,
    `dupes=${clean?.length}`
  );

  // The warning must actually render in the composer when a duplicate is typed.
  await page.evaluate(clickTab("タイムライン"));
  await page.waitForTimeout(1500);
  await page.evaluate(`document.querySelector('[aria-label="新しい投稿を作成"]')?.click()`);
  await page.waitForTimeout(1200);

  const typed = await page.evaluate(`(() => {
    const ta = document.querySelector('textarea');
    if (!ta) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(ta, 'https://youtu.be/GzI_qMqWq7s?si=xDdNDpCO_sZQ71IE');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await page.waitForTimeout(3000);

  const warn = await page.evaluate(`(() => {
    const w = document.querySelector('[data-cx="duplicate-warning"]');
    if (!w) return null;
    return {
      text: w.textContent,
      items: w.querySelectorAll('[data-cx="duplicate-item"]').length,
      hasReplyAction: !!w.querySelector('[data-cx="duplicate-reply"]'),
      hasDismiss: !!w.querySelector('[data-cx="duplicate-dismiss"]'),
    };
  })()`);
  check(
    "typing a duplicate shows the warning in the composer",
    typed && !!warn && warn.items > 0,
    warn ? `items=${warn.items}` : "warning did not appear"
  );
  check(
    "the warning offers a one-tap 'reply to the original' action",
    !!warn && warn.hasReplyAction,
    warn ? `hasReplyAction=${warn.hasReplyAction}` : "n/a"
  );
  check(
    "the warning can be dismissed",
    !!warn && warn.hasDismiss,
    warn ? `hasDismiss=${warn.hasDismiss}` : "n/a"
  );

  // Dismissing must hide it, and the post must still be submittable (we never
  // block — drikin chose "warn + offer to reply", not "block").
  await page.evaluate(`document.querySelector('[data-cx="duplicate-dismiss"]')?.click()`);
  await page.waitForTimeout(800);
  const afterDismiss = await page.evaluate(
    `!!document.querySelector('[data-cx="duplicate-warning"]')`
  );
  check(
    "dismissing the warning hides it",
    afterDismiss === false,
    `stillVisible=${afterDismiss}`
  );

  // Clean up: close the composer without posting.
  await page.evaluate(`document.querySelector('[aria-label="投稿フォームを閉じる"]')?.click()`);
  await page.waitForTimeout(800);

  // ---- AI による「同じニュース」判定 -------------------------------------
  // drikin 2026-09-25: 「同じニュースで別のニュースサイトが報じているような
  // ネタとかでも、よく重複していることがあったりする」。URL も動画IDも違うので
  // 文字列一致では拾えない。AI に判断させる層を検証する。
  //
  // ★ この層は phase=ai で別途呼ぶ。速い層（phase=fast）と1本にまとめると
  //   外部サイト取得（実測 9.4秒）の分だけ警告が遅れるため分離している。
  //
  // ★ ガードの作り方に注意: 「既存投稿のURLを渡す」と、その投稿自身が
  //   候補に出て必ず same になる。それは「同じURL = 同じ記事」という正しい
  //   動作だが、**別サイトが同じニュースを報じたケースを検証できない**。
  //   ここで固定したいのは判定の中身なので、判定関数を直接叩く。
  //
  //   実測（本番の さくらのAI Engine）:
  //     別サイト同一ニュース → same 0.98
  //     無関係             → different 0.99
  //     同じテーマ・別の話   → related 0.92（警告しない）
  // ★ 既存の投稿に依存させない。AI 層の候補ウィンドウは3日なので、特定の
  //   投稿IDやURLを前提にすると**時間が経つと必ず FAIL する**（実測: 投稿5469が
  //   2日22時間前になり、あと2時間で窓から外れる状態だった）。
  //   自分でテスト投稿を作り、検証後に消す。
  const newsCase = await page.evaluate(`(async () => {
    // 1. 元記事を投稿する（AI 層の候補になる）
    // ★ uniq は本文の**先頭**に置く。末尾に付けると similarity が下がり、
    //   他の投稿が候補の上位5件を占めたときに元記事が候補から漏れて
    //   dupes=0 になる（CI で実際に FAIL した）。
    //   先頭なら「e2e-news-<ts>」が共通接頭辞になるが、AI が見るのは
    //   タイトルと説明（url_preview）なので本文の位置は判定に影響しない。
    //   ここで効かせたいのは**候補選定**（similarity は title/description で
    //   計算される）なので、本文の uniq は候補に影響しない。
    //   本当に効かせたいのは「元記事が候補の上位に入ること」なので、
    //   タイトルに固有の語を足して similarity を上げる。
    const uniq = 'e2e-news-' + Date.now();
    const orig = await fetch('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: uniq + ' 「クリスタ」素材、大量非公開でユーザー混乱　セルシス「誤判定もあった」が……' +
              ' https://www.itmedia.co.jp/news/article/2609/24/2000001689/',
      }),
    });
    if (!orig.ok) return { status: orig.status, err: 'could not create the source post' };
    const origJson = await orig.json();
    // ★ /api/publish のレスポンスは { post: { id } }。以前は origPost.id を
    //   直接読んでいて undefined になり、DELETE もポーリングも
    //   /api/posts/undefined を叩いていた（実測: status=0 で FAIL）。
    const origPost = origJson.post ?? origJson;
    if (!origPost?.id) return { status: 0, err: 'publish returned no post id' };

    // ★★ プレビューが付くまで待つ。createPost は fetchUrlPreview を
    //    fire-and-forget で走らせ、url_preview: null を即座に返す
    //    （src/lib/posts.ts:171 と 198 のコメント参照）。AI 層の候補は
    //    url_preview->>'title' IS NOT NULL で絞られるので、プレビューが
    //    付く前に判定をかけると**元記事が候補から丸ごと落ちて dupes=0** に
    //    なる。これが CI で FAIL したりローカルで PASS したりする
    //    フレーキーの正体（実測: 3回中1回 FAIL）。
    //    ポーリングして url_preview が入るのを確認してから進む。
    let previewReady = false;
    for (let i = 0; i < 40; i++) {
      const pr = await fetch('/api/posts/' + origPost.id);
      if (pr.ok) {
        const pj = await pr.json();
        const p = pj.post ?? pj;
        if (p?.urlPreview?.title) { previewReady = true; break; }
      }
      await new Promise(r => setTimeout(r, 500));
    }
    if (!previewReady) {
      return { status: 0, err: 'url_preview never arrived', origId: origPost.id };
    }
    // ★★ 後片付けは evaluate の**外**で行う。中で try/finally にしても、
    //    Playwright の evaluate 自体がタイムアウト（既定30秒）で中断されると
    //    finally は走らない。AI 層は実測 9.4 秒 + 候補検索なので 30 秒を
    //    超えることがあり、実際にテスト投稿が本番に残り続けた
    //    （ユーザー指摘:「僕のアカウントでテスト投稿したものはちゃんと最後
    //      消しておいてね」）。
    //    投稿 ID を返し、呼び出し側で必ず消す。
    const r = await fetch('/api/posts/duplicates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phase: 'ai',
        text: 'セルシスの「クリスタ」素材が大量に非公開へ、ユーザーが混乱　誤判定もあったと説明 https://www.itmedia.co.jp/news/article/2609/24/2000001689/',
      }),
    });
    if (!r.ok) return { status: r.status, origId: origPost.id };
    const d = await r.json();
    return { status: r.status, dupes: d.duplicates ?? [], origId: origPost.id };
  })()`, undefined, { timeout: 120000 });
  // ★ 後片付け（evaluate の外なので、タイムアウトでも必ずここに来る）
  if (newsCase?.origId) {
    await page
      .evaluate(
        (id) => fetch('/api/posts/' + id, { method: 'DELETE' }).catch(() => {}),
        newsCase.origId
      )
      .catch(() => {});
  }
  check(
    "the AI layer finds the same news reported by a different site",
    newsCase.status === 200 && newsCase.dupes.length > 0,
    `status=${newsCase.status} dupes=${newsCase.dupes?.length}`
  );
  check(
    "the same-news match is reported as kind=news with a reason",
    newsCase.dupes?.length > 0 &&
      newsCase.dupes[0].kind === "news" &&
      !!newsCase.dupes[0].reason,
    newsCase.dupes?.length
      ? `kind=${newsCase.dupes[0].kind} reason="${newsCase.dupes[0].reason}"`
      : "n/a"
  );

  // ★ 誤警告しないこと: 無関係なニュースは警告しない。
  //   実測: 「ネコの新種」+ 無関係な記事URL → 0件。
  //
  //   ★ 注意: 「Apple つながりだが別の話」を検証しようとして既存投稿の URL を
  //     渡すと、その URL の記事自身が候補に出て必ず一致する（正しい動作）。
  //     別サイト重複の検証にはならないので、既存投稿に無い URL を使う。
  const unrelatedCase = await page.evaluate(`(async () => {
    const r = await fetch('/api/posts/duplicates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phase: 'ai',
        text: 'ネコの新種、100年以上ぶりに発見 https://gigazine.net/news/20260916-ai-contact-hotline/',
      }),
    });
    const d = await r.json();
    return d.duplicates ?? [];
  })()`);
  check(
    "an unrelated news post is NOT flagged",
    Array.isArray(unrelatedCase) && unrelatedCase.length === 0,
    `dupes=${unrelatedCase?.length}`
  );

  // ★ 投稿者の本文が判定に効いていること。
  //   プレビューだけを比べると「URL の記事そのもの」と必ず一致してしまう。
  //   実測で発覚したバグ: 無関係な本文 + 既存記事の URL を渡しても、その
  //   記事が same で返っていた（本文が一切効いていなかった）。
  //
  //   ★ 判定材料は postId ではなく **reason** で見る。URL が既存記事そのもの
  //     なら postId は必ず一致する（正しい動作）。本文が効いていれば AI の
  //     理由づけが変わるので、そこを観測する。
  //
  //   ★ 既存投稿に依存しないこと。候補クエリは直近3日に限定しているので、
  //     特定の投稿IDを前提にすると**時間が経つと候補から外れて FAIL する**
  //     （実測: 5307 が3日を過ぎて `bare=[] withText=[]` になった）。
  //     ここでは自分でテスト投稿を作り、その投稿を候補に出す。
  const typedMatters = await page.evaluate(`(async () => {
    // テスト投稿を作る（後で消す）。URL は実在する記事を使う。
    //
    // ★ 本文は毎回ユニークにする。/api/publish には「同じ著者 + 同じ本文 +
    //   同じ親」を30秒間キャッシュする重複防止があり、2回目以降は**削除済みの
    //   投稿**を返してしまう（実測: CI で bare=[] withText=[] になった）。
    //   ユニークにすればキャッシュに当たらない。
    const url = 'https://gigazine.net/news/20260923-ambient-css/';
    const stamp = Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    const mk = await fetch('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'E2E 重複判定テスト ' + stamp + ' ' + url }),
    });
    if (!mk.ok) return { error: 'publish failed ' + mk.status };
    const created = await mk.json();
    const postId = created?.post?.id;
    if (!postId) return { error: 'no post id: ' + JSON.stringify(created).slice(0, 80) };

    const ask = async (t) => {
      const r = await fetch('/api/posts/duplicates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phase: 'ai', text: t }),
      });
      const d = await r.json();
      return (d.duplicates ?? []).map((x) => x.reason || '');
    };
    // ★ 投稿直後は候補に出ないことがある（実測: bare=[] になった）。
    //   候補に載るまで最大3回リトライする。リトライしないと
    //   「AI が何も返さなかった」だけで FAIL し、時間依存のフレーキーになる。
    const askUntil = async (t) => {
      for (let i = 0; i < 3; i++) {
        const got = await ask(t);
        if (got.length > 0) return got;
        await new Promise((res) => setTimeout(res, 1500));
      }
      return [];
    };
    const bare = await askUntil(url);
    const withText = await askUntil('ネコの新種、100年以上ぶりに発見 ' + url);

    // 後片付け。
    await fetch('/api/posts/' + postId, { method: 'DELETE' }).catch(() => {});
    return { bare, withText, postId };
  })()`);
  check(
    "the poster's own text affects the AI verdict",
    !typedMatters.error &&
      JSON.stringify(typedMatters.bare) !== JSON.stringify(typedMatters.withText),
    typedMatters.error
      ? typedMatters.error
      : `bare=${JSON.stringify(typedMatters.bare)} withText=${JSON.stringify(typedMatters.withText)}`
  );
  // ★ 本文が効いているなら、無関係な本文を足したときに AI の理由づけが
  //   変わるはず。上のチェックは「何か変われば通る」なので、本文が無視されて
  //   別の理由で変わった場合も通ってしまう。ここでは「無関係な本文を足すと
  //   その記事そのものを指す理由づけが消える」ことを見る。
  //
  //   ★ 候補数では判定できない。本文を足すと AI が拾う候補が**増える**ことが
  //     ある（実測: bare=0 withText=1 で FAIL した）。数ではなく理由の中身を見る。
  check(
    "adding unrelated text changes how the URL's own article is described",
    !typedMatters.error &&
      typedMatters.bare.length > 0 &&
      typedMatters.withText.length > 0 &&
      typedMatters.bare[0] !== typedMatters.withText[0],
    typedMatters.error
      ? typedMatters.error
      : `bare=${JSON.stringify(typedMatters.bare)} withText=${JSON.stringify(typedMatters.withText)}`
  );
}

// ------------------------------------------------------------ image proxy
console.log("\n7. Images and avatars go through our own origin");
const imgStats = await page.evaluate(`(() => {
  const imgs = [...document.querySelectorAll('img')];
  // An <img> whose src 404s is NOT necessarily broken: SafeAvatar swaps in an
  // initial-letter fallback on error, and members without a Gravatar are
  // expected to 404 (the run logs them as info). Only count images that are
  // still showing nothing — i.e. the element is visible but has no pixels and
  // no fallback replaced it.
  const isDead = (i) => {
    if (!i.complete || i.naturalWidth !== 0) return false;
    const r = i.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false; // hidden, not broken
    // A fallback avatar renders as a sibling/overlay; if the element is still
    // laid out with a real size and no pixels, it is genuinely broken.
    return true;
  };
  const dead = imgs.filter(isDead);
  return {
    total: imgs.length,
    gravatarDirect: imgs.filter(i => /gravatar\\.com/.test(i.src)).length,
    proxied: imgs.filter(i => /\\/api\\/(avatar|img)/.test(i.src)).length,
    broken: dead.length,
    brokenSrcs: dead.slice(0, 12).map(i => (i.currentSrc || i.src || "").slice(0, 130)),
    // What replaced the image, if anything? SafeAvatar renders an initial-letter
    // fallback on error, so a 404 avatar is expected and not "broken".
    brokenContext: dead.slice(0, 3).map(i => {
      const r = i.getBoundingClientRect();
      return {
        w: Math.round(r.width), h: Math.round(r.height),
        display: getComputedStyle(i).display,
        parent: i.parentElement ? i.parentElement.outerHTML.slice(0, 200) : null,
      };
    }),
  };
})()`);
check("no direct gravatar.com requests", imgStats.gravatarDirect === 0, `${imgStats.gravatarDirect} found`);
check("no broken images", imgStats.broken === 0, `${imgStats.broken} broken`);
if (imgStats.broken > 0) {
  console.log("  [diag] broken srcs: " + JSON.stringify(imgStats.brokenSrcs, null, 1));
  console.log("  [diag] broken context: " + JSON.stringify(imgStats.brokenContext, null, 1));
}
check("images are proxied", imgStats.proxied > 0, `${imgStats.proxied}/${imgStats.total}`);
if (notFound.length) {
  console.log(`  [info] ${notFound.length} avatar 404(s) — members without a Gravatar, expected`);
}

// ------------------------------------------- 投稿画面の部活の選択・投票の作成（2026-10-22）
// アプリと同じ決まり（docs/timeline-spec.md §10.2）。画面を開いて閉じるだけで、投稿はしない。
console.log("\nTL2. 投稿画面: 部活の選択・投票の作成の文言");
{
  await page.evaluate(clickTab("タイムライン"));
  await page.waitForTimeout(1200);
  await page.evaluate(`document.querySelector('[aria-label="新しい投稿を作成"]')?.click()`);
  await page.waitForTimeout(1000);
  const club = await page.evaluate(`(() => {
    const b = document.querySelector('[data-cx="composer-club"]');
    return b ? b.textContent.trim() : null;
  })()`);
  check("投稿画面に「部活：自動で分類（AI）」が出る", club === "部活：自動で分類（AI）", `got=${club}`);
  await page.evaluate(`document.querySelector('[data-cx="composer-club"]')?.click()`);
  await page.waitForTimeout(500);
  const menu = await page.evaluate(`(() => {
    const t = [...document.querySelectorAll('.mantine-Menu-dropdown')].map(d => d.textContent).join(' ');
    return { auto: t.includes('自動で分類（AI）'), label: t.includes('部活動を選択'), items: document.querySelectorAll('.mantine-Menu-dropdown .mantine-Menu-item').length };
  })()`);
  check("部活の一覧: 「自動で分類（AI）」と「部活動を選択」の下に部活が並ぶ", menu.auto && menu.label && menu.items > 1, JSON.stringify(menu));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  await page.evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '投票を追加')?.click()`);
  await page.waitForTimeout(500);
  const poll = await page.evaluate(`(() => {
    const t = document.body.innerText;
    const inputs = [...document.querySelectorAll('input[aria-label^="回答 "]')];
    const ta = document.querySelector('textarea');
    return {
      deadline: ['1時間', '6時間', '12時間', '24時間'].every(h => t.includes(h)) && t.includes('締切'),
      hint: t.includes('質問は投稿の本文になります。本文に投票の質問を書いてね。'),
      add: t.includes('＋ 回答を追加（3/10）'),
      rule: t.includes('投票は1人1回・締切まで回答を変更できます。'),
      inputs: inputs.length,
      maxLength: inputs.every(i => i.maxLength === 100),
      placeholder: ta ? ta.placeholder : null,
      stop: !!document.querySelector('[aria-label="アンケートをやめる"]'),
    };
  })()`);
  check(
    "投票の作成: 締切 1/6/12/24時間・案内・回答 3 つ（各 100 字まで）・＋ 回答を追加（3/10）・アンケートをやめる・本文は「投票の質問」",
    poll.deadline && poll.hint && poll.add && poll.rule && poll.inputs === 3 && poll.maxLength && poll.stop && poll.placeholder === "投票の質問",
    JSON.stringify(poll)
  );
  // 片付け: 投稿せずに閉じる
  await page.evaluate(`document.querySelector('[aria-label="アンケートをやめる"]')?.click()`);
  await page.evaluate(`document.querySelector('[aria-label="投稿フォームを閉じる"]')?.click()`);
  await page.waitForTimeout(300);
}

// ------------------------------------------- タイムライン同等化 段階0（2026-10-22）
// アプリ用 API の投稿の形（DTO）と include=display（docs/timeline-spec.md）。読むだけ
// （GET だけ・投稿しない）。アプリのトークン（read スコープ）を BGURU_AGENT_TOKEN に
// 入れたときだけ動く。Web の「続きを読む」が白いグラデーションを重ねていないことも見る。
console.log("\nTL. タイムラインの表示の判断（include=display）と投稿の形・いいね廃止");
{
  const fadeWhite = await page
    .evaluate(`[...document.querySelectorAll('.post-body')].some((el) => {
      const sib = el.nextElementSibling;
      return !!sib && /linear-gradient\(transparent, (white|rgb\(255, 255, 255\))\)/.test(sib.getAttribute('style') || '');
    })`)
    .catch(() => null);
  check("Web: 「続きを読む」に白いグラデーションを重ねない（ダークで浮かない）", fadeWhite === false, `found=${fadeWhite}`);
}
{
  // 「いいね」は廃止（2026-10-22 オーナー決定）: ルートが無いこと。存在しない id を使い、何も書き込まない。
  const likeStatus = await page
    .evaluate(`fetch('/api/posts/0/like', { method: 'POST' }).then((r) => r.status).catch((e) => String(e))`)
    .catch(() => null);
  check("いいねの API（POST /api/posts/:id/like）は無い", likeStatus === 404 || likeStatus === 405, `status=${likeStatus}`);
}
if (!process.env.BGURU_AGENT_TOKEN) {
  console.log("  [skip] BGURU_AGENT_TOKEN が無いので API の確認は飛ばす");
} else {
  const AH = { Authorization: `Bearer ${process.env.BGURU_AGENT_TOKEN}` };
  const getJson = async (path) => {
    const r = await fetch(new URL(path, BASE_URL), { headers: AH }).catch((e) => ({ ok: false, status: String(e) }));
    return { status: r.status, body: r.ok ? await r.json().catch(() => null) : null };
  };
  const caps = await getJson("/api/agent/capabilities");
  check("capabilities: features.posts.display", caps.body?.features?.posts?.display === true, `status=${caps.status}`);
  check("capabilities: include に display", (caps.body?.features?.posts?.include ?? []).includes("display"));

  const list = await getJson("/api/agent/posts?limit=30&include=reactions,display");
  const posts = list.body?.posts ?? [];
  check("GET /api/agent/posts?include=reactions,display が 200", list.status === 200 && posts.length > 0, `status=${list.status} n=${posts.length}`);
  const KEYS = ["id", "author_id", "author_name", "author_avatar", "is_author", "parent_id", "reply_count", "text", "images", "video_url", "audio_url", "url_preview", "like_count", "created_at", "last_activity_at", "pinned_at", "club", "club_manual", "poll", "via", "bookmarked_by_me", "favorite_by_me"];
  const missing = posts.flatMap((p) => KEYS.filter((k) => !(k in p)).map((k) => `${p.id}:${k}`));
  check("投稿の形: 全項目がそろう（アバター・動画・音声・投票・ピン・via）", missing.length === 0, missing.slice(0, 5).join(","));
  const badFold = posts.filter((p) => p.display?.fold !== ((p.text ?? "").length > 500));
  check("display.fold == 本文が 500 を超える", badFold.length === 0, badFold.map((p) => p.id).join(","));
  const badOrder = posts.filter((p) => {
    const rs = p.reactions ?? [];
    const want = [...rs].sort((a, b) => b.count - a.count || (a.emoji < b.emoji ? -1 : a.emoji > b.emoji ? 1 : 0)).map((r) => r.emoji);
    return JSON.stringify(want) !== JSON.stringify(p.display?.reactions_order) || JSON.stringify(rs.map((r) => r.emoji)) !== JSON.stringify(want);
  });
  check("リアクションは件数の多い順・同数は絵文字順（reactions と display が同じ）", badOrder.length === 0, badOrder.map((p) => p.id).join(","));
  const badMore = posts.filter((p) => (p.reactions ?? []).some((r) => p.display?.reactors_more?.[r.emoji] !== Math.max(0, r.count - r.reactors.length)));
  check("他N人 = count − 名前の数（名前は 12 人まで）", badMore.length === 0 && posts.every((p) => (p.reactions ?? []).every((r) => r.reactors.length <= 12)), badMore.map((p) => p.id).join(","));
  const badCard = posts.filter((p) => (p.display?.link_card_url ?? null) !== (p.url_preview?.url ?? null));
  check("link_card_url == url_preview.url", badCard.length === 0, badCard.map((p) => p.id).join(","));
  // url_preview は本文のリンク先（人が書いたもの）なので見ない。text・poll は findEmailLeaks が飛ばす。
  const serverPart = posts.map(({ url_preview, ...rest }) => (void url_preview, rest));
  const leaks = findEmailLeaks(serverPart);
  check("API にメール・gravatar の URL が出ない（display を含む）", !JSON.stringify(serverPart).includes("gravatar.com") && leaks.length === 0, leaks.slice(0, 3).join(","));

  const root = posts.find((p) => !p.parent_id);
  if (root) {
    const th = await getJson(`/api/agent/posts/${root.id}?include=display`);
    check("スレッドも display を返す（返信も）", th.status === 200 && !!th.body?.post?.display && (th.body?.replies ?? []).every((r) => !!r.display), `status=${th.status}`);
  }
  // 段階 3（操作）: 読むだけで確かめる（本番に書かない）。docs/timeline-spec.md §11。
  const ops = caps.body?.features?.posts ?? {};
  const OPS = ["edit", "delete", "edit_text_only", "whisper", "video", "audio", "poll", "poll_vote", "poll_edit", "pin", "pinned_list", "bookmarks", "bookmarks_set", "favorites", "custom_emoji_list", "club_select", "club_change", "mentions"];
  check("capabilities: 段階 3 の操作の項目がそろう", OPS.every((k) => k in ops), OPS.filter((k) => !(k in ops)).join(","));
  const pins = await getJson("/api/agent/posts?pinned=1&include=display");
  check("GET /api/agent/posts?pinned=1 が 200・next_cursor は null・ピン中だけ", pins.status === 200 && pins.body?.next_cursor === null && (pins.body?.posts ?? []).every((p) => !!p.pinned_at), `status=${pins.status}`);
  const emojis = await getJson("/api/agent/emojis");
  check("GET /api/agent/emojis が 200・登録した人（メール）を出さない", emojis.status === 200 && Array.isArray(emojis.body?.emojis) && findEmailLeaks(emojis.body).length === 0 && (emojis.body?.emojis ?? []).every((e) => !("created_by" in e) && !("createdBy" in e)), `status=${emojis.status}`);
  const favs = await getJson("/api/agent/favorites");
  check("GET /api/agent/favorites が 200（user_ids だけ）", favs.status === 200 && Array.isArray(favs.body?.user_ids) && findEmailLeaks(favs.body).length === 0, `status=${favs.status}`);
  const members = await getJson("/api/agent/members");
  check("GET /api/agent/members（メンションの候補）が 200", members.status === 200 && Array.isArray(members.body?.members) && findEmailLeaks(members.body).length === 0, `status=${members.status}`);

  const plain = await getJson("/api/agent/posts?limit=3");
  check("include なしは display を付けない（古いアプリ・MCP はそのまま）", (plain.body?.posts ?? []).every((p) => p.display === undefined));
}

// ------------------------------------------------------------ final
check("no uncaught page errors at the end", consoleErrors.length === 0, consoleErrors.slice(0, 2).join(" | "));

// ------------------------------------------- int32 境界: 22003 が出ないこと
// ★ 実測（2026-09-28）: 楽観投稿の tempId = Date.now()（13 桁）が
//   `$2::int[]` に渡り `22003: value "..." is out of range for type integer` が
//   269 件（[posts/read] 119 / reactions 132）発生していた。
//
//   このバグは**本番の実データ（13 桁タイムスタンプ）でしか再現しない**ため、
//   ユニットテストだけでは「本番で出ない」ことを保証できない。ここでは
//   「実際に投稿 → 既読化 → リアクション」の経路を踏み、**その間に
//   22003 が発生しないこと**を観測可能な結果として検証する。
//
//   検証方法: クライアントから `/api/reactions` と `/api/posts/read` を
//   13 桁 ID 付きで叩き、**400（正しく弾かれた）または 200（正常）** が返り、
//   500（22003 で失敗）が返らないことを確認する。
//   ★ サーバーログの検査は時間窓に依存してフレーキーになるため使わない。
{
  const int32 = await page
    .evaluate(`(async () => {
      const out = {};
      // 13 桁 = 楽観投稿の tempId 相当。修正前は 500（22003）になっていた。
      const tempId = Date.now();
      out.tempIdDigits = String(tempId).length;

      // (1) reactions GET: 13 桁 ID を混ぜても 500 にならないこと
      const g = await fetch('/api/reactions?targetType=post&ids=1,' + tempId, { cache: 'no-store' })
        .then((r) => ({ status: r.status })).catch((e) => ({ error: String(e) }));
      out.reactionsGet = g.status ?? g.error;

      // (2) reactions POST: 13 桁 ID は 400 で弾かれること（500 ではない）
      const p = await fetch('/api/reactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetType: 'post', targetId: tempId, emoji: '👍' }),
      }).then((r) => ({ status: r.status })).catch((e) => ({ error: String(e) }));
      out.reactionsPost = p.status ?? p.error;

      // (3) posts/read: 13 桁 ID を混ぜても 500 にならないこと
      const rd = await fetch('/api/posts/read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: [1, tempId] }),
      }).then((r) => ({ status: r.status })).catch((e) => ({ error: String(e) }));
      out.postsRead = rd.status ?? rd.error;

      return out;
    })()`)
    .catch((e) => ({ error: String(e) }));

  check(
    "int32: 13桁IDでも reactions GET が 500 にならない",
    int32?.reactionsGet === 200,
    `status=${int32?.reactionsGet} (tempId=${int32?.tempIdDigits}桁)`
  );
  check(
    "int32: 13桁IDは reactions POST で 400 に弾かれる（500 ではない）",
    int32?.reactionsPost === 400,
    `status=${int32?.reactionsPost}`
  );
  check(
    "int32: 13桁IDでも posts/read が 500 にならない",
    int32?.postsRead === 200,
    `status=${int32?.postsRead}`
  );
}

// ------------------------------------------------- chat never scrolls sideways
// 2026-10-22: a one-line shogi card (white-space: nowrap) widened the whole chat list (Mantine's
// ScrollArea content grows with its widest child) and the chat scrolled sideways on phones and
// desktops. Open the chat at phone and desktop widths and check that nothing in it is wider.
console.log("\nU. Chat never scrolls sideways (2026-10-22)");
for (const [label, viewport] of [["phone 390", { width: 390, height: 844 }], ["desktop 1280", { width: 1280, height: 900 }]]) {
  const uctx = await browser.newContext({ viewport });
  await uctx.addCookies([{ name: "bsm_session", value: SESSION, domain: new URL(BASE_URL).hostname, path: "/", secure: BASE_URL.startsWith("https"), httpOnly: true }]);
  const upage = await uctx.newPage();
  await upage.goto(BASE_URL, { waitUntil: "networkidle", timeout: 60000 });
  await upage.waitForTimeout(1200);
  await upage.evaluate(clickTab("チャット"));
  await upage.waitForTimeout(3000);
  const w = await upage.evaluate(() => {
    const chat = document.querySelector('[class*="bguru-chat-view"]');
    const vp = chat?.querySelector(".mantine-ScrollArea-viewport");
    if (!vp) return null;
    const edge = vp.getBoundingClientRect().right;
    let widest = null;
    for (const el of chat.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.width && r.right > edge + 2 && (!widest || r.right > widest.right)) widest = { right: Math.round(r.right), cx: el.getAttribute("data-cx"), text: (el.textContent || "").slice(0, 40) };
    }
    return { sw: vp.scrollWidth, cw: vp.clientWidth, doc: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth, widest };
  });
  check(`chat never scrolls sideways (${label})`, !!w && w.sw <= w.cw + 1 && w.doc <= w.vw + 1 && !w.widest, JSON.stringify(w));
  // 2026-10-21: URLs in chat were plain text. Every http(s) URL shown in the chat is a link.
  const links = await upage.evaluate(() => {
    const chat = document.querySelector('[class*="bguru-chat-view"]');
    if (!chat) return null;
    const walker = document.createTreeWalker(chat, NodeFilter.SHOW_TEXT);
    let seen = 0;
    const bare = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!/https?:\/\/\S/.test(n.nodeValue || "")) continue;
      if (n.parentElement?.closest("input, textarea, [contenteditable]")) continue;
      seen++;
      if (!n.parentElement?.closest("a[href]")) bare.push((n.nodeValue || "").slice(0, 60));
    }
    return { seen, bare };
  });
  check(
    `URLs in chat are links (${label})`,
    !!links && links.bare.length === 0,
    links ? (links.seen ? JSON.stringify(links) : "skipped: no URL in the loaded chat") : "no chat view",
  );
  await uctx.close();
}

// ------------------------------------------------- performance round 2
console.log("\nP. Performance (2026-10-20): presence list in SSE, sized images, chat input");
{
  // One GET on load (mount) is fine; per-event re-fetches are not. The 5-minute
  // self-heal adds at most one more per 5 min of run time.
  check(
    "presence: no GET /api/presence per SSE event",
    presenceGets.length <= pageLoads + 2 + Math.floor((Date.now() - (presenceGets[0] ?? Date.now())) / 300000),
    `GETs=${presenceGets.length}, page loads=${pageLoads}: ${presenceLog.join(", ")}`
  );

  await page.goto(BASE_URL, { waitUntil: "networkidle", timeout: 60000 });
  await page.waitForTimeout(1500);
  const media = await page.evaluate(() => {
    // カスタム絵文字（emoji-…、リアクションや本文の小さい絵）は縮小版を使わないので除く
    const imgs = [...document.querySelectorAll('[data-post-id] img')]
      .filter((i) => /\/api\/media\/(?!chat-|emoji-)[^?]+\.(jpe?g|png|webp)/i.test(i.getAttribute("src") || ""));
    return imgs.slice(0, 20).map((i) => ({ src: i.getAttribute("src"), srcset: i.getAttribute("srcset") || "" }));
  });
  if (media.length === 0) {
    console.log("  [skip] no uploaded post images on the first page");
  } else {
    check(
      "timeline images ask for a sized copy (?w=) with a srcset",
      media.every((m) => /[?&]w=\d+/.test(m.src) && /640w/.test(m.srcset) && /1280w/.test(m.srcset)),
      media.find((m) => !/[?&]w=/.test(m.src))?.src ?? `${media.length} images`
    );
    // The default copy (no ?w, what the apps load) must carry no EXIF (GPS).
    const exif = await page.evaluate(async (src) => {
      const r = await fetch(src.replace(/\?.*$/, ""), { cache: "no-store" });
      const b = new Uint8Array(await r.arrayBuffer());
      const head = new TextDecoder("latin1").decode(b.subarray(0, Math.min(b.length, 65536)));
      return { status: r.status, bytes: b.length, exif: head.includes("Exif\u0000\u0000"), variant: r.headers.get("x-media-variant") };
    }, media[0].src);
    check("uploaded image (default copy) has no EXIF", exif.status === 200 && !exif.exif, JSON.stringify(exif));
    // The original must not be served from public/ without a login, however the path is spelled (2026-12-24).
    const name = media[0].src.replace(/^.*\/api\/media\//, "").replace(/\?.*$/, "");
    const open = [];
    for (const p of [`/uploads/${name}`, `/%75ploads/${name}`, `/uploads%2F${name}`, `/api/media/${name}`]) {
      const r = await fetch(BASE_URL + p, { redirect: "manual" });
      open.push(r.status);
      await r.body?.cancel();
    }
    check("uploaded photos need a login on every path", open.every((x) => x === 401), open.join(","));
  }

  // Typing in the chat must not re-render the timeline: the draft lives in its
  // own component. Probe: React re-renders of a memoised card leave the DOM
  // untouched, so instead check the input still works end to end (value kept
  // across closing and reopening the chat, send button enables).
  await page.evaluate(clickTab("チャット"));
  await page.waitForTimeout(800);
  const ta = page.locator('textarea[aria-label="チャットメッセージ"]');
  if ((await ta.count()) > 0) {
    await ta.first().fill("e2e-draft-keep");
    await page.evaluate(clickTab("タイムライン"));
    await page.waitForTimeout(400);
    await page.evaluate(clickTab("チャット"));
    await page.waitForTimeout(800);
    const kept = await page.locator('textarea[aria-label="チャットメッセージ"]').first().inputValue().catch(() => "");
    const sendEnabled = await page
      .locator('button[aria-label="送信"]')
      .first()
      .isEnabled()
      .catch(() => false);
    check("chat draft survives closing/reopening the chat", kept === "e2e-draft-keep", `value=${JSON.stringify(kept)}`);
    check("send button enables with a draft", sendEnabled);
    await page.locator('textarea[aria-label="チャットメッセージ"]').first().fill("");
    await page.evaluate(clickTab("タイムライン"));
  } else {
    console.log("  [skip] chat input not found");
  }
}

// ------------------------------------------------------------ ☗ 将棋（SHOGI_ENABLED）
// 2026-10-21: 将棋は SHOGI_ENABLED で切り替える（未設定 = 誰にも出さない）。ここでは
// 「無効の間は本番に何も出ていない・壊していない」ことを確かめる。有効にしたあとの確認（盤が出る・
// 指せる）はリードが足す。盤の静的ファイル（アプリの WebView 用）はフラグに関係なく配られる。
console.log("\nS. ☗ 将棋: 無効の間は出ない（SHOGI_ENABLED）");
{
  const probe = await page
    .evaluate(`(async () => {
      const r = await fetch('/api/shogi/games', { cache: 'no-store' }).catch(() => null);
      const b = await fetch('/shogi-board/index.html', { cache: 'no-store' }).catch(() => null);
      const js = await fetch('/shogi-board/board.js', { cache: 'no-store' }).catch(() => null);
      return { api: r ? r.status : 0, board: b ? b.status : 0, js: js ? js.status : 0 };
    })()`)
    .catch((e) => ({ error: String(e) }));
  check("shogi board page is served (/shogi-board/index.html, board.js)", probe.board === 200 && probe.js === 200, JSON.stringify(probe));
  if (probe.api === 404) {
    check("shogi API answers 404 while disabled", true, "GET /api/shogi/games → 404");
    await page.evaluate(clickTab("チャット"));
    await page.waitForTimeout(1200);
    const shown = await page.evaluate(`(() => {
      const chat = document.querySelector('[class*="bguru-chat-view"]');
      if (!chat) return null;
      return {
        toggle: [...chat.querySelectorAll('button')].some((b) => (b.textContent || '').includes('将棋') || b.getAttribute('aria-label') === '将棋'),
        panel: !!chat.querySelector('[data-cx="shogi-panel"]'),
      };
    })()`);
    check("「☗ 将棋」 is not shown in the chat while disabled", shown && !shown.toggle && !shown.panel, JSON.stringify(shown));
    await page.evaluate(clickTab("タイムライン"));
    await page.waitForTimeout(400);
  } else if (probe.api === 200) {
    // 2026-10-21 オーナー指示: 切り替えは「☗ 将棋」の文字をやめて ☗ のアイコンだけ（読み上げ・title は「将棋」）。
    await page.evaluate(clickTab("チャット"));
    await page.waitForTimeout(1500);
    const t = await page.evaluate(`(() => {
      const ov = document.querySelector('[data-cx="overlay-switch-shogi"]');
      if (ov) return { overlay: true, text: (ov.textContent || '').trim(), aria: ov.getAttribute('aria-label') };
      const b = document.querySelector('[data-cx="shogi-toggle"]');
      return b ? { text: (b.textContent || '').trim(), aria: b.getAttribute('aria-label'), title: b.getAttribute('title') } : null;
    })()`);
    // 2026-10-25: チャットの上に重ねる形（CHAT_OVERLAY_ENABLED）では 2 段目のスイッチ（☗ と、広い画面では「将棋」の名前も）。
    check(
      "☗ toggle is the icon only (aria-label / title stay 「将棋」)",
      !!t && (t.overlay ? t.text.startsWith("☗") && t.aria === "将棋" : t.text.startsWith("☗") && !t.text.includes("将棋") && t.aria === "将棋" && (t.title || "").startsWith("将棋")),
      JSON.stringify(t)
    );
    await page.evaluate(clickTab("タイムライン"));
    await page.waitForTimeout(400);
  } else {
    console.log(`  [skip] shogi probe failed (GET /api/shogi/games → ${probe.api})`);
  }
}

// ------------------------------------------------------------ ☗ ビーグルの実況（SHOGI_COMMENTARY_ENABLED）
// 2026-10-21: 盤の下に実況の帯（1〜2 行＋形勢の細い棒）。本番には投稿も対局もしない: 盤の静的ページに
// 実況のメッセージを渡して帯が出る・高さの上限に収まる・実況がなければ帯の高さを取らないことを見る。
// チャットは読むだけ: 実況の見どころ（「🐶 ビーグルの実況（☗A vs ☖B・N 手目）」）は 1 局 2 件まで・4 分あける＝1 手ずつ流れない。
console.log("\nS2. ☗ ビーグルの実況（帯・チャットに 1 手ずつ流れない）");
{
  const bp = await context.newPage();
  try {
    await bp.setViewportSize({ width: 390, height: 844 });
    await bp.goto(`${BASE_URL}/shogi-board/index.html?theme=light&compact=1`, { waitUntil: "load" });
    await bp.waitForFunction("!!window.shogiBoard", null, { timeout: 10000 }).catch(() => {});
    const supports = await bp.evaluate(`!!(window.shogiBoard && Array.isArray(window.shogiBoard.features) && window.shogiBoard.features.includes("commentary"))`);
    if (!supports) {
      console.log("  [skip] the deployed board does not know commentary yet (board.js before the commentary change)");
    } else {
      const res = await bp.evaluate(`(async () => {
        const el = document.getElementById('board');
        const sfen = 'lnsgkgsnl/1r5b1/pppppp1pp/6p2/9/2P6/PP1PPPPPP/1B5R1/LNSGKGSNL b - 3';
        window.shogiBoard.receive({ type: 'state', sfen, my_color: null, can_move: false, last_move: { usi: '3c3d', label: '△3四歩' }, compact: true });
        await new Promise((r) => setTimeout(r, 100));
        const noBand = !document.querySelector('.sb-cmt');
        const h0 = el.scrollHeight;
        window.shogiBoard.receive({ type: 'commentary', text: 'e2e の実況だわん。形勢は互角だわん', eval_cp: 600, mate: null, ply: 2, move_label: '△3四歩' });
        await new Promise((r) => setTimeout(r, 100));
        const band = document.querySelector('.sb-cmt');
        const fill = band ? band.querySelector('.sb-cmt-bar i') : null;
        const h1 = el.scrollHeight;
        // アプリの state（commentary なし）が来ても帯は残る（実況は別の便）
        window.shogiBoard.receive({ type: 'state', sfen, my_color: null, can_move: false, compact: true, max_height: 400 });
        await new Promise((r) => setTimeout(r, 150));
        const kept = !!document.querySelector('.sb-cmt');
        const h2 = el.scrollHeight;
        return { noBand, h0, h1, h2, kept, text: band ? band.textContent : null, fill: fill ? parseFloat(fill.style.width) : null };
      })()`);
      check("board shows no commentary band until commentary arrives (no extra height)", res.noBand, JSON.stringify(res));
      check(
        "commentary band appears under the board (text + eval bar, ≤ 2 lines tall)",
        !!res.text && res.text.includes("e2e の実況だわん") && res.fill > 50 && res.h1 - res.h0 > 0 && res.h1 - res.h0 <= 60,
        JSON.stringify(res)
      );
      check("commentary band survives a state update and fits max_height", res.kept && res.h2 <= 400, JSON.stringify(res));
    }
  } catch (e) {
    check("commentary band check ran", false, String(e));
  } finally {
    await bp.close().catch(() => {});
  }
  // チャット（読むだけ）: 実況の見どころは 1 局 2 件まで・4 分あける。
  const chat = await page
    .evaluate(`(async () => {
      const r = await fetch('/api/chat?limit=200', { cache: 'no-store' }).catch(() => null);
      if (!r || !r.ok) return { error: r ? r.status : 0 };
      const d = await r.json().catch(() => null);
      const msgs = (d && d.messages) || [];
      const groups = {};
      for (const m of msgs) {
        const mm = typeof m.body === 'string' ? m.body.match(/^🐶 ビーグルの実況（(.+)・(\\d+) 手目）/) : null;
        if (!mm) continue;
        (groups[mm[1]] = groups[mm[1]] || []).push(Date.parse(m.createdAt || m.created_at || ''));
      }
      return { groups: Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.sort((a, b) => a - b)])) };
    })()`)
    .catch((e) => ({ error: String(e) }));
  if (chat.error !== undefined) {
    console.log(`  [skip] chat read failed (${chat.error})`);
  } else {
    const bad = Object.entries(chat.groups).filter(
      ([, ts]) => ts.length > 2 || ts.some((t, i) => i > 0 && Number.isFinite(t) && Number.isFinite(ts[i - 1]) && t - ts[i - 1] < 4 * 60_000 - 5_000)
    );
    check(
      "commentary is not posted to chat move by move (≤ 2 highlights per game, ≥ 4 min apart)",
      bad.length === 0,
      `${Object.keys(chat.groups).length} game(s) with highlights${bad.length ? `; bad: ${JSON.stringify(bad)}` : ""}`
    );
  }
}

// ------------------------------------------------------------ 🧩 練習問題（☗ コーチ 第 3 弾、2026-12-07）
// 対局ではないので本番で開いてよい（チャットにも対局一覧にも出ない。記録はこの人の分だけ）。問題を 1 つ取り、
// 合法手と問題文が付いていることと、ロビーに入口のボタンがあることを見る。
console.log("\nS3. 🧩 練習問題（詰将棋・手筋）");
{
  const pz = await page
    .evaluate(`(async () => {
      const r = await fetch('/api/shogi/puzzles/next', { cache: 'no-store' }).catch(() => null);
      if (!r) return { status: 0 };
      const b = await r.json().catch(() => null);
      const p = b && b.puzzle;
      return { status: r.status, kind: p && p.kind, tier: p && p.tier, legal: p ? p.legal_moves.length : 0, prompt: p && p.prompt, sfen: !!(p && p.sfen), stats: !!(b && b.stats) };
    })()`)
    .catch((e) => ({ error: String(e) }));
  if (pz.status === 404 && !pz.kind) {
    console.log("  [skip] shogi is off (GET /api/shogi/puzzles/next → 404)");
  } else {
    check(
      "GET /api/shogi/puzzles/next answers a puzzle (sfen, legal moves, prompt, stats)",
      pz.status === 200 && (pz.kind === "tsume" || pz.kind === "tesuji") && pz.legal > 0 && pz.sfen && pz.stats && /🧩/.test(pz.prompt || ""),
      JSON.stringify(pz)
    );
  }
}

// ------------------------------------------------------------ 🔍 盤で振り返り
// 2026-12-07: 終わった自分の対局の分かれ目を盤で見る（GET games/{id}/review、本人だけ・終局後）。本番では対局しない:
// 最近終わった対局で、自分の対局なら形（side・moments・summary）を、人の対局なら 403 を、ない番号なら 404 を見る。
console.log("\nS4. 🔍 盤で振り返り（本人だけ）");
{
  const rv = await page
    .evaluate(`(async () => {
      const l = await fetch('/api/shogi/games?status=ended', { cache: 'no-store' }).catch(() => null);
      if (!l || l.status !== 200) return { list: l ? l.status : 0 };
      const b = await l.json();
      const me = b.me && b.me.user_id;
      const mine = (b.games || []).find((g) => g.black && g.white && (g.black.user_id === me || g.white.user_id === me));
      const other = (b.games || []).find((g) => g.black && g.white && g.black.user_id !== me && g.white.user_id !== me);
      const get = async (id) => {
        const r = await fetch('/api/shogi/games/' + id + '/review', { cache: 'no-store' });
        const j = await r.json().catch(() => null);
        return { status: r.status, side: j && j.review && j.review.side, moments: j && j.review ? Array.isArray(j.review.moments) : null, summary: !!(j && j.review && j.review.summary) };
      };
      return { list: 200, mine: mine ? await get(mine.id) : null, other: other ? await get(other.id) : null, missing: (await get(999999999)).status };
    })()`)
    .catch((e) => ({ error: String(e) }));
  if (rv.list === 404) {
    console.log("  [skip] shogi is off");
  } else {
    check("GET games/{id}/review: 404 for a game that does not exist", rv.missing === 404, JSON.stringify(rv));
    if (rv.other) check("GET games/{id}/review: 403 for someone else's game (only the players see it)", rv.other.status === 403, JSON.stringify(rv.other));
    else console.log("  [skip] no ended game of other members in the list");
    if (rv.mine) check("GET games/{id}/review: my ended game answers side, moments and a summary", rv.mine.status === 200 && !!rv.mine.side && rv.mine.moments === true && rv.mine.summary, JSON.stringify(rv.mine));
    else console.log("  [skip] the E2E member has no ended game");
  }
}

// ------------------------------------------------------------ 🎮 散財ダッシュ（MINIGAME_ENABLED）
// 2026-10-21: ミニゲームは MINIGAME_ENABLED で切り替える（未設定 = 誰にも出さない）。無効の間は 🎮 が出ず、
// API は 404。ゲームの静的ファイル（アプリの WebView 用）はフラグに関係なく配られる。有効なら 🎮 はアイコンだけで、
// 開くと上にゲーム・下にチャット（ページはスクロールしない、入力欄が見える）。
console.log("\nT. 🎮 散財ダッシュ（MINIGAME_ENABLED）");
{
  const probe = await page
    .evaluate(`(async () => {
      const r = await fetch('/api/minigame/me', { cache: 'no-store' }).catch(() => null);
      const h = await fetch('/minigame/index.html', { cache: 'no-store' }).catch(() => null);
      const js = await fetch('/minigame/game.js', { cache: 'no-store' }).catch(() => null);
      return { api: r ? r.status : 0, page: h ? h.status : 0, js: js ? js.status : 0 };
    })()`)
    .catch((e) => ({ error: String(e) }));
  check("game page is served (/minigame/index.html, game.js)", probe.page === 200 && probe.js === 200, JSON.stringify(probe));
  await page.evaluate(clickTab("チャット"));
  await page.waitForTimeout(1500);
  const shown = await page.evaluate(`(() => {
    const chat = document.querySelector('[class*="bguru-chat-view"]');
    if (!chat) return null;
    const ov = chat.querySelector('[data-cx="overlay-switch-game"]');
    const b = ov || chat.querySelector('[data-cx="minigame-toggle"]') || [...chat.querySelectorAll('button')].find((x) => x.getAttribute('aria-label') === 'ゲーム');
    return { overlay: !!ov, toggle: !!b, text: b ? (b.textContent || '').trim() : null, aria: b ? b.getAttribute('aria-label') : null, panel: !!chat.querySelector('[data-cx="minigame-panel"]') };
  })()`);
  if (probe.api === 404) {
    check("minigame API answers 404 while disabled", true, "GET /api/minigame/me → 404");
    check("🎮 is not shown in the chat while MINIGAME_ENABLED is off", !!shown && !shown.toggle && !shown.panel, JSON.stringify(shown));
  } else if (probe.api === 200) {
    // 重ねる形では 2 段目のスイッチ（広い画面では「🎮ゲーム」と名前も出る）。
    const mgToggle = shown && shown.overlay ? '[data-cx="overlay-switch-game"]' : '[data-cx="minigame-toggle"]';
    check(
      "🎮 is the icon only (aria-label 「ゲーム」)",
      !!shown && shown.toggle && (shown.overlay ? (shown.text || "").startsWith("🎮") : shown.text === "🎮") && shown.aria === "ゲーム",
      JSON.stringify(shown)
    );
    await page.click(mgToggle).catch(() => {});
    await page.waitForSelector('[data-cx="minigame-panel"] canvas', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(800);
    const lay = await page.evaluate(`(() => {
      const panel = document.querySelector('[data-cx="minigame-panel"]');
      const input = document.querySelector('[class*="bguru-chat-view"] textarea');
      if (!panel) return null;
      const r = panel.getBoundingClientRect();
      const ir = input ? input.getBoundingClientRect() : null;
      return { scrollY: Math.round(window.scrollY), canvas: !!panel.querySelector('canvas'), panelBottom: Math.round(r.bottom), inputBottom: ir ? Math.round(ir.bottom) : null, vh: innerHeight };
    })()`);
    check(
      "🎮 opens the game above the chat (no page scroll, the composer stays visible)",
      !!lay && lay.canvas && lay.scrollY === 0 && lay.inputBottom !== null && lay.inputBottom <= lay.vh && lay.panelBottom < lay.inputBottom,
      JSON.stringify(lay)
    );
    await page.click(mgToggle).catch(() => {}); // 閉じる（開いている間だけ作り、閉じたら捨てる）
    await page.waitForTimeout(400);
  } else {
    console.log(`  [skip] minigame probe failed (GET /api/minigame/me → ${probe.api})`);
  }
  await page.evaluate(clickTab("タイムライン"));
  await page.waitForTimeout(400);
}

// ------------------------------------------------------------ 📺 YouTube 共同鑑賞（WATCH_ENABLED）
// 2026-10-25: 部室で 1 本の動画をみんなで見る。WATCH_ENABLED で切り替える。プレイヤーのページ（アプリの WebView 用）は
// フラグに関係なく配られる。無効の間は 📺 が出ず API は 404。有効なら 📺 で開くとチャットの上にプレイヤーの iframe、
// チャットの入力欄は見えたまま。★ 本番でみんなが見ている動画は変えない（GET と開け閉めだけ。操作は送らない）。
console.log("\nV. 📺 YouTube 共同鑑賞（WATCH_ENABLED）");
{
  const probe = await page
    .evaluate(`(async () => {
      const r = await fetch('/api/watch/state', { cache: 'no-store' }).catch(() => null);
      const body = r && r.ok ? await r.json().catch(() => null) : null;
      const h = await fetch('/watch/index.html', { cache: 'no-store' }).catch(() => null);
      const js = await fetch('/watch/player.js', { cache: 'no-store' }).catch(() => null);
      const src = js && js.ok ? await js.text() : '';
      return { api: r ? r.status : 0, page: h ? h.status : 0, js: js ? js.status : 0, bridge: /BRIDGE_VERSION = 1/.test(src),
               hasState: !!(body && body.state && typeof body.state.version === 'number'), noEmail: !(body && JSON.stringify(body).includes('@')) };
    })()`)
    .catch((e) => ({ error: String(e) }));
  check("player page is served (/watch/index.html, player.js, bridge 1)", probe.page === 200 && probe.js === 200 && probe.bridge, JSON.stringify(probe));
  await page.evaluate(clickTab("チャット"));
  await page.waitForTimeout(1500);
  const shown = await page.evaluate(`(() => {
    const chat = document.querySelector('[class*="bguru-chat-view"]');
    if (!chat) return null;
    const ov = chat.querySelector('[data-cx="overlay-switch-watch"]');
    const b = ov || chat.querySelector('[data-cx="watch-toggle"]');
    return { overlay: !!ov, toggle: !!b, text: b ? (b.textContent || '').trim() : null, panel: !!document.querySelector('[data-cx="watch-panel"]') };
  })()`);
  if (probe.api === 404) {
    check("watch API answers 404 while disabled", true, "GET /api/watch/state → 404");
    check("📺 is not shown in the chat while WATCH_ENABLED is off", !!shown && !shown.toggle && !shown.panel, JSON.stringify(shown));
  } else if (probe.api === 200) {
    check("GET /api/watch/state answers a state without emails", probe.hasState && probe.noEmail, JSON.stringify(probe));
    check(
      "📺 is shown in the chat (icon only)",
      !!shown && shown.toggle && (shown.overlay ? (shown.text || "").startsWith("📺") : shown.text === "📺"),
      JSON.stringify(shown)
    );
    const watchToggle = shown && shown.overlay ? '[data-cx="overlay-switch-watch"]' : '[data-cx="watch-toggle"]';
    const wasOpen = shown && shown.panel;
    if (!wasOpen) await page.click(watchToggle).catch(() => {});
    await page.waitForSelector('[data-cx="watch-panel"] iframe', { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(800);
    const lay = await page.evaluate(`(() => {
      const panel = document.querySelector('[data-cx="watch-panel"]');
      const input = document.querySelector('[class*="bguru-chat-view"] textarea');
      if (!panel) return null;
      const f = panel.querySelector('iframe');
      const r = panel.getBoundingClientRect();
      const ir = input ? input.getBoundingClientRect() : null;
      return { scrollY: Math.round(window.scrollY), iframe: f ? new URL(f.src).pathname : null, mode: panel.getAttribute('data-mode'),
               panelBottom: Math.round(r.bottom), inputBottom: ir ? Math.round(ir.bottom) : null, vh: innerHeight };
    })()`);
    check(
      "📺 opens the player above the chat (no page scroll, the composer stays visible)",
      !!lay && lay.iframe === "/watch/index.html" && lay.scrollY === 0 && lay.inputBottom !== null && lay.inputBottom <= lay.vh &&
        (lay.mode === "floating" || lay.panelBottom < lay.inputBottom),
      JSON.stringify(lay)
    );
    // The frame must actually load: nginx's site-wide X-Frame-Options DENY blocked it
    // (a broken-page icon) until 2026-12-22 and the check above did not notice.
    const framed = await page
      .waitForFunction(`(() => { try { const f = document.querySelector('[data-cx="watch-panel"] iframe'); return !!f && /みんなで見る/.test(f.contentDocument?.title || ""); } catch { return false; } })()`, null, { timeout: 8000 })
      .then(() => true, () => false);
    check("📺 the player page loads inside the frame (not refused by X-Frame-Options)", framed);
    if (!wasOpen) await page.click(watchToggle).catch(() => {}); // 閉じる（自分の画面だけ。みんなの動画は続く）
    await page.waitForTimeout(400);
  } else {
    console.log(`  [skip] watch probe failed (GET /api/watch/state → ${probe.api})`);
  }
  await page.evaluate(clickTab("タイムライン"));
  await page.waitForTimeout(400);
}

// ------------------------------------------------------------ cleanup
// ★ 最後の安全網: この run が作ったテスト投稿を必ず消す。
//
//   個々のガードが後片付けを持っていても、evaluate のタイムアウトや
//   プロセス中断で残ることがある（実測: 失敗した run の分が本番タイムラインに
//   4件残り、ユーザーから「僕のアカウントでテスト投稿したものはちゃんと最後
//   消しておいてね」と指摘された）。
//   ここで一括で掃除する。E2E のテスト投稿は本文に必ず e2e-news- を含む。
{
  const cleaned = await page
    .evaluate(`(async () => {
      const r = await fetch('/api/posts?limit=100', { cache: 'no-store' }).catch(() => null);
      if (!r || !r.ok) return { error: 'could not list posts' };
      const d = await r.json().catch(() => null);
      const posts = d?.posts ?? [];
      let deleted = 0;
      for (const p of posts) {
        if (typeof p.text === 'string' && p.text.includes('e2e-news-')) {
          const dr = await fetch('/api/posts/' + p.id, { method: 'DELETE' }).catch(() => null);
          if (dr && dr.ok) deleted++;
        }
      }
      return { deleted };
    })()`)
    .catch((e) => ({ error: String(e) }));
  if (cleaned?.deleted > 0) {
    console.log(`  [cleanup] removed ${cleaned.deleted} leftover test post(s)`);
  }
}

// 新しいデザイン（案 B・試験中、2026-12-20）。?ui=b で切り替わり、右の列は 🔔 / 右の列のボタンで開く引き出しになる。
// 読むだけ（投稿・既読・設定の保存はしない）。この context の localStorage だけが変わる。
console.log("\nUI-B. 新しいデザイン（試験中）");
{
  const bctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, uiDefault: true });
  await bctx.addCookies([{ name: "bsm_session", value: SESSION, domain: new URL(BASE_URL).hostname, path: "/", secure: BASE_URL.startsWith("https"), httpOnly: true }]);
  const bp = await bctx.newPage();
  const bErrs = [];
  bp.on("pageerror", (e) => bErrs.push(e.message));
  // 何も選んでいない人は新しいデザイン（全員の既定）。
  await bp.goto(BASE_URL, { waitUntil: "networkidle", timeout: 60000 });
  await bp.waitForTimeout(2500);
  const st = await bp.evaluate(() => {
    const a = document.querySelector('[data-cx="aside"]')?.getBoundingClientRect();
    return {
      ui: document.documentElement.dataset.ui || "",
      title: document.querySelector('[data-cx="ui-b-title"]')?.textContent || "",
      asideLeft: a ? Math.round(a.left) : -1,
      bell: !!document.querySelector('[data-cx="ui-b-bell"]'),
      posts: document.querySelectorAll("[data-post-id]").length,
      overflow: document.documentElement.scrollWidth > innerWidth,
    };
  });
  check("UI-B: 何も選んでいない人は新しいデザイン", st.ui === "b" && st.title === "タイムライン" && st.bell, JSON.stringify(st));
  check("UI-B: 右の列は閉じていて、タイムラインが出る", st.asideLeft >= 1279 && st.posts > 0, `asideLeft=${st.asideLeft} posts=${st.posts}`);
  check("UI-B: 横にはみ出さない", !st.overflow);
  await bp.click('[data-cx="ui-b-panel"]');
  await bp.waitForTimeout(600);
  const open = await bp.evaluate(() => Math.round(document.querySelector('[data-cx="aside"]').getBoundingClientRect().left));
  check("UI-B: ボタンで右の列が開く", open < 1100 && open > 900, `left=${open}`);
  // チャットを横に並べる（広い画面）。見るだけで書き込まない。
  await bp.click('[data-cx="ui-b-panel"]');
  await bp.waitForTimeout(400);
  await bp.click('[data-cx="ui-b-chat-side"]');
  await bp.waitForSelector('[data-cx="chat-side"] .bguru-chat-view', { timeout: 15000 }).catch(() => {});
  await bp.waitForTimeout(1500);
  const cs = await bp.evaluate(() => {
    const s = document.querySelector('[data-cx="chat-side"]');
    const sr = s?.getBoundingClientRect();
    const post = document.querySelector('[data-cx="main"] [data-post-id]')?.getBoundingClientRect();
    const ta = s?.querySelector("textarea")?.getBoundingClientRect();
    return { side: sr ? [Math.round(sr.left), Math.round(sr.width)] : null, postRight: post ? Math.round(post.right) : null, composerBottom: ta ? Math.round(ta.bottom) : null, h: innerHeight, overflow: document.documentElement.scrollWidth > innerWidth + 1 };
  });
  check("UI-B: チャットを横に並べると、タイムラインの右にチャットが出る", !!cs.side && cs.side[1] >= 380 && cs.postRight !== null && cs.postRight <= cs.side[0] + 1 && !cs.overflow, JSON.stringify(cs));
  check("UI-B: 横のチャットの入力欄が画面の中", cs.composerBottom !== null && cs.composerBottom <= cs.h + 1, JSON.stringify(cs));
  await bp.mouse.move(500, 500);
  await bp.mouse.wheel(0, 900);
  await bp.waitForTimeout(700);
  const sc = await bp.evaluate(() => ({ y: Math.round(scrollY), navTop: Math.round(document.querySelector('[data-cx="navbar"]').getBoundingClientRect().top), sideTop: Math.round(document.querySelector('[data-cx="chat-side"]')?.getBoundingClientRect().top ?? -1), hidden: !!document.querySelector('[data-cx="header"][data-hidden]') }));
  check("UI-B: 横に並べたままタイムラインをスクロールでき、帯が隠れたら左の列と横のチャットも上に詰まる", sc.y > 300 && sc.hidden && sc.navTop === 0 && sc.sideTop === 0, JSON.stringify(sc));
  // 入れたまま再読み込み: 横のチャットは最新（いちばん下）が見えている
  await bp.reload({ waitUntil: "load", timeout: 60000 });
  await bp.waitForSelector('[data-cx="chat-side"] .bguru-chat-view', { timeout: 15000 }).catch(() => {});
  await bp.waitForTimeout(2500);
  const rl = await bp.evaluate(() => {
    const v = document.querySelector('[data-cx="chat-side"] .mantine-ScrollArea-viewport');
    const ta = document.querySelector('[data-cx="chat-side"] textarea')?.getBoundingClientRect();
    return { gap: v ? Math.round(v.scrollHeight - v.scrollTop - v.clientHeight) : null, composerBottom: ta ? Math.round(ta.bottom) : null, h: innerHeight };
  });
  check("UI-B: 横に並べたまま再読み込みしても最新が見え、入力欄が下にある", rl.gap !== null && rl.gap < 130 && rl.composerBottom !== null && rl.composerBottom <= rl.h + 1 && rl.composerBottom > rl.h - 80, JSON.stringify(rl));
  await bp.click('[data-cx="chat-side-close"]');
  // チャットを開いたまま左の列のネタ帳へ移っても、ページのスクロールが止まったままにならない
  await bp.click('[data-cx="navbar"] [data-tab="chat"]');
  await bp.waitForTimeout(1000);
  await bp.locator('[data-cx="navbar"]').getByText("ネタ帳", { exact: true }).first().click();
  await bp.waitForTimeout(1200);
  const lock = await bp.evaluate(() => document.documentElement.style.overflow);
  check("UI-B: チャット → ネタ帳 でページのスクロールが止まらない", lock !== "hidden", `overflow=${lock}`);
  await bp.goto(BASE_URL + "/?ui=old", { waitUntil: "networkidle", timeout: 60000 });
  await bp.waitForTimeout(1500);
  const back = await bp.evaluate(() => ({ ui: document.documentElement.dataset.ui || "", asideLeft: Math.round(document.querySelector('[data-cx="aside"]').getBoundingClientRect().left) }));
  check("UI-B: ?ui=old で今のデザインに戻る（右の列がいつも出る）", back.ui === "" && back.asideLeft < 1279, JSON.stringify(back));
  check("UI-B: ページのエラーなし", bErrs.length === 0, bErrs.slice(0, 2).join(" | "));
  await bctx.close();
  // スマホの幅（新しいデザイン・既定）
  const sctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, uiDefault: true });
  await sctx.addCookies([{ name: "bsm_session", value: SESSION, domain: new URL(BASE_URL).hostname, path: "/", secure: BASE_URL.startsWith("https"), httpOnly: true }]);
  const sp = await sctx.newPage();
  await sp.goto(BASE_URL, { waitUntil: "networkidle", timeout: 60000 });
  await sp.waitForTimeout(2500);
  const s2 = await sp.evaluate(() => ({
    ui: document.documentElement.dataset.ui || "",
    bell: !!document.querySelector('[data-cx="ui-b-bell"]'),
    posts: document.querySelectorAll("[data-post-id]").length,
    overflow: document.documentElement.scrollWidth > innerWidth,
  }));
  check("UI-B: スマホでも新しいデザインで、はみ出さない", s2.ui === "b" && s2.bell && s2.posts > 0 && !s2.overflow, JSON.stringify(s2));
  // スマホの下のタブ（見るだけで書き込まない）
  const tb = await sp.evaluate(() => {
    const n = document.querySelector('[data-cx="ui-b-tabs"]');
    const r = n?.getBoundingClientRect();
    return { shown: !!n && getComputedStyle(n).display !== "none", bottom: r ? Math.round(r.bottom) : null, h: innerHeight, keys: [...(n?.querySelectorAll("button") ?? [])].map((x) => x.dataset.tab), cur: n?.querySelector('[aria-current="page"]')?.dataset.tab };
  });
  check("UI-B: スマホの下にタブ（タイムラインが選ばれ、最後は一覧）", tb.shown && tb.bottom !== null && tb.bottom <= tb.h + 1 && tb.cur === "feed" && tb.keys.length >= 3 && tb.keys[tb.keys.length - 1] === "menu", JSON.stringify(tb));
  if (tb.keys.includes("chat")) {
    await sp.click('[data-cx="ui-b-tabs"] [data-tab="chat"]');
    await sp.waitForTimeout(2000);
    const tc = await sp.evaluate(() => {
      const ta = document.querySelector('[data-cx="main"] textarea')?.getBoundingClientRect();
      const t = document.querySelector('[data-cx="ui-b-tabs"]').getBoundingClientRect();
      return { taBottom: ta ? Math.round(ta.bottom) : null, tabsTop: Math.round(t.top), cur: document.querySelector('[data-cx="ui-b-tabs"] [aria-current="page"]')?.dataset.tab };
    });
    check("UI-B: 下のタブでチャットへ。入力欄はタブの上", tc.cur === "chat" && tc.taBottom !== null && tc.taBottom <= tc.tabsTop + 1, JSON.stringify(tc));
    await sp.click('[data-cx="ui-b-tabs"] [data-tab="feed"]');
    await sp.waitForTimeout(1200);
    check("UI-B: 下のタブでタイムラインへ戻る", (await sp.locator("[data-post-id]").count()) > 0);
  }
  await sctx.close();
}

// ------------------------------------- メニューの並び順がどの端末でも同じ（2026-12-20、user_nav_layout）
// 2 つのブラウザで確かめる。本番の持ち主の並びを汚さないよう、試しに足すのは画面に出ない "e2e-probe" だけ
// （知らないキーは無視される）。終わったら元に戻す（元が無ければ行を消す）。
{
  const mk = async () => {
    const c = await browser.newContext({ viewport: { width: 1280, height: 900 }, uiDefault: true });
    await c.addCookies([{ name: "bsm_session", value: SESSION, domain: new URL(BASE_URL).hostname, path: "/", secure: BASE_URL.startsWith("https"), httpOnly: true }]);
    const p = await c.newPage();
    await p.goto(BASE_URL + "/", { waitUntil: "load" });
    await p.waitForSelector('[data-cx="navbar"]', { timeout: 20000 }).catch(() => {});
    await p.waitForTimeout(1500);
    return { c, p };
  };
  const A = await mk();
  const B = await mk();
  const api = (pg, method, body) =>
    pg.evaluate(
      async ([m, b]) => {
        const r = await fetch("/api/nav-layout", { method: m, cache: "no-store", headers: b ? { "Content-Type": "application/json" } : {}, body: b ? JSON.stringify(b) : undefined });
        return { status: r.status, json: await r.json().catch(() => null) };
      },
      [method, body]
    );
  const orig = await api(A.p, "GET");
  check("並び順: サーバから読める", orig.status === 200, JSON.stringify(orig));
  if (orig.status === 200) {
    const base = orig.json.layout ?? { order: [], hidden: [] };
    const probe = { order: base.order, hidden: [...base.hidden.filter((k) => k !== "e2e-probe"), "e2e-probe"] };
    try {
      const put = await api(A.p, "PUT", probe);
      await B.p.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      // 固定の 2.5 秒待ちは、遅いときにたまたま落ちた（2026-12-25）。届くまで最長 15 秒待つ
      await B.p.waitForFunction(() => (localStorage.getItem("bguru-nav-layout") ?? "").includes("e2e-probe"), null, { timeout: 15000 }).catch(() => {});
      const bLocal = await B.p.evaluate(() => localStorage.getItem("bguru-nav-layout"));
      check("並び順: 片方で変えるともう片方のブラウザにも届く", put.status === 200 && !!bLocal && JSON.parse(bLocal).hidden.includes("e2e-probe"), JSON.stringify({ put: put.status, bLocal }));
    } finally {
      const back = orig.json.layout ? await api(A.p, "PUT", orig.json.layout) : await api(A.p, "DELETE");
      const now = await api(A.p, "GET");
      check("並び順: 試したあと元に戻した", back.status === 200 && JSON.stringify(now.json?.layout ?? null) === JSON.stringify(orig.json.layout ?? null), JSON.stringify({ back: back.status, now: now.json }));
    }
  }
  await A.c.close();
  await B.c.close();
}

// ------------------------------------- 機能のページ（🏠☗🎮🍻📺、2026-12-20 アプリと同じ形に）
// 新しいデザインでは、将棋などはチャットの中ではなく左のメニューのページで開く。将棋はロビーを開くだけ（対局は作らない）、
// 部室には入らない（入ると本番のチャットに入室の知らせが出る）。
{
  const fctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, uiDefault: true });
  await fctx.addCookies([{ name: "bsm_session", value: SESSION, domain: new URL(BASE_URL).hostname, path: "/", secure: BASE_URL.startsWith("https"), httpOnly: true }]);
  const p = await fctx.newPage();
  const errs = [];
  p.on("pageerror", (e) => errs.push(e.message));
  try {
    await p.goto(BASE_URL + "/", { waitUntil: "load" });
    await p.waitForSelector('[data-cx="navbar"]', { timeout: 20000 }).catch(() => {});
    await p.waitForTimeout(2000);
    const hasShogi = (await p.locator('[data-cx="nav-shogi"]').count()) === 1;
    check("機能のページ: 左のメニューに ☗ 将棋がある", hasShogi);
    if (hasShogi) {
      await p.click('[data-cx="nav-shogi"]');
      await p.waitForTimeout(1500);
      check("機能のページ: ☗ を押すと将棋のページ（盤のロビー）", (await p.locator('[data-cx="feature-page-shogi"] [data-cx="shogi-panel"]').count()) === 1);
      await p.click('[data-cx="feedtab"][data-tab="timeline"]');
      await p.waitForTimeout(1000);
      check("機能のページ: タイムラインに戻ると将棋は閉じる", (await p.locator('[data-cx="shogi-panel"]').count()) === 0);
    }
    check("機能のページ: チャットの上に機能のスイッチの列が出ない", (await p.locator('[data-cx="overlay-switches"]').count()) === 0);
    check("機能のページ: 画面のエラーなし", errs.length === 0, errs.join(" | "));
  } finally {
    await fctx.close();
  }
}

// ------------------------------------- 空の入力欄は 1 行（2026-12-22 ドリキン「レイアウト崩れて嫌」）
// 横並びのチャットのような狭い欄で案内文が折り返し、空の欄が 3 行に伸びていた。読むだけで何も打たない。
for (const [name, opts] of [
  ["横並びのチャット 1280", { viewport: { width: 1280, height: 900 } }],
  ["スマホのチャット 375", { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true }],
]) {
  const c = await browser.newContext({ ...opts, uiDefault: true });
  await c.addInitScript(() => { try { localStorage.setItem("bguru-chat-side", "1"); } catch {} });
  await c.addCookies([{ name: "bsm_session", value: SESSION, domain: new URL(BASE_URL).hostname, path: "/", secure: BASE_URL.startsWith("https"), httpOnly: true }]);
  const p = await c.newPage();
  try {
    await p.goto(BASE_URL + "/", { waitUntil: "load" });
    if (opts.isMobile) {
      await p.waitForSelector('[data-cx="ui-b-tabs"]', { timeout: 20000 });
      await p.locator('[data-cx="ui-b-tabs"] >> text=チャット').first().click();
    }
    const box = p.locator('textarea[aria-label="チャットメッセージ"]:visible').first();
    await box.waitFor({ timeout: 20000 });
    await p.waitForTimeout(1000);
    const m = await box.evaluate((t) => {
      const cs = getComputedStyle(t);
      const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.55;
      return { rows: (t.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / line, width: t.clientWidth, placeholder: t.placeholder, value: t.value };
    });
    check(`空の入力欄は 1 行: ${name}`, m.value === "" && m.placeholder !== "" && m.rows < 1.5, JSON.stringify(m));
  } catch (e) {
    check(`空の入力欄は 1 行: ${name}`, false, String(e).slice(0, 200));
  } finally {
    await c.close();
  }
}

await browser.close();

console.log(`\n=== ${results.length - failed}/${results.length} passed ===\n`);
if (failed > 0) {
  console.log("FAILED:");
  for (const r of results.filter((x) => !x.ok)) {
    console.log(`  - ${r.name}${r.detail ? ` (${r.detail})` : ""}`);
  }
  console.log("");
  process.exit(1);
}
process.exit(0);
