#!/usr/bin/env node
/* ☗ ビーグルの頭の自己対局（強さを測る。本番では使わない）。
 *
 *   node scripts/shogi-selfplay.mjs --a new --b old --ms 500 --games 32 --par 8
 *   node scripts/shogi-selfplay.mjs --levels --ms 300 --games 8     … level 1〜10 の隣どうし
 *
 * 指し手: new = src/lib/shogi-engine.ts の全力、new:L5 = level 5、old = 旧エンジン（scripts/shogi-selfplay/engine-v1.ts、
 *   本番と同じ maxDepth 3・乱れ 18）、old:d4 = 旧エンジンの深さ 4。
 * 序盤の手順（下の OPENINGS）ごとに先後を入れ替えて 2 局ずつ。終わり: 合法手なし（詰み）= 負け、同じ局面 4 回 = 千日手（引き分け）、
 *   320 手 = 引き分け。合法かは旧エンジンの合法手生成で確かめる（tsshogi と一致することはテストで確かめている）。
 * 両者は別々に読み込む（置換表を分ける）。束ねるのは rolldown（build-shogi-beagle-worker.mjs と同じ）。 */
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { mkdtempSync, copyFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 序盤の手順（先手・後手の順の USI）。いろいろな形から始める。 */
const OPENINGS = [
  ["7g7f", "3c3d"], ["2g2f", "8c8d"], ["7g7f", "8c8d"], ["2g2f", "3c3d"],
  ["5g5f", "3c3d"], ["6g6f", "3c3d"], ["7g7f", "4c4d"], ["2g2f", "4c4d"],
  ["7g7f", "5c5d"], ["3g3f", "8c8d"], ["7g7f", "3c3d", "8h2b+", "3a2b"], ["7g7f", "3c3d", "2g2f", "4c4d"],
  ["7g7f", "3c3d", "6g6f", "8c8d"], ["2g2f", "8c8d", "2f2e", "8d8e"], ["7g7f", "8c8d", "7i6h", "3c3d"], ["5g5f", "5c5d"],
  ["1g1f", "3c3d"], ["9g9f", "8c8d"], ["7g7f", "6c6d"], ["2g2f", "3c3d", "7g7f", "4c4d"],
];
const INITIAL = "lnsgkgsnl/1r5b1/ppppppppp/9/9/9/PPPPPPPPP/1B5R1/LNSGKGSNL b - 1";

// ───────────── SFEN を 1 手進める（自己対局の盤面管理だけ）
const FILES = "987654321", RANKS = "abcdefghi";
function parse(sfen) {
  const [b, side, hand] = sfen.split(" ");
  const board = [];
  for (const row of b.split("/")) {
    let promo = false;
    for (const ch of row) {
      if (ch === "+") { promo = true; continue; }
      if (/[1-9]/.test(ch)) { for (let i = 0; i < +ch; i++) board.push(""); continue; }
      board.push((promo ? "+" : "") + ch);
      promo = false;
    }
  }
  const h = {};
  if (hand !== "-") {
    let n = 0;
    for (const ch of hand) {
      if (/[0-9]/.test(ch)) { n = n * 10 + +ch; continue; }
      h[ch] = (h[ch] ?? 0) + (n || 1);
      n = 0;
    }
  }
  return { board, side, hand: h };
}
function serialize({ board, side, hand }, ply) {
  const rows = [];
  for (let r = 0; r < 9; r++) {
    let s = "", e = 0;
    for (let c = 0; c < 9; c++) {
      const p = board[r * 9 + c];
      if (!p) { e++; continue; }
      if (e) { s += e; e = 0; }
      s += p;
    }
    if (e) s += e;
    rows.push(s);
  }
  let hs = "";
  for (const ch of "RBGSNLPrbgsnlp") if (hand[ch]) hs += (hand[ch] > 1 ? hand[ch] : "") + ch;
  return `${rows.join("/")} ${side} ${hs || "-"} ${ply}`;
}
const sq = (s) => RANKS.indexOf(s[1]) * 9 + FILES.indexOf(s[0]);
function applyUsi(sfen, usi, ply) {
  const st = parse(sfen);
  const black = st.side === "b";
  if (usi[1] === "*") {
    const t = black ? usi[0] : usi[0].toLowerCase();
    st.board[sq(usi.slice(2, 4))] = t;
    st.hand[t]--;
  } else {
    const from = sq(usi.slice(0, 2)), to = sq(usi.slice(2, 4));
    const cap = st.board[to];
    if (cap) {
      let t = cap.replace("+", "");
      t = black ? t.toUpperCase() : t.toLowerCase();
      st.hand[t] = (st.hand[t] ?? 0) + 1;
    }
    let p = st.board[from];
    if (usi.endsWith("+")) p = "+" + p;
    st.board[to] = p;
    st.board[from] = "";
  }
  st.side = black ? "w" : "b";
  return serialize(st, ply);
}

// ───────────── 指し手
function makePlayer(spec, mods, ms) {
  const [kind, arg] = spec.split(":");
  if (kind === "old") {
    const depth = arg?.startsWith("d") ? +arg.slice(1) : 3;
    return { name: spec, reset() {}, move: (sfen) => mods.old.beagleSearch(sfen, { timeMs: ms, maxDepth: depth }) };
  }
  const eng = mods.next();
  const level = arg?.startsWith("L") ? +arg.slice(1) : undefined;
  return {
    name: spec,
    reset: () => eng.clearEngineCache(),
    move: (sfen) => eng.beagleSearch(sfen, level ? { timeMs: ms, level } : { timeMs: ms }),
  };
}

function playGame(black, white, opening, ms, legalOf) {
  black.reset();
  white.reset();
  let sfen = INITIAL;
  let ply = 1;
  const seen = new Map();
  const stats = { [black.name + "#b"]: { depth: 0, n: 0 }, [white.name + "#w"]: { depth: 0, n: 0 } };
  for (const u of opening) sfen = applyUsi(sfen, u, ++ply);
  for (;;) {
    const key = sfen.split(" ").slice(0, 3).join(" ");
    const c = (seen.get(key) ?? 0) + 1;
    seen.set(key, c);
    if (c >= 4) return { result: 0.5, why: "千日手", plies: ply, stats };
    if (ply > 320) return { result: 0.5, why: "手数", plies: ply, stats };
    const blackToMove = sfen.split(" ")[1] === "b";
    const legal = legalOf(sfen);
    if (legal.length === 0) return { result: blackToMove ? 0 : 1, why: "詰み", plies: ply, stats };
    const p = blackToMove ? black : white;
    const r = p.move(sfen);
    const st = stats[p.name + (blackToMove ? "#b" : "#w")];
    st.depth += r.depth;
    st.n++;
    if (!r.usi || !legal.includes(r.usi)) return { result: blackToMove ? 0 : 1, why: `反則 ${r.usi}`, plies: ply, stats };
    sfen = applyUsi(sfen, r.usi, ++ply);
  }
}

// ───────────── worker: 割り当てられた対局を指す
if (!isMainThread) {
  const { files, jobs, ms } = workerData;
  const req = createRequire(import.meta.url);
  const old = req(files.old);
  let k = 0;
  const mods = { old, next: () => req(files.news[k++ % files.news.length]) };
  for (const job of jobs) {
    // 毎局、指し手を作り直す（new は 2 つの別の読み込みを交互に使う）
    k = 0;
    const a = makePlayer(job.a, mods, ms);
    const b = makePlayer(job.b, mods, ms);
    const [black, white] = job.aBlack ? [a, b] : [b, a];
    const g = playGame(black, white, job.opening, ms, (s) => old.engineLegalUsi(s, true));
    const scoreA = job.aBlack ? g.result : 1 - g.result;
    const sa = g.stats[a.name + (job.aBlack ? "#b" : "#w")];
    const sb = g.stats[b.name + (job.aBlack ? "#w" : "#b")];
    parentPort.postMessage({ job, scoreA, why: g.why, plies: g.plies, depthA: sa.depth / Math.max(1, sa.n), depthB: sb.depth / Math.max(1, sb.n) });
  }
  parentPort.postMessage({ done: true });
} else {
  const args = process.argv.slice(2);
  const opt = (name, def) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : def;
  };
  const ms = +opt("ms", 500);
  const games = +opt("games", 32);
  const par = +opt("par", 8);
  const levels = args.includes("--levels");

  const { build } = await import("rolldown");
  const dir = mkdtempSync(path.join(tmpdir(), "bguru-shogi-selfplay-"));
  const bundle = async (src, name) => {
    const tmpTs = path.join(dir, name + ".ts");
    copyFileSync(src, tmpTs);
    const res = await build({ input: tmpTs, platform: "node", write: false, output: { format: "cjs" } });
    const out = path.join(dir, name + ".cjs");
    writeFileSync(out, res.output[0].code);
    return out;
  };
  const files = {
    old: await bundle(path.join(root, "scripts/shogi-selfplay/engine-v1.ts"), "old"),
    news: [await bundle(path.join(root, "src/lib/shogi-engine.ts"), "newA"), await bundle(path.join(root, "src/lib/shogi-engine.ts"), "newB")],
  };

  const pairs = levels
    ? Array.from({ length: 9 }, (_, i) => [`new:L${i + 2}`, `new:L${i + 1}`])
    : [[opt("a", "new"), opt("b", "old")]];
  const jobs = [];
  for (const [a, b] of pairs) {
    for (let g = 0; g < games; g++) {
      jobs.push({ a, b, opening: OPENINGS[Math.floor(g / 2) % OPENINGS.length], aBlack: g % 2 === 0 });
    }
  }
  const t0 = Date.now();
  const results = [];
  const buckets = Array.from({ length: Math.min(par, jobs.length) }, () => []);
  jobs.forEach((j, i) => buckets[i % buckets.length].push(j));
  await Promise.all(
    buckets.map(
      (bjobs) =>
        new Promise((resolve, reject) => {
          const w = new Worker(fileURLToPath(import.meta.url), { workerData: { files, jobs: bjobs, ms } });
          w.on("message", (m) => {
            if (m.done) return resolve();
            results.push(m);
            const r = m.scoreA === 1 ? "勝" : m.scoreA === 0 ? "負" : "分";
            console.log(`${m.job.a} vs ${m.job.b} (${m.job.aBlack ? "先" : "後"}) ${r} ${m.why} ${m.plies}手 深さ ${m.depthA.toFixed(1)}/${m.depthB.toFixed(1)}`);
          });
          w.on("error", reject);
        })
    )
  );
  console.log(`\n=== ${ms}ms/手、${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
  for (const [a, b] of pairs) {
    const rs = results.filter((r) => r.job.a === a && r.job.b === b);
    const w = rs.filter((r) => r.scoreA === 1).length, l = rs.filter((r) => r.scoreA === 0).length, d = rs.length - w - l;
    const pts = rs.reduce((s, r) => s + r.scoreA, 0);
    const avg = (f) => (rs.reduce((s, r) => s + f(r), 0) / Math.max(1, rs.length)).toFixed(1);
    console.log(`${a} vs ${b}: ${w}勝 ${l}敗 ${d}分（${rs.length} 局）得点率 ${((100 * pts) / Math.max(1, rs.length)).toFixed(0)}%  平均の深さ ${avg((r) => r.depthA)} / ${avg((r) => r.depthB)}  平均手数 ${avg((r) => r.plies)}`);
  }
}
