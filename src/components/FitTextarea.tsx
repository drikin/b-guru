"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Textarea, type TextareaProps } from "@mantine/core";
import { useMergedRef } from "@mantine/hooks";
import { fitPlaceholder, placeholderCandidates } from "@/lib/fit-placeholder";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

let canvas: CanvasRenderingContext2D | null = null;

/** 欄の中の、文字を置ける幅と、その字体での文字の幅。隠れていて測れないときは null。 */
function fitTo(node: HTMLTextAreaElement, candidates: readonly string[]): string | null {
  const cs = window.getComputedStyle(node);
  const width = node.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  if (!(width > 0)) return null;
  canvas ??= document.createElement("canvas").getContext("2d");
  const ctx = canvas;
  if (!ctx) return null;
  ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const spacing = parseFloat(cs.letterSpacing) || 0;
  // 2px: 画面と canvas の端数の差で折り返さないように。
  return fitPlaceholder(candidates, width - 2, (s) => ctx.measureText(s).width + spacing * s.length);
}

/**
 * Mantine の Textarea と同じ。案内文だけ、欄の幅に合わせて 1 行に収まる文を選ぶ（fit-placeholder.ts）。
 * 複数行の入力欄はすべてこれを使う（autosize の欄は、案内文が折り返すと空でも伸びてしまう）。
 */
export function FitTextarea({ placeholder, ref, ...props }: Omit<TextareaProps, "placeholder"> & {
  /** 1 つの文か、長い順の候補。終わりの（…）は、入らなければ自動で落とす。 */
  placeholder?: string | readonly string[];
  ref?: React.Ref<HTMLTextAreaElement>;
}) {
  const own = useRef<HTMLTextAreaElement>(null);
  const merged = useMergedRef(own, ref);
  const key = placeholder === undefined ? "" : JSON.stringify(placeholder);
  const candidates = useMemo(() => (key ? placeholderCandidates(JSON.parse(key) as string | string[]) : []), [key]);
  // 測るまでは、いちばん短い文（隠れたままの欄を伸ばさない）。
  const [shown, setShown] = useState<string>();
  useIsoLayoutEffect(() => {
    const node = own.current;
    if (!node || candidates.length === 0) return;
    const fit = () => {
      const s = fitTo(node, candidates);
      if (s !== null) setShown(s);
    };
    fit();
    let last = node.clientWidth;
    const ro = new ResizeObserver(() => {
      if (node.clientWidth === last) return; // 高さだけの変化（打っている間）は測り直さない
      last = node.clientWidth;
      fit();
    });
    ro.observe(node);
    // 設定の文字サイズ（html[data-font-size]）は、欄の幅が変わらなくても字の幅を変える。
    const mo = new MutationObserver(fit);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-font-size"] });
    document.fonts?.addEventListener("loadingdone", fit);
    return () => {
      ro.disconnect();
      mo.disconnect();
      document.fonts?.removeEventListener("loadingdone", fit);
    };
  }, [candidates]);
  const text = shown !== undefined && (shown === "" || candidates.some((c) => c === shown || (shown.endsWith("…") && c.startsWith(shown.slice(0, -1)))))
    ? shown
    : candidates[candidates.length - 1];
  // 見出しの無い欄の読み上げの名前。案内文は幅で変わるので、変わらない文を付ける。
  const ariaLabel = props["aria-label"] ?? (props.label ? undefined : candidates[candidates.length - 1]);
  return <Textarea ref={merged} placeholder={text} {...props} aria-label={ariaLabel} />;
}
