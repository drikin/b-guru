#!/usr/bin/env node
/* ☗ 練習問題（詰将棋・手筋）を作る。本番では使わない。出力は src/lib/shogi-coach/problems.json（コミットする）。
 *
 *   node scripts/shogi-problems.mjs --minutes 20 --par 8 [--append]
 *
 * 中身は scripts/shogi-problems/gen.ts（rolldown で束ねて worker_threads で並べる）。同じ局面は 1 つだけ残す。 */
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(root, "src/lib/shogi-coach/problems.json");

if (!isMainThread) {
  const { file, seed0, until } = workerData;
  const gen = createRequire(import.meta.url)(file);
  let s = seed0 >>> 0;
  const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  let g = seed0;
  while (Date.now() < until) {
    gen.playGame(g++, (p) => parentPort.postMessage({ p }), rand);
  }
  parentPort.postMessage({ done: true });
} else {
  const args = process.argv.slice(2);
  const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
  const minutes = +opt("minutes", 20);
  const par = +opt("par", 8);
  const { build } = await import("rolldown");
  const dir = mkdtempSync(path.join(tmpdir(), "bguru-shogi-problems-"));
  const res = await build({ input: path.join(root, "scripts/shogi-problems/gen.ts"), platform: "node", write: false, output: { format: "cjs" } });
  const file = path.join(dir, "gen.cjs");
  writeFileSync(file, res.output[0].code);
  const until = Date.now() + minutes * 60_000;
  const prev = args.includes("--append") && existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : [];
  const byKey = new Map(prev.map((p) => [p.sfen.split(" ").slice(0, 3).join(" "), p]));
  let added = 0;
  await Promise.all(
    Array.from({ length: par }, (_, i) =>
      new Promise((resolve, reject) => {
        const w = new Worker(fileURLToPath(import.meta.url), { workerData: { file, seed0: (Date.now() % 100000) * 31 + i * 7919, until } });
        w.on("message", (m) => {
          if (m.done) return resolve();
          const k = m.p.sfen.split(" ").slice(0, 3).join(" ");
          if (!byKey.has(k)) { byKey.set(k, m.p); added++; }
        });
        w.on("error", reject);
        w.on("exit", () => resolve());
      })
    )
  );
  const all = [...byKey.values()];
  writeFileSync(OUT, JSON.stringify(all, null, 0).replace(/\},\{/g, "},\n{") + "\n");
  const count = (f) => all.filter(f).length;
  console.log(`problems: ${all.length} (+${added}) — tsume 1:${count((p) => p.kind === "tsume" && p.n === 1)} 3:${count((p) => p.kind === "tsume" && p.n === 3)} 5:${count((p) => p.kind === "tsume" && p.n === 5)} 7:${count((p) => p.kind === "tsume" && p.n === 7)} tesuji:${count((p) => p.kind === "tesuji")}`);
}
