"use client";
/** 左の列の「並び順と表示」。上下ボタンで並べ替え、スイッチで表示・非表示。すぐ反映し、元に戻せる。 */
import { ActionIcon, Button, Group, Modal, Stack, Switch, Text } from "@mantine/core";
import { NAV_ALWAYS_SHOWN, type NavLayout, moveNavKey, orderNavKeys } from "@/lib/nav-layout";
import { NavIcon } from "./NavIcon";

export interface NavCustomizeItem {
  key: string;
  label: string;
}

export function NavCustomizeModal({
  opened,
  onClose,
  items,
  layout,
  onChange,
}: {
  opened: boolean;
  onClose: () => void;
  items: NavCustomizeItem[];
  layout: NavLayout;
  onChange: (next: NavLayout | null) => void;
}) {
  const label = new Map(items.map((i) => [i.key, i.label]));
  const keys = orderNavKeys(
    items.map((i) => i.key),
    layout,
  );
  const hidden = new Set(layout.hidden);
  const changed = layout.order.length > 0 || layout.hidden.length > 0;
  // 動かしたあとも同じ項目のボタンにフォーカスを残す（端に着いて押せなくなったら反対側へ）。
  const move = (k: string, delta: number) => {
    const next = moveNavKey(keys, k, delta);
    onChange({ ...layout, order: next });
    const i = next.indexOf(k);
    const atEdge = delta < 0 ? i === 0 : i === next.length - 1;
    const dir = atEdge ? (delta < 0 ? "down" : "up") : delta < 0 ? "up" : "down";
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-nav-row="${k}"] [data-move="${dir}"]`)?.focus());
  };
  return (
    <Modal opened={opened} onClose={onClose} title="メニューの並び順と表示" size="sm" centered data-cx="nav-customize">
      <Text size="xs" c="dimmed" mb="xs">
        この端末のブラウザに保存します。タイムラインは隠せません。
      </Text>
      <Stack gap={4}>
        {keys.map((k, i) => (
          <Group key={k} gap={6} wrap="nowrap" data-nav-row={k} style={{ padding: "4px 0", borderBottom: "1px solid var(--border-light)" }}>
            <span style={{ color: "var(--text-secondary)" }}>
              <NavIcon name={k} />
            </span>
            <Text size="sm" style={{ flex: 1, minWidth: 0, opacity: hidden.has(k) && k !== NAV_ALWAYS_SHOWN ? 0.5 : 1 }} truncate>
              {label.get(k)}
            </Text>
            <ActionIcon variant="subtle" color="gray" disabled={i === 0} aria-label={`${label.get(k)}を上へ`} data-move="up" onClick={() => move(k, -1)}>
              <NavIcon name="up" size={16} />
            </ActionIcon>
            <ActionIcon variant="subtle" color="gray" disabled={i === keys.length - 1} aria-label={`${label.get(k)}を下へ`} data-move="down" onClick={() => move(k, 1)}>
              <NavIcon name="down" size={16} />
            </ActionIcon>
            <Switch
              size="sm"
              color="green"
              aria-label={`${label.get(k)}を表示`}
              checked={k === NAV_ALWAYS_SHOWN || !hidden.has(k)}
              disabled={k === NAV_ALWAYS_SHOWN}
              onChange={(e) => {
                const on = e.currentTarget.checked;
                const h = layout.hidden.filter((x) => x !== k);
                onChange({ ...layout, hidden: on ? h : [...h, k] });
              }}
            />
          </Group>
        ))}
      </Stack>
      <Group justify="space-between" mt="md">
        <Button variant="subtle" color="gray" size="xs" disabled={!changed} onClick={() => onChange(null)}>
          最初の並びに戻す
        </Button>
        <Button color="green" size="xs" onClick={onClose}>
          閉じる
        </Button>
      </Group>
    </Modal>
  );
}
