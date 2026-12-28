/* 一覧で投稿の下に見せる、最新の返信（アプリの include=latest_replies。オーナー 2026-12-28「おすすめ通りで」＝ 2 件）。
 * だれが何と書いたかの冒頭だけ。開かなくても、やりとりがあるのが分かるように。
 * 元は listPosts が付ける replies（古い順、NG ワードとミュートした人の返信は入っていない）。Web は返信を全部出しているので使わない。 */
import { plainText } from "./beagle-ondevice";
import type { FeedPost } from "./posts";

export const LATEST_REPLIES = 2;
export const LATEST_REPLY_CHARS = 120;

export type LatestReplyDto = { id: number; author_name: string | null; author_avatar: string | null; text: string };

/** 1〜2 行で読める形: マークダウンの印と改行を取り、`@[名前 空白]` は `@名前 空白` に。文が無ければ写真などのしるし。 */
export function replyExcerpt(p: Pick<FeedPost, "text"> & Partial<Pick<FeedPost, "images" | "videoUrl" | "audioUrl">>): string {
  const t = plainText((p.text ?? "").replace(/@\[([^\]\n]+)\](?!\()/g, "@$1")).replace(/\s+/g, " ").trim();
  if (t) return [...t].length > LATEST_REPLY_CHARS ? [...t].slice(0, LATEST_REPLY_CHARS).join("") + "…" : t;
  if (p.images?.length) return "📷 写真";
  if (p.videoUrl) return "🎬 動画";
  if (p.audioUrl) return "🎵 音声";
  return "";
}

export function latestReplies(replies: FeedPost[] | undefined, avatar: (url: string | null | undefined) => string | null): LatestReplyDto[] {
  return (replies ?? []).slice(-LATEST_REPLIES).map((r) => ({
    id: r.id,
    author_name: r.authorName ?? null,
    author_avatar: avatar(r.authorAvatar),
    text: replyExcerpt(r),
  }));
}
