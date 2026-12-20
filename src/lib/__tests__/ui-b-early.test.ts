import { describe, expect, it } from "vitest";
import { UI_EARLY_SCRIPT, uiBFrom } from "../ui-b-early";

const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 Version/27.0 Mobile/15E148 Safari/604.1";
const MAC = "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 BguruMacApp/0.3.140";

describe("新しいデザインの既定（2026-12-20 全員）", () => {
  it("保存がなければ新しいデザイン。Mac アプリの中は今のまま", () => {
    expect(uiBFrom(null, SAFARI)).toBe(true);
    expect(uiBFrom(null, MAC)).toBe(false);
  });
  it("設定で選んだほうが勝つ", () => {
    expect(uiBFrom("old", SAFARI)).toBe(false);
    expect(uiBFrom("b", MAC)).toBe(true);
  });
  it("head のスクリプトも同じ判定（Mac の正規表現が壊れていない）", () => {
    const run = (saved: string | null, ua: string, search = "") => {
      const store: Record<string, string> = saved ? { "bguru-ui": saved } : {};
      const html = { dataset: {} as Record<string, string> };
      new Function("location", "localStorage", "document", "navigator", "URLSearchParams", UI_EARLY_SCRIPT)(
        { search },
        { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => (store[k] = v) },
        { documentElement: html },
        { userAgent: ua },
        URLSearchParams,
      );
      return html.dataset.ui === "b";
    };
    expect(run(null, SAFARI)).toBe(true);
    expect(run(null, MAC)).toBe(false);
    expect(run("old", SAFARI)).toBe(false);
    expect(run("old", SAFARI, "?ui=b")).toBe(true);
    expect(run(null, SAFARI, "?ui=old")).toBe(false);
  });
});
