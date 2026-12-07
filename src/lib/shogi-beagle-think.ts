/* ☗ ビーグルが 1 手を考える（探索を別スレッドで動かし、選んだ手を tsshogi で確かめる）。
 *
 *   - 探索は worker_threads の別スレッド（イベントループを止めない）。worker は 1 つ（ビーグル戦はサイト全体で 1 局）。
 *   - 1 手の考える時間には上限（thinkBudgetMs）。worker が落ちた・返事が来ないときは、
 *     その場で「1 手読み＋取り合い」のすぐ指せる手（取る手優先、100ms まで）を選ぶ。
 *   - 選んだ手は必ず shogi-rules（tsshogi）の合法手に入っているか確かめる。入っていなければ
 *     すぐ指せる手 → tsshogi の合法手から取る手 → どれか、の順に選び直す（反則をしない）。
 *   - テスト（vitest）や SHOGI_BEAGLE_INLINE=1 では worker を使わず、同じ探索をその場で動かす。 */
import { Worker } from "node:worker_threads";
import { Position } from "tsshogi";
import {
  analyze,
  beagleQuickMove,
  beagleSearch,
  type AnalyzeOptions,
  type AnalyzeResult,
  type BeagleSearchOptions,
  type BeagleSearchResult,
} from "./shogi-engine";
import { legalMovesOf } from "./shogi-rules";
import { tsumeStep, TsumeBudget, TSUME_DEFAULT_NODES, type TsumeStep } from "./shogi-coach/tsume";
import { BEAGLE_WORKER_SRC } from "./shogi-beagle-worker.generated";

/** 考える時間の上限（ms）。速い将棋: 持ち時間が多ければ 2.5 秒、少なければ短く、秒読みでは 5 秒以内（残りの 1/4 まで）。 */
export function thinkBudgetMs(g: { mode: "blitz" | "slow"; mainLeftMs: number | null; byoyomiLeftMs: number | null }): number {
  if (g.mode === "slow") return 3000;
  if (g.mainLeftMs == null) return 1500; // 時計が動く前（1 手目・2 手目）
  if (g.mainLeftMs > 0) {
    if (g.mainLeftMs >= 120_000) return 2500;
    return Math.max(300, Math.min(2500, Math.floor(g.mainLeftMs / 30)));
  }
  const byo = g.byoyomiLeftMs ?? 0;
  return Math.max(200, Math.min(5000, Math.floor(byo / 4)));
}

/** 「考えている」間（0.8〜2 秒）。探索と並べて待ち、指すのは両方が終わってから。時間の上限は超えない。 */
export function thinkDelayMs(budgetMs: number, rand = Math.random): number {
  const d = 800 + Math.floor(rand() * 1200);
  return Math.min(d, Math.max(0, budgetMs));
}

export type BeagleThought = {
  usi: string | null;
  result: BeagleSearchResult | null;
  /** worker = 別スレッドの探索、inline = その場の探索（テスト）、fallback = worker がだめですぐ指せる手、
   *  rules = 探索の手が tsshogi で通らず tsshogi の合法手から選んだ。 */
  source: "worker" | "inline" | "fallback" | "rules";
};

type Pending = { worker: Worker; resolve: (r: never) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };
type WorkerState = { worker: Worker | null; seq: number; pending: Map<number, Pending>; broken: boolean };
const g0 = globalThis as unknown as { __bguruBeagleWorker?: WorkerState; __bguruPuzzleWorker?: WorkerState };
const ws: WorkerState = (g0.__bguruBeagleWorker ??= { worker: null, seq: 0, pending: new Map(), broken: false });
/** 練習問題の答え合わせ用の別の worker（対局のビーグルの順番待ちに割り込まない・巻き込まない）。 */
const pws: WorkerState = (g0.__bguruPuzzleWorker ??= { worker: null, seq: 0, pending: new Map(), broken: false });

function inlineMode(): boolean {
  return process.env.SHOGI_BEAGLE_INLINE === "1" || (!!process.env.VITEST && process.env.SHOGI_BEAGLE_WORKER !== "1");
}

/** その worker に頼んでいた探索をすべて失敗にする（w を省くと全部）。 */
function failAll(err: Error, w?: Worker, st: WorkerState = ws) {
  for (const [id, p] of st.pending) {
    if (w && p.worker !== w) continue;
    clearTimeout(p.timer);
    st.pending.delete(id);
    p.reject(err);
  }
}

