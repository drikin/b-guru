"use client";
/* 機能をタブ（ページ）に: 🏠 部室・☗ 将棋・🎮 ゲーム・🍻 オフ会・📺 みんなで見る。
 * アプリ（iOS 0.3.x・Mac・Android、2026-12-06〜07）と同じ形を Web の新しいデザインにも（2026-12-20 オーナー
 * 「同じにする方向で進めてほしい」）。チャットの中のスイッチ・重ねる形はやめ、左のメニュー・スマホの「一覧」に並べる。
 *
 *   FeaturePage      メインの列に出すページ（各機能の部品を page で描く）。
 *   useFeatureNav    ページへ入ると store を開き、離れると閉じる（📺 は再生中なら浮かぶ窓、🏠 は部室にいたまま）。
 *                    外から開いたもの（チャットのカード・#/shogi/・「📺 みんなで見る」）はそのページへ移す。
 *   RoomHereBar      部室にいて、部室のページを見ていない間のチャットの上の 1 行（話したまま・部室へ・出る）。
 *   FloatingWatch    📺 の浮かぶ窓（ページの外で再生を続けるとき）。
 * 各機能の状態は今までどおり各 store（lib/*-client.ts）。 */
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { Button, Text } from "@mantine/core";
import {
  getServerSnapshot as getShogiServer,
  getSnapshot as getShogi,
  loadShogi,
  setShogiOpen,
  subscribe as subscribeShogi,
} from "@/lib/shogi-client";
import {
  getServerSnapshot as getMgServer,
  getSnapshot as getMg,
  loadMinigame,
  setMinigameOpen,
  subscribe as subscribeMg,
} from "@/lib/minigame-client";
import { getSnapshot as getWatch, loadWatch, setWatchMode, setWatchOpen } from "@/lib/watch-client";
import { getSnapshot as getOffkai, loadOffkai, setOffkaiOpen } from "@/lib/offkai-client";
import {
  getServerSnapshot as getRoomServer,
  getSnapshot as getRoom,
  loadRoom,
  setRoomMic,
  setRoomView,
  subscribe as subscribeRoom,
} from "@/lib/room-client";
import { getServerSnapshot as getVoiceServer, getSnapshot as getVoice, subscribe as subscribeVoice } from "@/lib/voice-client";
import { ShogiPanel } from "@/components/shogi/ShogiPanel";
import { MinigamePanel } from "@/components/minigame/MinigamePanel";
import { WatchPanel, useWatch } from "@/components/watch/WatchPanel";
import { OffkaiPanel, useOffkai } from "@/components/offkai/OffkaiPanel";
import { RoomOverlayContent } from "@/components/RoomView";
import { setBigView } from "@/lib/big-view";

export type FeatureKey = "room" | "shogi" | "game" | "offkai" | "watch";
/** アプリと同じ並び。 */
export const FEATURE_KEYS: FeatureKey[] = ["room", "shogi", "game", "offkai", "watch"];
export const FEATURE_LABELS: Record<FeatureKey, string> = {
  room: "部室",
  shogi: "将棋",
  game: "ゲーム",
  offkai: "オフ会",
  watch: "みんなで見る",
};
export const FEATURE_ICONS: Record<FeatureKey, string> = { room: "🏠", shogi: "☗", game: "🎮", offkai: "🍻", watch: "📺" };

export function isFeatureKey(k: string): k is FeatureKey {
  return (FEATURE_KEYS as string[]).includes(k);
}

function useShogi() {
  return useSyncExternalStore(subscribeShogi, getShogi, getShogiServer);
}
function useMg() {
  return useSyncExternalStore(subscribeMg, getMg, getMgServer);
}
function useRoomSnap() {
  return useSyncExternalStore(subscribeRoom, getRoom, getRoomServer);
}
function useVoiceSnap() {
  return useSyncExternalStore(subscribeVoice, getVoice, getVoiceServer);
}

/** 使える機能と「今動いている」（オレンジの点）。enabled のときだけ各機能の状態を読み込む。 */
export function useFeatures(enabled: boolean): { available: FeatureKey[]; live: Record<FeatureKey, boolean> } {
  const shogi = useShogi();
  const mg = useMg();
  const watch = useWatch();
  const offkai = useOffkai();
  const room = useRoomSnap();
  useEffect(() => {
    if (!enabled) return;
    if (shogi.status === "unknown") void loadShogi();
    if (mg.status === "unknown") void loadMinigame();
    if (watch.status === "unknown") void loadWatch();
    if (offkai.status === "unknown") void loadOffkai();
    if (room.status === "unknown") void loadRoom();
  }, [enabled, shogi.status, mg.status, watch.status, offkai.status, room.status]);
  const ok: Record<FeatureKey, boolean> = {
    room: room.status === "enabled" && !!room.map,
    shogi: shogi.status === "enabled",
    game: mg.status === "enabled",
    offkai: offkai.status === "enabled",
    watch: watch.status === "enabled",
  };
  const live: Record<FeatureKey, boolean> = {
    room: room.members.some((m) => m.mode === "room"),
    shogi: shogi.games.some((g) => g.status === "active"),
    game: false,
    offkai: !!offkai.current,
    watch: !!watch.state?.video,
  };
  return { available: enabled ? FEATURE_KEYS.filter((k) => ok[k]) : [], live };
}

