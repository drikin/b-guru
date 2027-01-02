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

/** ファイル全体か、Range で頼まれた所だけを返す（動画・音声の早送りに要る。無いと再生できないブラウザもある）。 */
export function serveRange(
  req: { method: string; signal: AbortSignal; headers: Headers },
  filePath: string,
  size: number,
  headers: Record<string, string>
): Response {
  const base = { ...headers, "Accept-Ranges": "bytes" };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range")?.trim() ?? "");
  if (m) {
    let start: number;
    let end: number;
    if (m[1] !== "") {
      start = Number(m[1]);
      end = m[2] !== "" ? Number(m[2]) : size - 1;
    } else {
      // Suffix range: "bytes=-N" → last N bytes
      start = Math.max(0, size - Number(m[2]));
      end = size - 1;
    }
    // Clamp to the file bounds; an unsatisfiable range → 416.
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
      return new Response(null, { status: 416, headers: { ...base, "Content-Range": `bytes */${size}` } });
    }
    if (end >= size) end = size - 1;
    return new Response(streamFile(req, filePath, { start, end }), {
      status: 206,
      headers: { ...base, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) },
    });
  }
  return new Response(streamFile(req, filePath, { start: 0, end: size - 1 }), {
    status: 200,
    headers: { ...base, "Content-Length": String(size) },
  });
}
