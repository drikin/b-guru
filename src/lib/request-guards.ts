import crypto from "node:crypto";

/**
 * `Authorization: Bearer <secret>` を時間が一定の比べ方で確かめる。
 * 秘密が空（設定されていない）なら必ず false — 空の秘密で通さない。
 */
export function bearerMatches(header: string | null | undefined, secret: string | null | undefined): boolean {
  if (!secret) return false;
  const got = Buffer.from(header || "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/**
 * Web Push の送り先として受け付けるホスト。ブラウザの push サービスだけ。
 * 任意の https を許すと、サーバに好きな先へ POST させられる（会員なら誰でも）。
 */
const PUSH_HOST_SUFFIXES = [
  "fcm.googleapis.com", // Chrome / Edge(Chromium) / Android
  "android.googleapis.com",
  "push.services.mozilla.com", // Firefox（updates.push.services.mozilla.com）
  "push.apple.com", // Safari（web.push.apple.com）
  "notify.windows.com", // 旧 Edge / Windows
];

export const PUSH_ENDPOINT_MAX = 2048;

export function isAllowedPushEndpoint(endpoint: string, allowLocalhost = process.env.NODE_ENV !== "production"): boolean {
  if (!endpoint || endpoint.length > PUSH_ENDPOINT_MAX) return false;
  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (allowLocalhost && u.protocol === "http:" && u.hostname === "localhost") return true;
  if (u.protocol !== "https:" || u.username || u.password || (u.port && u.port !== "443")) return false;
  const host = u.hostname.toLowerCase();
  return PUSH_HOST_SUFFIXES.some((s) => host === s || host.endsWith("." + s));
}

/** ログイン前でも呼べる JSON の口の上限（いちばん長いのはネタ帳の台本の保存）。 */
export const PUBLIC_JSON_MAX_BYTES = 1024 * 1024;

/** req.json() の代わり。max を超えたところで読むのをやめて throw（Content-Length が無くても、うそでも）。
 *  JSON として読めないときも、req.json() と同じく throw。 */
export async function readJsonCapped(req: Request, max = PUBLIC_JSON_MAX_BYTES): Promise<unknown> {
  if (Number(req.headers.get("content-length") ?? 0) > max) throw new Error("body too large");
  if (!req.body) return JSON.parse("");
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new Error("body too large");
    }
    chunks.push(value);
  }
  return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
}