/** ページへ入ったとき: その機能を開く。 */
function openFeature(k: FeatureKey): void {
  switch (k) {
    case "shogi":
      if (!getShogi().open) setShogiOpen(true);
      return;
    case "game":
      if (!getMg().open) setMinigameOpen(true);
      return;
    case "offkai":
      if (!getOffkai().open) setOffkaiOpen(true);
      return;
    case "watch":
      if (!getWatch().open || getWatch().mode !== "docked") setWatchMode("docked");
      return;
    case "room":
      return; // 入るのはページの「部室に入る」（音を出すには押す操作が要る）
  }
}

/** ページから離れたとき: 閉じる。📺 は再生中なら浮かぶ窓で続ける。🏠 は部室にいたまま（話したまま。出るのは「出る」）。 */
function closeFeature(k: FeatureKey): void {
  switch (k) {
    case "shogi":
      if (getShogi().open) setShogiOpen(false);
      return;
    case "game":
      if (getMg().open) setMinigameOpen(false);
      return;
    case "offkai":
      if (getOffkai().open) setOffkaiOpen(false);
      return;
    case "watch":
      if (!getWatch().open) return;
      if (getWatch().state?.video) setWatchMode("floating");
      else setWatchOpen(false);
      return;
    case "room":
      return;
  }
}

/**
 * ページと各機能の store をそろえる。
 * - activeNav が機能のページに変わったら開く、機能のページから離れたら閉じる。
 * - 外から開いた（閉じていた store が開いた）ら、そのページへ移す（go）。
 * - そのページを見ている間に store が閉じた（📺 の ✕・浮かぶ窓にした など）ら、ページから出る（leave）。
 */
export function useFeatureNav(enabled: boolean, activeNav: string, go: (k: FeatureKey) => void, leave: () => void): void {
  const shogi = useShogi();
  const mg = useMg();
  const watch = useWatch();
  const offkai = useOffkai();
  const goRef = useRef(go);
  const leaveRef = useRef(leave);
  const navRef = useRef(activeNav);
  useEffect(() => {
    goRef.current = go;
    leaveRef.current = leave;
  });

  // ページの出入り
  const prevNav = useRef<string | null>(null);
  useEffect(() => {
    navRef.current = activeNav;
    if (!enabled) {
      prevNav.current = activeNav;
      return;
    }
    const prev = prevNav.current;
    prevNav.current = activeNav;
    if (prev === activeNav) return;
    if (prev && isFeatureKey(prev)) closeFeature(prev);
    if (isFeatureKey(activeNav)) openFeature(activeNav);
  }, [enabled, activeNav]);
  // デザインを戻した・Mac アプリの中になったら、開いていたものを閉じてタイムラインへ（前のデザインにはこのページが無い）。
  // 新しいデザインになったら、前のデザインのチャットの中で開いていたものを閉じる（見えないまま開いていると、
  // 外から開いても「開いた」にならずページへ移れない。レビュー 2026-12-20）。
  useEffect(() => {
    const k = navRef.current;
    if (!enabled) {
      if (isFeatureKey(k)) {
        closeFeature(k);
        leaveRef.current();
      }
      return;
    }
    for (const f of FEATURE_KEYS) if (f !== k) closeFeature(f);
  }, [enabled]);

  // 外から開いた・ページの中で閉じた。
  // 📺: 閉じていたのが開いた（「📺 みんなで見る」）か、浮かぶ窓を元に戻した（⤓）ときにページへ。
  //     ページで閉じた（✕）か浮かぶ窓にした（⤢）ときにページから出る。
  const watchDocked = watch.open && watch.mode === "docked";
  const prevOpen = useRef({ shogi: shogi.open, game: mg.open, offkai: offkai.open, watch: watchDocked, watchOpen: watch.open });
  useEffect(() => {
    const now = { shogi: shogi.open, game: mg.open, offkai: offkai.open, watch: watchDocked, watchOpen: watch.open };
    const before = prevOpen.current;
    prevOpen.current = now;
    if (!enabled) return;
    const nav = navRef.current;
    const opened = {
      shogi: now.shogi && !before.shogi,
      game: now.game && !before.game,
      offkai: now.offkai && !before.offkai,
      watch: (now.watchOpen && !before.watchOpen) || (now.watch && !before.watch),
    };
    for (const k of ["shogi", "game", "offkai", "watch"] as const) {
      if (opened[k] && nav !== k) {
        goRef.current(k);
        return;
      }
    }
    if (isFeatureKey(nav) && nav !== "room" && before[nav] && !now[nav]) leaveRef.current();
  }, [enabled, shogi.open, mg.open, offkai.open, watchDocked, watch.open]);
}

