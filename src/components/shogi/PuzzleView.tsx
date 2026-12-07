"use client";
/* 🧩 練習問題（詰将棋・手筋）— 盤は対局と同じ部品。問題は段階に合わせてサーバが選ぶ（src/lib/shogi-coach/puzzle-run.ts）。
 * 帯（コーチの 🎓）に問題文・答え合わせ・ヒントを出す。対局ではないので「1 局ずつ」とは関係なく、いつでも開ける。 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Group, Text, useComputedColorScheme } from "@mantine/core";
import ShogiBoard from "./ShogiBoard";
import { shogiPuzzleApi } from "@/lib/shogi-client";
import type { Side } from "@/lib/shogi-rules";

type Puzzle = { id: string; kind: "tsume" | "tesuji"; n: number; tier: number; sfen: string; side: Side; prompt: string; legal_moves: string[] };
type Stats = { solved: number; streak: number; tier: number };
type MoveOut = {
  result: "continue" | "solved" | "wrong" | "unknown";
  text: string;
  sfen: string;
  last_move: { usi: string; label: string } | null;
  legal_moves: string[];
  left: number;
  stats?: Stats;
};

const TIER_NAME = ["", "入門", "初級", "中級", "上級"];

export default function PuzzleView({ settings }: { settings?: { confirmMove?: boolean; moveHints?: boolean } }) {
  const scheme = useComputedColorScheme("light");
  const [pz, setPz] = useState<Puzzle | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [sfen, setSfen] = useState("");
  const [legal, setLegal] = useState<string[]>([]);
  const [last, setLast] = useState<{ usi: string; label: string } | null>(null);
  const [moves, setMoves] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [state, setState] = useState<"loading" | "play" | "busy" | "done" | "error">("loading");
  // 盤を描き直すための数（不正解のとき「送信中」の手を消す）
  const [epoch, setEpoch] = useState(0);
  const boardBox = useRef<HTMLDivElement>(null);
  const [boardMax, setBoardMax] = useState<number | undefined>(undefined);
  useEffect(() => {
    const el = boardBox.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => setBoardMax(Math.max(200, Math.floor(el.clientHeight)));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const apply = useCallback((r: { status: number; body: ({ puzzle: Puzzle; stats: Stats } & { error?: string }) | null }) => {
    if (r.status !== 200 || !r.body?.puzzle) {
      setText(r.body?.error ?? "問題を読み込めませんでした");
      setState("error");
      return;
    }
    const p = r.body.puzzle;
    setPz(p);
    setStats(r.body.stats);
    setSfen(p.sfen);
    setLegal(p.legal_moves);
    setLast(null);
    setMoves([]);
    setText(p.prompt);
    setState("play");
  }, []);

  const next = async () => {
    setState("loading");
    apply(await shogiPuzzleApi<{ puzzle: Puzzle; stats: Stats }>("next"));
  };

  useEffect(() => {
    let alive = true;
    void shogiPuzzleApi<{ puzzle: Puzzle; stats: Stats }>("next").then((r) => {
      if (alive) apply(r);
    });
    return () => {
      alive = false;
    };
  }, [apply]);

  const play = async (usi: string) => {
    if (!pz || state !== "play") return;
    const all = [...moves, usi];
    setState("busy");
    const r = await shogiPuzzleApi<MoveOut>(`${pz.id}/move`, { moves: all });
    const o = r.body;
    if (r.status !== 200 || !o) {
      setText(r.status === 0 ? "通信できませんでした。もう一度指してください" : (o?.error ?? "答え合わせができませんでした"));
      setEpoch((n) => n + 1);
      setState("play");
      return;
    }
    setText(o.text);
    if (o.result === "continue") {
      setMoves(all);
      setSfen(o.sfen);
      setLegal(o.legal_moves);
      setLast(o.last_move);
      setState("play");
    } else if (o.result === "solved") {
      setMoves(all);
      setSfen(o.sfen);
      setLast(o.last_move);
      if (o.stats) setStats(o.stats);
      setState("done");
    } else {
      setEpoch((n) => n + 1);
      setState("play");
    }
  };

  const hint = async () => {
    if (!pz) return;
    const r = await shogiPuzzleApi<{ text: string }>(`${pz.id}/hint`, { moves });
    setText(r.status === 200 && r.body ? r.body.text : "ヒントを出せませんでした");
  };

  const answer = async () => {
    if (!pz) return;
    const r = await shogiPuzzleApi<{ text: string }>(`${pz.id}/answer`, { moves });
    if (r.status === 200 && r.body) {
      setText(r.body.text);
      setState("done");
    }
  };

  const playing = state === "play";
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: 1, minHeight: 0 }} data-cx="shogi-puzzle">
      <Group gap={6} justify="space-between" wrap="nowrap">
        <Text size="xs" c="dimmed" style={{ flex: 1 }}>
          🧩 練習問題{pz ? `・${TIER_NAME[pz.tier] ?? ""}` : ""}
          {stats ? `・解いた ${stats.solved} 問${stats.streak >= 2 ? `・${stats.streak} 問連続 🔥` : ""}` : ""}
        </Text>
      </Group>
      <div ref={boardBox} style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
        {pz && (
          <ShogiBoard
            key={`${pz.id}:${epoch}`}
            sfen={sfen}
            myColor={pz.side}
            orientation={pz.side}
            lastMove={last}
            canMove={playing}
            legalMoves={legal}
            settings={settings}
            theme={scheme === "dark" ? "dark" : "light"}
            maxHeight={boardMax}
            commentary={{ text, evalCp: null, coach: true }}
            topLabel={pz.side === "black" ? "後手（玉方）" : "先手（玉方）"}
            bottomLabel={pz.side === "black" ? "先手（あなた）" : "後手（あなた）"}
            canHint={playing}
            onHint={() => void hint()}
            onMove={(usi) => void play(usi)}
          />
        )}
        {!pz && (
          <Text size="sm" c="dimmed">
            {state === "error" ? text : "読み込み中…"}
          </Text>
        )}
      </div>
      <Group gap={6} justify="center">
        {state === "done" || state === "error" ? (
          <Button size="xs" color="green" onClick={() => void next()}>
            次の問題
          </Button>
        ) : (
          <>
            <Button size="xs" variant="default" disabled={!playing} onClick={() => void answer()}>
              答えを見る
            </Button>
            <Button size="xs" variant="subtle" color="gray" disabled={!playing} onClick={() => void next()}>
              別の問題
            </Button>
          </>
        )}
      </Group>
    </div>
  );
}
