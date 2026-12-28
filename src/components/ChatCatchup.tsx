"use client";
/* 🐶 チャットの「読んでいない間のまとめ」（オーナー 2026-12-28、lib/chat-catchup.ts）。
 * チャットを開いたときに未読が多ければ、一覧の上に 1 行だけ出る。押すと、本人にだけまとめを見せる。 */
import { useEffect, useRef, useState } from "react";
import { ActionIcon, Button, Group, Text } from "@mantine/core";

export type CatchupOffer = { afterId: number; count: number };

/** 開いたときに出すかどうか（未読がこの件数以上。サーバの CATCHUP_MIN と同じ）。 */
export const CATCHUP_MIN = 10;
export function catchupOffer(d: { catchup?: boolean; unreadCount?: number; lastReadId?: number }): CatchupOffer | null {
  if (!d.catchup || (d.unreadCount ?? 0) < CATCHUP_MIN || d.lastReadId == null) return null;
  return { afterId: d.lastReadId, count: d.unreadCount ?? 0 };
}

export function ChatCatchup({ offer, onClose }: { offer: CatchupOffer; onClose: () => void }) {
  const [state, setState] = useState<"idle" | "busy" | "done" | "error">("idle");
  const [text, setText] = useState("");
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const run = async () => {
    setState("busy");
    try {
      const r = await fetch("/api/chat/catchup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ after_id: offer.afterId }),
      });
      const d = await r.json();
      if (!alive.current) return;
      setText(r.ok ? d.text : d.error || "まとめを作れませんでした");
      setState(r.ok ? "done" : "error");
    } catch {
      if (!alive.current) return;
      setText("まとめを作れませんでした。もう一度試してください");
      setState("error");
    }
  };

  return (
    <div
      role="region"
      aria-label="読んでいない間のまとめ"
      style={{ flexShrink: 0, margin: "8px 10px 0", padding: "8px 10px", borderRadius: 10, background: "var(--bg-tinted)", border: "1px solid var(--border-light)" }}
    >
      <Group justify="space-between" gap="xs" wrap="nowrap">
        <Text size="sm" fw={600} style={{ minWidth: 0 }}>
          {state === "done" ? "🐶 読んでいない間のまとめ" : `🐶 読んでいない発言が ${offer.count} 件`}
        </Text>
        <Group gap={4} wrap="nowrap">
          {state !== "done" && (
            <Button size="compact-xs" variant="light" loading={state === "busy"} onClick={run}>
              {state === "error" ? "もう一度" : "まとめを見る"}
            </Button>
          )}
          <ActionIcon size="sm" variant="subtle" color="gray" onClick={onClose} aria-label="まとめを閉じる">
            ✕
          </ActionIcon>
        </Group>
      </Group>
      <div aria-live="polite">
        {state === "done" && (
          <>
            <Text size="sm" mt={4} style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", maxHeight: "40vh", overflowY: "auto" }}>
              {text}
            </Text>
            <Text size="xs" c="dimmed" mt={4}>
              AI のまとめです。あなたにだけ見えています。
            </Text>
          </>
        )}
        {state === "error" && (
          <Text size="xs" c="red" mt={4}>
            {text}
          </Text>
        )}
      </div>
    </div>
  );
}
