"use client";
/* 🎮 散財ダッシュ（Web）。チャットの上の「テキスト｜ルーム｜☗」の隣に「🎮」、開くと上にゲーム・下にチャット。
 *
 *   GameToggles     ☗ と 🎮 のボタン（どちらも出していない人には何も出さない。ルームが無いときは 1 行に並べる）
 *   MinigameToggle  「🎮」（アイコンだけ。ラベル「ゲーム」。MINIGAME_ENABLED で出していない人には出さない）
 *   MinigamePanel   ゲームの部品（lib/minigame/game.ts。アプリの WebView と同じ）。開いている間だけ作り、閉じたら捨てる。
 * 状態は lib/minigame-client.ts（React の外）。 */
import { createPortal } from "react-dom";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActionIcon, Tooltip, useComputedColorScheme } from "@mantine/core";
import { bigViewHeight, setBigView, useBigHost, useBigView } from "@/lib/big-view";
import type { DashGame } from "@/lib/minigame/game";
import {
  WebHost,
  getServerSnapshot,
  getSnapshot,
  loadMinigame,
  setMinigameOpen,
  subscribe,
  type MinigameSnapshot,
} from "@/lib/minigame-client";
import { ShogiToggle } from "@/components/shogi/ShogiPanel";
import { WatchToggle, useWatch } from "@/components/watch/WatchPanel";
import { OffkaiToggle, useOffkai } from "@/components/offkai/OffkaiPanel";
import {
  getServerSnapshot as getShogiServerSnapshot,
  getSnapshot as getShogiSnapshot,
  subscribe as subscribeShogi,
} from "@/lib/shogi-client";

function useMinigame(): MinigameSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export function MinigameToggle() {
  const s = useMinigame();
  useEffect(() => {
    if (s.status === "unknown") void loadMinigame();
  }, [s.status]);
  if (s.status !== "enabled") return null;
  return (
    <Tooltip label="ゲーム（散財ダッシュ）" openDelay={400}>
      <ActionIcon
        size="md"
        variant={s.open ? "filled" : "light"}
        color="green"
        aria-label="ゲーム"
        title="ゲーム"
        aria-pressed={s.open}
        data-cx="minigame-toggle"
        onClick={() => setMinigameOpen(!s.open)}
      >
        <span aria-hidden style={{ fontSize: 15, lineHeight: 1 }}>
          🎮
        </span>
      </ActionIcon>
    </Tooltip>
  );
}

/** ☗ と 🎮 を並べる。row = ルームが無いとき（自分の行に置く）。 */
export function GameToggles({ row = false }: { row?: boolean }) {
  const mg = useMinigame();
  const shogi = useSyncExternalStore(subscribeShogi, getShogiSnapshot, getShogiServerSnapshot);
  const watch = useWatch();
  const offkai = useOffkai();
  useEffect(() => {
    if (mg.status === "unknown") void loadMinigame();
  }, [mg.status]);
  const items = (
    <>
      <ShogiToggle />
      <MinigameToggle />
      {/* 📺 YouTube 共同鑑賞（WATCH_ENABLED の人だけ） */}
      <WatchToggle />
      {/* 🍻 オフ会（OFFKAI_ENABLED の人だけ。開催中は点） */}
      <OffkaiToggle />
      {/* ✉️ DM は上のタブ（タイムライン・☆・🔖・チャット・DM）へ移した（2026-11-08） */}
    </>
  );
  if (!row) return <div style={{ display: "flex", gap: 6, alignItems: "center" }}>{items}</div>;
  if (mg.status !== "enabled" && shogi.status !== "enabled" && watch.status !== "enabled" && offkai.status !== "enabled") {
    // 読み込み中・どちらも無い: 行を取らない（ただしボタンの読み込みは走らせる）
    return <div style={{ display: "none" }}>{items}</div>;
  }
  return <div style={{ padding: "6px 10px 0", display: "flex", gap: 6, alignItems: "center" }}>{items}</div>;
}

/** ゲームの高さの上限: チャット欄の高さの半分（残りでチャットが見える。アプリと同じ。ゲームは横幅いっぱいまで広がる）。 */
function usePanelMax(slotEl: HTMLDivElement | null, on: boolean, page = false): number {
  const [max, setMax] = useState(260);
  useEffect(() => {
    const col = slotEl?.parentElement;
    if (!on || !col || typeof ResizeObserver === "undefined") return;
    // ページ（左のメニューの 🎮）では置き場所の高さいっぱい。
    const update = () => setMax(page ? Math.max(200, col.clientHeight) : Math.round(Math.max(150, Math.min(520, col.clientHeight * 0.5))));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(col);
    return () => ro.disconnect();
  }, [slotEl, on, page]);
  return max;
}

