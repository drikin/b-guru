/* ☗ ビーグルの探索を動かす worker_threads の入口。scripts/build-shogi-beagle-worker.mjs が
 * これと shogi-engine.ts を 1 つの JS に束ね、shogi-beagle-worker.generated.ts（文字列）にする。
 * サーバはその文字列を `new Worker(src, { eval: true })` で動かす（Next の束ね方に左右されない）。
 * 受け取る: { id, sfen, opts, kind? }（kind = "analyze" ならコーチ用の分析、省けば 1 手を選ぶ探索）、
 * 返す: { id, ok: true, result } か { id, ok: false, error }。置換表は worker の中で持ち越す。 */
import { parentPort } from "node:worker_threads";
import { analyze, beagleSearch, type AnalyzeOptions, type BeagleSearchOptions } from "./shogi-engine";

type Msg =
  | { id: number; kind?: "search"; sfen: string; opts: BeagleSearchOptions }
  | { id: number; kind: "analyze"; sfen: string; opts: AnalyzeOptions };

parentPort?.on("message", (msg: Msg) => {
  try {
    const result = msg.kind === "analyze" ? analyze(msg.sfen, msg.opts) : beagleSearch(msg.sfen, msg.opts);
    parentPort?.postMessage({ id: msg.id, ok: true, result });
  } catch (e) {
    parentPort?.postMessage({ id: msg.id, ok: false, error: String((e as Error)?.message ?? e) });
  }
});