function getWorker(st: WorkerState = ws): Worker {
  const ws = st;
  if (ws.worker) return ws.worker;
  // 練習問題の worker は詰みの読みの覚え書き（局面ごと）に場所を使うので多めに
  const w = new Worker(BEAGLE_WORKER_SRC, { eval: true, resourceLimits: { maxOldGenerationSizeMb: st === pws ? 160 : 64 } });
  w.unref();
  w.on("message", (msg: { id: number; ok: boolean; result?: never; error?: string }) => {
    const p = ws.pending.get(msg.id);
    if (!p) return;
    ws.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.ok && msg.result) p.resolve(msg.result);
    else p.reject(new Error(msg.error ?? "worker error"));
  });
  const drop = (why: string) => (e?: unknown) => {
    if (ws.worker === w) ws.worker = null;
    failAll(new Error(`${why}: ${(e as Error)?.message ?? e ?? ""}`), w, ws);
  };
  w.on("error", drop("worker error"));
  w.on("exit", drop("worker exit"));
  ws.worker = w;
  return w;
}

/** 別スレッドで探索する。timeoutMs で返事がなければ reject。
 *  terminateOnTimeout（既定 true = ビーグルの手番）: 止まらない worker を捨てる。false（実況の評価）は worker を捨てず、
 *  この依頼の返事だけを捨てる（同じ worker にあるビーグルの依頼を壊さない）。 */
export function searchInWorker(
  sfen: string,
  opts: BeagleSearchOptions,
  timeoutMs: number,
  terminateOnTimeout = true
): Promise<BeagleSearchResult> {
  return requestWorker<BeagleSearchResult>({ sfen, opts }, timeoutMs, terminateOnTimeout);
}

/** 別スレッドで分析する（コーチ用。shogi-engine の analyze）。時間切れでも worker は捨てない。 */
export function analyzeInWorker(sfen: string, opts: AnalyzeOptions, timeoutMs: number): Promise<AnalyzeResult> {
  return requestWorker<AnalyzeResult>({ kind: "analyze", sfen, opts }, timeoutMs, false);
}

function requestWorker<T>(
  body: { kind?: "analyze" | "tsume"; sfen: string; opts: BeagleSearchOptions | AnalyzeOptions | TsumeOpts },
  timeoutMs: number,
  terminateOnTimeout: boolean,
  ws: WorkerState = g0.__bguruBeagleWorker!
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let w: Worker;
    try {
      w = getWorker(ws);
    } catch (e) {
      reject(e as Error);
      return;
    }
    const id = ++ws.seq;
    const timer = setTimeout(() => {
      ws.pending.delete(id); // 遅れて来た返事は message で捨てられる（pending にない）
      if (terminateOnTimeout) {
        // 探索が止まらない worker は捨てる（次の手で作り直す）
        if (ws.worker === w) ws.worker = null;
        void w.terminate().catch(() => {});
      }
      reject(new Error("worker timeout"));
    }, timeoutMs);
    timer.unref?.();
    ws.pending.set(id, { worker: w, resolve: resolve as (r: never) => void, reject, timer });
    w.postMessage({ id, ...body });
  });
}

/** tsshogi の合法手（USI）。 */
function rulesLegal(sfen: string): { usis: string[]; captures: string[] } {
  const pos = Position.newBySFEN(sfen);
  if (!pos) return { usis: [], captures: [] };
  const ms = legalMovesOf(pos);
  return { usis: ms.map((m) => m.usi), captures: ms.filter((m) => !!pos.board.at(m.to)).map((m) => m.usi) };
}

/** 1 手を考える。budgetMs = 探索の上限。合法手がなければ usi は null。
 *  level（1〜10）を省けば全力（時間いっぱい読む）。コーチは腕前に合わせて level を渡す。 */
