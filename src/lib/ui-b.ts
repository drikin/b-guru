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
