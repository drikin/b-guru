/** 一覧に見せる最新の返信（lib/latest-replies.ts、2026-12-28）。 */
import { describe, it, expect } from "vitest";
import { latestReplies, replyExcerpt, LATEST_REPLY_CHARS } from "../latest-replies";
import { parseInclude, timelineExtras } from "../agent-timeline";
import type { FeedPost } from "../posts";

const rep = (id: number, text: string, more: Partial<FeedPost> = {}) => ({ id, text, authorName: `n${id}`, authorAvatar: null, images: [], ...more }) as FeedPost;

describe("一覧に見せる最新の返信", () => {
  it("新しい 2 件を古い順に。返信が無ければ空（古いサーバの「無い」と区別できる）", () => {
    expect(latestReplies([rep(1, "a"), rep(2, "b"), rep(3, "c")], () => null).map((r) => r.id)).toEqual([2, 3]);
    expect(latestReplies([rep(1, "a")], () => null).map((r) => r.id)).toEqual([1]);
    expect(latestReplies(undefined, () => null)).toEqual([]);
  });

  it("印と改行を取り、長ければ切る。文が無ければ写真などのしるし", () => {
    expect(replyExcerpt(rep(1, "**いい**ですね\n\n@[柳家 三之助] さん [リンク](https://x.example)"))).toBe("いいですね @柳家 三之助 さん リンク");
    expect([...replyExcerpt(rep(1, "🐶".repeat(300)))]).toHaveLength(LATEST_REPLY_CHARS + 1);
    expect(replyExcerpt(rep(1, "", { images: ["/api/media/a.jpg"] }))).toBe("📷 写真");
    expect(replyExcerpt(rep(1, " ", { videoUrl: "/api/media/a.mp4" }))).toBe("🎬 動画");
    expect(replyExcerpt(rep(1, "", { audioUrl: "/api/media/a.mp3" }))).toBe("🎵 音声");
  });

  it("頼んだときだけ・ルート投稿にだけ付き、メールやその元のハッシュを出さない", async () => {
    const root = { ...rep(10, "root"), replies: [rep(11, "x", { authorAvatar: "https://www.gravatar.com/avatar/0123456789abcdef0123456789abcdef?d=mp" })] } as FeedPost;
    const child = rep(12, "y", { parentId: 10 });
    expect((await timelineExtras([root], "me@x.com", parseInclude(""))).size).toBe(0);
    const out = await timelineExtras([root, child], "me@x.com", parseInclude("latest_replies"));
    expect(out.get(10)?.latest_replies).toHaveLength(1);
    expect(out.get(10)?.latest_replies?.[0].author_avatar).toMatch(/^\/api\/avatar\//);
    expect(out.get(12)?.latest_replies).toBeUndefined();
    // 返信があるのに読んでいない（since_id の取得）: 空の一覧にしない
    const since = await timelineExtras([rep(20, "z", { replyCount: 5 }), rep(21, "w", { replyCount: 0 })], "me@x.com", parseInclude("latest_replies"));
    expect(since.get(20)?.latest_replies).toBeUndefined();
    expect(since.get(21)?.latest_replies).toEqual([]);
  });
});