export async function beagleThink(
  sfen: string,
  budgetMs: number,
  opts: { inline?: boolean; /** テスト用: 返事を待つ時間 */ workerTimeoutMs?: number; level?: number } = {}
): Promise<BeagleThought> {
  const searchOpts: BeagleSearchOptions = opts.level != null ? { timeMs: budgetMs, level: opts.level } : { timeMs: budgetMs };
  let result: BeagleSearchResult | null = null;
  let source: BeagleThought["source"] = "worker";
  if (opts.inline ?? inlineMode()) {
    source = "inline";
    result = beagleSearch(sfen, searchOpts);
  } else {
    try {
      // 探索は自分で時間を守る。返事の遅れの余裕を 1.5 秒みる。
      result = await searchInWorker(sfen, searchOpts, opts.workerTimeoutMs ?? budgetMs + 1500);
    } catch (e) {
      console.error("[shogi beagle] worker:", (e as Error)?.message);
      source = "fallback";
      result = null;
    }
  }
  const legal = rulesLegal(sfen);
  if (legal.usis.length === 0) return { usi: null, result, source };
  if (result?.usi && legal.usis.includes(result.usi)) return { usi: result.usi, result, source };
  if (result?.usi) console.error("[shogi beagle] engine move rejected by rules:", result.usi, sfen);
  const quick = beagleQuickMove(sfen);
  if (quick && legal.usis.includes(quick)) return { usi: quick, result, source: "fallback" };
  const pick = legal.captures[0] ?? legal.usis[Math.floor(Math.random() * legal.usis.length)];
  return { usi: pick, result, source: "rules" };
}

/** 局面の評価だけ（ビーグルの実況用。lib/shogi-commentary.ts）。乱数なし・深さ 6 まで（同じ局面は同じ評価になりやすい）・時間の上限つき。
 *  探索は対局と同じ worker（1 つ）に頼む: 実況はビーグルが考えていない間にだけ呼ぶ（呼び出し側で待つ）ので、
 *  ビーグルの手番の依頼が来ても待たせるのは最大でこの時間の上限だけ（ビーグルの返事の余裕 1.5 秒の内）。
 *  worker がだめなら null（実況はひな形の文に評価なしで出す）。 */
export async function beagleEvaluate(
  sfen: string,
  timeMs: number,
  o: { /** テスト用: 返事を待つ時間 */ workerTimeoutMs?: number } = {}
): Promise<BeagleSearchResult | null> {
  const opts: BeagleSearchOptions = { timeMs, maxDepth: 6, noise: 0 };
  if (inlineMode()) return beagleSearch(sfen, opts);
  try {
    // 時間切れでも worker は捨てない（ビーグルの依頼が同じ worker に並んでいることがある）。
    return await searchInWorker(sfen, opts, o.workerTimeoutMs ?? timeMs + 1500, false);
  } catch (e) {
    console.error("[shogi commentary] worker:", (e as Error)?.message);
    return null;
  }
}

/** 局面の分析（コーチ用）: 上位の手と評価と読み筋（shogi-engine の analyze）。worker で動かし、
 *  返事が来なければ null（worker は捨てない。ビーグルの依頼と同じ worker に並ぶので、ビーグルが考えていない間に呼ぶ）。 */
export async function beagleAnalyze(
  sfen: string,
  opts: AnalyzeOptions,
  o: { /** テスト用: 返事を待つ時間 */ workerTimeoutMs?: number; inline?: boolean } = {}
): Promise<AnalyzeResult | null> {
  if (o.inline ?? inlineMode()) return analyze(sfen, opts);
  try {
    return await analyzeInWorker(sfen, opts, o.workerTimeoutMs ?? opts.timeMs + 1500);
  } catch (e) {
    console.error("[shogi analyze] worker:", (e as Error)?.message);
    return null;
  }
}

type TsumeOpts = { usi: string; left: number; limit?: number };

/** 練習問題の詰将棋の答え合わせ（shogi-coach/tsume の tsumeStep）を別スレッドで。worker がだめなら、
 *  上限を小さくしてその場で解く（解けなければ null = 「確かめられなかった」）。 */
export async function beagleTsumeStep(
  sfen: string,
  usi: string,
  left: number,
  o: { inline?: boolean; limit?: number } = {}
): Promise<TsumeStep | null> {
  const limit = o.limit ?? TSUME_DEFAULT_NODES;
  if (o.inline ?? inlineMode()) {
    try {
      return tsumeStep(sfen, usi, left, limit);
    } catch (e) {
      if (e instanceof TsumeBudget) return null;
      throw e;
    }
  }
  // 別の worker で読む。待ち切れ・上限超え・worker の故障は null（「確かめられなかった」）。サーバのスレッドでは読まない。
  try {
    return await requestWorker<TsumeStep>({ kind: "tsume", sfen, opts: { usi, left, limit } }, 6000, true, pws);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (!msg.includes("budget")) console.error("[shogi tsume] worker:", msg);
    return null;
  }
}

/** テスト用: worker を止める。 */
export async function _stopBeagleWorker(): Promise<void> {
  const w = ws.worker;
  ws.worker = null;
  failAll(new Error("stopped"));
  if (w) await w.terminate().catch(() => {});
}
