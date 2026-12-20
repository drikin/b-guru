"use client";
/**
 * 新しいデザイン（案 B「二列と引き出し」、2026-12-20 オーナーが選択）の切り替え。
 *
 * 2026-12-20 から全員の既定（Mac アプリの中を除く）。設定の「新しいデザイン（試験中）」か ?ui=old で今のデザインに戻せる。
 * この端末のブラウザに覚える。<html data-ui="b"> を付け、見た目は globals.css の
 * html[data-ui="b"] で、組み立て（右の列を引き出しにする等）は page.tsx で切り替える。
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";

import { UI_KEY, uiBFrom } from "./ui-b-early";

export { UI_KEY };

export function readUiB(): boolean {
  try {
    return uiBFrom(localStorage.getItem(UI_KEY), navigator.userAgent);
  } catch {
    return uiBFrom(null, navigator.userAgent);
  }
}

const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useUiB(): [boolean, (on: boolean) => void] {
  // サーバでは常に旧デザイン。ブラウザでは保存値（head のスクリプトが ?ui= を先に保存している）。
  const on = useSyncExternalStore(subscribe, readUiB, () => false);
  // 付けるだけにする。外すのは set() だけ（hydration の間は on=false になるので、ここで外すと
  // head のスクリプトが付けた印が一瞬消え、旧デザインに戻ってから新デザインになる）。
  useEffect(() => {
    if (on) document.documentElement.dataset.ui = "b";
  }, [on]);
  const set = useCallback((v: boolean) => {
    try {
      localStorage.setItem(UI_KEY, v ? "b" : "old");
    } catch {
      /* 保存できない環境では切り替わらない（readUiB が保存値を読むため） */
    }
    if (v) document.documentElement.dataset.ui = "b";
    else delete document.documentElement.dataset.ui;
    listeners.forEach((fn) => fn());
  }, []);
  return [on, set];
}

/**
 * 新しいデザインの「チャットを横に並べる」（試作 B の右上のボタン、2026-12-20 オーナー
 * 「タイムラインとチャットも二重にできるの楽しみにしてた」）。広い画面（75em 以上）だけ、
 * タイムラインの右にチャットの列を出す。入・切はこの端末のブラウザに覚える（既定は切）。
 */
export const CHAT_SIDE_KEY = "bguru-chat-side";
let chatSideMem: boolean | null = null; // 保存できない環境でもその場では切り替わるように
const chatSideListeners = new Set<() => void>();
function readChatSide(): boolean {
  if (chatSideMem !== null) return chatSideMem;
  try {
    return localStorage.getItem(CHAT_SIDE_KEY) === "1";
  } catch {
    return false;
  }
}
function subscribeChatSide(fn: () => void) {
  chatSideListeners.add(fn);
  return () => chatSideListeners.delete(fn);
}
export function useChatSidePref(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(subscribeChatSide, readChatSide, () => false);
  const set = useCallback((v: boolean) => {
    chatSideMem = v;
    try {
      localStorage.setItem(CHAT_SIDE_KEY, v ? "1" : "0");
    } catch {
      /* その場だけ覚える */
    }
    chatSideListeners.forEach((fn) => fn());
  }, []);
  return [on, set];
}

/** 横に並べられる広さか（globals.css の html[data-chat-side] と同じ 75em）。 */
export const CHAT_SIDE_QUERY = "(min-width: 75em)";
function subscribeWide(fn: () => void) {
  const m = window.matchMedia(CHAT_SIDE_QUERY);
  m.addEventListener("change", fn);
  return () => m.removeEventListener("change", fn);
}
export function useChatSideWide(): boolean {
  return useSyncExternalStore(subscribeWide, () => window.matchMedia(CHAT_SIDE_QUERY).matches, () => false);
}
