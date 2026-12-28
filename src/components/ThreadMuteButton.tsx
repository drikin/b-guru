"use client";
/* 🔔/🔕 この投稿の続き（返信）を知らせるか（オーナー 2026-12-28、lib/thread-follow.ts）。
 * 投稿者と、返信したことのある人にだけ出す。 */
import { useState } from "react";
import { Button } from "@mantine/core";
import { notifications } from "@mantine/notifications";

export type ThreadNotify = { following: boolean; muted: boolean };

export function ThreadMuteButton({ postId, notify, onChange }: { postId: number; notify: ThreadNotify; onChange: (n: ThreadNotify) => void }) {
  const [busy, setBusy] = useState(false);
  if (!notify.following && !notify.muted) return null;
  const toggle = async () => {
    const muted = !notify.muted;
    setBusy(true);
    try {
      const r = await fetch(`/api/posts/${postId}/mute`, { method: muted ? "POST" : "DELETE" });
      if (!r.ok) throw new Error();
      onChange({ ...notify, muted });
    } catch {
      notifications.show({ message: "保存できませんでした。もう一度試してください", color: "red" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button
      variant="subtle"
      size="xs"
      color="gray"
      onClick={toggle}
      loading={busy}
      aria-pressed={notify.muted}
      title={notify.muted ? "この投稿に返信が付いたら知らせる" : "この投稿に返信が付いても知らせない（@ で呼ばれたときは知らせます）"}
    >
      {notify.muted ? "🔕 返信を知らせない" : "🔔 返信を知らせる"}
    </Button>
  );
}
