/* ファイルを HTTP の本文として流す（写真・動画・アプリの配布）。
 *
 * 相手が答えを受け取る前に切っていると、Next は本文を cancel せずに戻るので、開いたファイルが閉じられずに
 * 残る（2026-12-24 の計測: 接続してすぐ切るのを 200 回で fd が 34 → 222。上限に達すると写真も DB も止まる）。
 * リクエストの signal で必ず閉じる。HEAD は本文を作らない（同じ理由で残るため）。 */
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";

export function streamFile(
  req: { method: string; signal: AbortSignal },
  filePath: string,
  range?: { start: number; end: number }
): ReadableStream | null {
  if (req.method === "HEAD" || req.signal.aborted) return null;
  const file = createReadStream(/*turbopackIgnore: true*/ filePath, range);
  const close = () => file.destroy();
  req.signal.addEventListener("abort", close, { once: true });
  file.once("close", () => req.signal.removeEventListener("abort", close));
  return Readable.toWeb(file) as ReadableStream;
}
