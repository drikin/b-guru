"use client";
/* 🔍 盤で振り返り — 終わった対局の、自分の分かれ目（損の大きかった手）を盤で 1 つずつ見る。本人だけ。
 * 場面ごとに「指す前・指した手・良かった手」の 3 つの局面を切り替える。材料はサーバの GET games/{id}/review
 * （src/lib/shogi-coach/review-run.ts。コーチの記録を読むだけで、ここでは読み直さない）。 */
import { useEffect, useState } from "react";
import { Button, Group, SegmentedControl, Text, useComputedColorScheme } from "@mantine/core";
import ShogiBoard from "./ShogiBoard";
import { shogiReviewApi, type ShogiReview } from "@/lib/shogi-client";

type View = "before" | "played" | "best";

export default function ReviewView({ gameId, names, onClose }: { gameId: number; names: { black: string; white: string }; onClose: () => void }) {
  const scheme = useComputedColorScheme("light");
  const [rv, setRv] = useState<ShogiReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [idx, setIdx] = useState(0);
  const [view, setView] = useState<View>("played");
  const [boardMax, setBoardMax] = useState<number | undefined>(undefined);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!box || typeof ResizeObserver === "undefined") return;
    const update = () => setBoardMax(Math.max(200, Math.floor(box.clientHeight)));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(box);
    return () => ro.disconnect();
  }, [box]);

  useEffect(() => {
    let alive = true;
    void shogiReviewApi(gameId).then((r) => {
      if (!alive) return;
      if (r.status === 200 && r.body?.review) setRv(r.body.review);
      else setError(r.status === 0 ? "通信できませんでした" : (r.body?.error ?? "振り返りを読み込めませんでした"));
    });
    return () => {
      alive = false;
    };
  }, [gameId]);

  const m = rv?.moments[idx] ?? null;
  const go = (i: number) => {
    setIdx(i);
    setView("played");
  };
  const sfen = !m ? null : view === "before" ? m.sfen_before : view === "best" && m.sfen_best ? m.sfen_best : m.sfen_played;
  const last = !m ? null : view === "before" ? m.last_before : view === "best" && m.best ? m.best : m.played;
  const text = !m
    ? (rv?.summary ?? "")
    : view === "before"
      ? `📍 ${m.ply}手目の前の局面だわん。自分ならどう指す？`
      : view === "best" && m.text_best
        ? m.text_best
        : m.text_played;
  const side = m?.side ?? rv?.side ?? "black";
  const top = side === "black" ? names.white : names.black;
  const bottom = side === "black" ? names.black : names.white;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: 1, minHeight: 0 }} data-cx="shogi-review">
      <Group gap={6} justify="space-between" wrap="nowrap">
        <Text size="xs" c="dimmed" style={{ flex: 1 }}>
          🔍 振り返り{rv && rv.moments.length > 0 ? `・分かれ目 ${idx + 1} / ${rv.moments.length}` : ""}
        </Text>
        <Button size="compact-xs" variant="subtle" color="gray" onClick={onClose}>
          対局に戻る
        </Button>
      </Group>
      <div ref={setBox} style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
        {m && sfen ? (
          <ShogiBoard
            key={`${m.ply}:${view}`}
            sfen={sfen}
            myColor={null}
            orientation={side}
            lastMove={last}
            canMove={false}
            theme={scheme === "dark" ? "dark" : "light"}
            maxHeight={boardMax}
            commentary={{ text, evalCp: null, coach: true }}
            topLabel={top}
            bottomLabel={bottom}
          />
        ) : (
          <Text size="sm" c="dimmed">
            {error ?? (rv ? rv.summary : "読み込み中…")}
          </Text>
        )}
      </div>
      {m && (
        <Group gap={6} justify="center" wrap="wrap">
          <SegmentedControl
            size="xs"
            value={view}
            onChange={(v) => setView(v as View)}
            data={[
              { value: "before", label: "指す前" },
              { value: "played", label: "指した手" },
              { value: "best", label: "良かった手", disabled: !m.sfen_best },
            ]}
          />
          <Button size="xs" variant="default" disabled={idx === 0} onClick={() => go(idx - 1)}>
            ◀ 前の場面
          </Button>
          <Button size="xs" variant="default" disabled={!rv || idx >= rv.moments.length - 1} onClick={() => go(idx + 1)}>
            次の場面 ▶
          </Button>
        </Group>
      )}
    </div>
  );
}