/** page: 左のメニュー・下のタブの「🎮」のページとして出す（大きく表示は出さない。2026-12-20 アプリと同じ形に）。 */
export function MinigamePanel({ page = false }: { page?: boolean } = {}) {
  const s = useMinigame();
  const shogiOpen = useSyncExternalStore(subscribeShogi, () => getShogiSnapshot().open, () => false);
  const ref = useRef<HTMLDivElement>(null);
  const on = s.status === "enabled" && s.open;
  const bigView = useBigView("game", false);
  const big = bigView && !page;
  const { host, slot, slotEl } = useBigHost(big);
  const small = usePanelMax(slotEl, on, page);
  const max = big ? bigViewHeight() : small;
  useEffect(() => {
    if (!on && big) setBigView(null);
  }, [on, big]);
  // ☗ を開いたらこちらは閉じる（2 つ重ねない）。
  useEffect(() => {
    if (shogiOpen && getSnapshot().open) setMinigameOpen(false);
  }, [shogiOpen]);
  if (!on) return null;
  const panel = (
    <div
      ref={ref}
      data-cx="minigame-panel"
      style={{
        borderBottom: "1px solid var(--border-green-soft, var(--mantine-color-default-border))",
        padding: "6px 8px",
        flex: "0 0 auto",
        overflow: "hidden",
        boxSizing: "border-box",
        position: "relative",
        ...(big ? { flex: 1, minHeight: 0, display: "flex", alignItems: "center", borderBottom: "none" } : {}),
        ...(page ? { borderBottom: "none" } : {}),
      }}
    >
      {!page && <ActionIcon
        variant="filled"
        color="dark"
        size="sm"
        style={{ position: "absolute", top: 8, right: 8, zIndex: 2, opacity: 0.75 }}
        aria-label={big ? "散財ダッシュを元の大きさに戻す" : "散財ダッシュを大きく表示"}
        title={big ? "元の大きさに戻す（Esc）" : "大きく表示"}
        onClick={() => setBigView(big ? null : "game")}
      >
        {big ? "⤡" : "⤢"}
      </ActionIcon>}
      <GameView s={s} maxHeight={max - 12} />
    </div>
  );
  // 大きく表示はページ直下に出す（チャットの上に重ねる層の重なり順の中だと、左のメニューや上のタブの下に隠れる）
  return (
    <>
      <div ref={slot} />
      {host ? createPortal(panel, host) : panel}
    </>
  );
}

function GameView({ s, maxHeight }: { s: MinigameSnapshot; maxHeight: number }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const game = useRef<DashGame | null>(null);
  const scheme = useComputedColorScheme("light");
  const maxRef = useRef(maxHeight);
  useEffect(() => {
    maxRef.current = maxHeight;
  }, [maxHeight]);
  useEffect(() => {
    let g: DashGame | null = null;
    let cancelled = false;
    // ゲームの部品（描画・ドット絵）は開いたときに読み込む（main の束を重くしない）。
    void import("@/lib/minigame/game").then(({ DashGame }) => {
      if (cancelled || !ref.current) return;
      g = new DashGame(ref.current, new WebHost(), { theme: scheme, maxHeight: maxRef.current });
      game.current = g;
      const snapNow = getSnapshot();
      if (snapNow.info) g.setInfo(snapNow.info);
      if (snapNow.topToday) g.setTopToday(snapNow.topToday);
    });
    return () => {
      cancelled = true;
      g?.destroy();
      game.current = null;
    };
    // 作るのは 1 回だけ（大きさ・テーマ・情報は下の effect で渡す）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (s.info) game.current?.setInfo(s.info);
  }, [s.info]);
  useEffect(() => {
    if (s.topToday) game.current?.setTopToday(s.topToday);
  }, [s.topToday]);
  useEffect(() => {
    game.current?.setMaxHeight(maxHeight);
  }, [maxHeight]);
  useEffect(() => {
    game.current?.setTheme(scheme);
  }, [scheme]);
  return <div ref={ref} style={{ width: "100%" }} />;
}

