import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fitPlaceholder, placeholderCandidates } from "../fit-placeholder";

const w = (s: string) => Array.from(s).length * 10;

describe("placeholderCandidates", () => {
  it("adds the text without its last （…）", () => {
    expect(placeholderCandidates("本文（Enter 保存）")).toEqual(["本文（Enter 保存）", "本文"]);
    expect(placeholderCandidates("今なにしてる？ (画像も)")).toEqual(["今なにしてる？ (画像も)", "今なにしてる？"]);
    expect(placeholderCandidates("コメント")).toEqual(["コメント"]);
    expect(placeholderCandidates("（だけ）")).toEqual(["（だけ）"]);
  });
  it("keeps the given order", () => {
    expect(placeholderCandidates(["長い文です（あ・い）", "短い（あ）"])).toEqual(["長い文です（あ・い）", "短い（あ）", "短い"]);
  });
});

describe("fitPlaceholder", () => {
  const c = ["メッセージ（長い説明）", "メッセージ"];
  it("takes the longest that fits", () => {
    expect(fitPlaceholder(c, 200, w)).toBe(c[0]);
    expect(fitPlaceholder(c, 60, w)).toBe("メッセージ");
  });
  it("cuts the shortest when nothing fits, and never exceeds the width", () => {
    expect(fitPlaceholder(c, 40, w)).toBe("メッセ…");
    expect(fitPlaceholder(c, 5, w)).toBe("");
    for (let i = 0; i < 200; i += 7) expect(w(fitPlaceholder(c, i, w))).toBeLessThanOrEqual(i);
  });
});

describe("every multi-line field", () => {
  it("uses FitTextarea when it has a placeholder", () => {
    const bad: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith(".tsx") && !p.endsWith("FitTextarea.tsx")) {
          const src = readFileSync(p, "utf8");
          for (const m of src.matchAll(/<Textarea\b/g)) {
            const end = src.indexOf("/>", m.index);
            if (/\bplaceholder=/.test(src.slice(m.index, end))) bad.push(`${p}:${src.slice(0, m.index).split("\n").length}`);
          }
        }
      }
    };
    walk(join(__dirname, "../.."));
    expect(bad).toEqual([]);
  });
});
