import { describe, it, expect } from "vitest";
import { bearerMatches, isAllowedPushEndpoint } from "./request-guards";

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