/** 機能のページ（メインの列）。 */
export function FeaturePage({ id }: { id: FeatureKey }) {
  const room = useRoomSnap();
  const shogi = useShogi();
  const mg = useMg();
  const watch = useWatch();
  const offkai = useOffkai();
  // ページを離れたら「大きく表示」を戻す（部室の地図の ⤢ など。次に開いたとき大きいまま出ないように）
  useEffect(() => () => setBigView(null), [id]);
  const status = { room: room.status, shogi: shogi.status, game: mg.status, watch: watch.status, offkai: offkai.status }[id];
  // 高さを決めて中身をぴったり収める（盤・ゲーム・動画・地図）。オフ会は普通に縦に流れる。
  const fill = id !== "offkai";
  return (
    <section
      data-cx={`feature-page-${id}`}
      className={fill ? "feature-page feature-page-fill" : "feature-page"}
      aria-label={FEATURE_LABELS[id]}
    >
      {status === "unknown" ? (
        <Text size="sm" c="dimmed" ta="center" py="xl">
          読み込んでいます…
        </Text>
      ) : status === "disabled" || (id === "room" && !room.map) ? (
        <Text size="sm" c="dimmed" ta="center" py="xl">
          {FEATURE_ICONS[id]} {FEATURE_LABELS[id]}は今は使えません。
        </Text>
      ) : id === "room" ? (
        room.view === "room" ? (
          <RoomInside />
        ) : (
          <RoomDoor />
        )
      ) : id === "shogi" ? (
        <ShogiPanel page />
      ) : id === "game" ? (
        <MinigamePanel page />
      ) : id === "offkai" ? (
        <OffkaiPanel page />
      ) : watch.open && watch.mode === "docked" ? (
        <WatchPanel page />
      ) : null}
    </section>
  );
}

/** 部室に入る前: ボイスにいる人数と入口（アプリの RoomDoor と同じ）。 */
function RoomDoor() {
  const room = useRoomSnap();
  const inRoom = room.members.filter((m) => m.mode === "room").length;
  return (
    <div data-cx="room-door" style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, height: "100%", padding: 16 }}>
      <div aria-hidden style={{ fontSize: 54, lineHeight: 1 }}>
        🏠
      </div>
      <Text fw={600} size="lg">
        部室
      </Text>
      {inRoom > 0 && (
        <Text size="sm" c="dimmed">
          部室に {inRoom} 人
        </Text>
      )}
      <Button color="green" loading={room.busy} onClick={() => void setRoomView("room")} data-cx="room-enter">
        部室に入る
      </Button>
      {room.notice && (
        <Text size="xs" c="dimmed" ta="center">
          {room.notice}
        </Text>
      )}
    </div>
  );
}

/** 部室の中: 操作と地図、「出る」。 */
function RoomInside() {
  const room = useRoomSnap();
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <div style={{ display: "flex", justifyContent: "flex-end", padding: "4px 10px 0" }}>
        <Button size="compact-sm" variant="subtle" color="gray" disabled={room.busy} onClick={() => void setRoomView("text")} data-cx="room-leave">
          部室を出る
        </Button>
      </div>
      <div style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
        <RoomOverlayContent />
      </div>
    </div>
  );
}

/** 部室にいて、部室のページを見ていない間のチャットの上の 1 行（アプリの RoomHereBar と同じ）。 */
export function RoomHereBar({ onOpen, extra, onRoomPage = false }: { onOpen: () => void; extra?: ReactNode; onRoomPage?: boolean }) {
  const room = useRoomSnap();
  const voice = useVoiceSnap();
  if (room.status !== "enabled" || room.view !== "room" || onRoomPage) {
    // 部室にいないときは右端の部品（チャットの読み上げ）だけ
    return extra ? (
      <div style={{ display: "flex", justifyContent: "flex-end", padding: "4px 10px 0", flexShrink: 0 }}>{extra}</div>
    ) : null;
  }
  const connected = voice.phase === "connected" || voice.phase === "reconnecting";
  return (
    <div
      data-cx="room-here-bar"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        padding: "5px 10px",
        background: "color-mix(in srgb, #16a34a 8%, var(--bg-surface, #fff))",
        borderBottom: "1px solid var(--border-light, #e7ebe8)",
        flexShrink: 0,
        flexWrap: "wrap",
      }}
    >
      <Text size="xs" fw={700}>
        🏠 部室にいます
      </Text>
      {voice.micOn && (
        <Text size="xs" c="green.7">
          🎙 話せます
        </Text>
      )}
      <span style={{ flex: 1 }} />
      {connected && (
        <Button size="compact-xs" variant="default" disabled={voice.micBusy} onClick={() => void setRoomMic(!voice.micOn)}>
          {voice.micOn ? "マイクを切る" : "マイク"}
        </Button>
      )}
      <Button size="compact-xs" variant="default" onClick={onOpen}>
        部室へ
      </Button>
      <Button size="compact-xs" variant="default" aria-label="部室を出る" disabled={room.busy} onClick={() => void setRoomView("text")}>
        出る
      </Button>
      {extra}
    </div>
  );
}

/** 📺 の浮かぶ窓（みんなで見るのページの外）。浮かぶ形のときだけ描く。 */
export function FloatingWatch() {
  const watch = useWatch();
  if (!watch.open || watch.mode !== "floating") return null;
  return <WatchPanel />;
}
