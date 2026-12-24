import { describe, it, expect } from "vitest";
import { bearerMatches, isAllowedPushEndpoint, readJsonCapped } from "./request-guards";

describe("bearerMatches", () => {
  it("正しい秘密だけ通す", () => {
    expect(bearerMatches("Bearer abc", "abc")).toBe(true);
    expect(bearerMatches("Bearer abd", "abc")).toBe(false);
    expect(bearerMatches("Bearer abcd", "abc")).toBe(false);
    expect(bearerMatches("abc", "abc")).toBe(false);
    expect(bearerMatches(null, "abc")).toBe(false);
  });
  it("秘密が未設定なら何も通さない", () => {
    expect(bearerMatches("Bearer ", "")).toBe(false);
    expect(bearerMatches("Bearer undefined", undefined)).toBe(false);
  });
});

describe("isAllowedPushEndpoint", () => {
  it("ブラウザの push サービスは通す", () => {
    for (const e of [
      "https://fcm.googleapis.com/fcm/send/abc:def",
      "https://updates.push.services.mozilla.com/wpush/v2/xyz",
      "https://web.push.apple.com/QFoo",
      "https://wns2-by3p.notify.windows.com/w/?token=x",
      "https://android.googleapis.com/gcm/send/abc",
    ]) expect(isAllowedPushEndpoint(e, false)).toBe(true);
  });
  it("ほかの先・紛らわしい名前・ポート・認証情報つきは弾く", () => {
    for (const e of [
      "https://example.com/push",
      "https://fcm.googleapis.com.evil.example/x",
      "https://evilfcm.googleapis.com.example/x",
      "https://notfcm-googleapis.com/x",
      "http://fcm.googleapis.com/x",
      "https://fcm.googleapis.com:8443/x",
      "https://user:pw@fcm.googleapis.com/x",
      "https://127.0.0.1/x",
      "not a url",
      "https://fcm.googleapis.com/" + "a".repeat(3000),
    ]) expect(isAllowedPushEndpoint(e, false)).toBe(false);
  });
  it("localhost は開発のときだけ", () => {
    expect(isAllowedPushEndpoint("http://localhost:3000/p", true)).toBe(true);
    expect(isAllowedPushEndpoint("http://localhost:3000/p", false)).toBe(false);
  });
});

describe("readJsonCapped", () => {
  const post = (body: BodyInit | null, headers: Record<string, string> = {}) =>
    new Request("http://x/", { method: "POST", body, headers, duplex: "half" } as RequestInit);
  it("上限までは req.json() と同じ（日本語が切れ目をまたいでも）", async () => {
    const v = { a: "あ".repeat(1000), n: null };
    const bytes = new TextEncoder().encode(JSON.stringify(v));
    const chunked = new ReadableStream({
      start(c) {
        for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
        c.close();
      },
    });
    expect(await readJsonCapped(post(chunked))).toEqual(v);
    expect(await readJsonCapped(post("null"))).toBeNull();
  });
  it("空・壊れた JSON は throw", async () => {
    await expect(readJsonCapped(post(null))).rejects.toThrow();
    await expect(readJsonCapped(post("{"))).rejects.toThrow();
  });
  it("Content-Length が無くても、上限を超えたところで読むのをやめる", async () => {
    let sent = 0;
    const endless = new ReadableStream({
      pull(c) {
        sent += 1000;
        c.enqueue(new Uint8Array(1000).fill(97));
      },
    });
    await expect(readJsonCapped(post(endless), 10_000)).rejects.toThrow("too large");
    expect(sent).toBeLessThan(20_000);
  });
  it("ログイン前でも呼べる口は、どれも上限つきで読む", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of ["auth/request/route.ts", "auth/verify/route.ts", "auth/revoke-all/route.ts", "neta/_lib.ts", "neta/compat/topics/route.ts"]) {
      const src = readFileSync(`${process.cwd()}/src/app/api/${f}`, "utf8");
      expect(src, f).toContain("readJsonCapped(req)");
      expect(src, f).not.toContain("req.json()");
    }
  });
});
