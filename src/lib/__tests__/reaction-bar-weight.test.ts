/* リアクションの行は投稿とチャットの全部の行にある。閉じているメニューの中身（絵文字ボタン約 170 個）を
 * 行ごとに作らないこと（2026-12-24、1 行 約 100KB のメモリと描画の時間を食っていた）。 */
import { describe, it, expect, vi } from "vitest";

const made = vi.hoisted(() => ({ n: 0 }));
vi.mock("react/jsx-runtime", async (orig) => count((await orig()) as Record<string, unknown>));
vi.mock("react/jsx-dev-runtime", async (orig) => count((await orig()) as Record<string, unknown>));
function count(real: Record<string, unknown>) {
  const wrap = (f: unknown) => (typeof f === "function" ? (...a: unknown[]) => (made.n++, (f as (...x: unknown[]) => unknown)(...a)) : f);
  return { ...real, jsx: wrap(real.jsx), jsxs: wrap(real.jsxs), jsxDEV: wrap(real.jsxDEV) };
}

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MantineProvider } from "@mantine/core";
import { ReactionBar } from "@/components/ReactionBar";

describe("ReactionBar", () => {
  it("閉じている間は、メニューの中身を作らない", () => {
    const bar = createElement(ReactionBar, {
      reactions: [{ emoji: "👍", count: 2, mine: false, reactors: ["あ", "い"] }],
      customEmojis: Array.from({ length: 20 }, (_, i) => ({ id: i, name: `e${i}`, imageUrl: "/x.png", createdBy: "", createdAt: "" })),
      onToggle: () => {},
    });
    const html = renderToStaticMarkup(createElement(MantineProvider, null, bar));
    expect(html).toContain('data-cx="reaction-add"');
    expect(html).toContain('data-reaction="👍"');
    expect(made.n).toBeGreaterThan(5); // 数えられている
    expect(made.n).toBeLessThan(60);
  });
});
