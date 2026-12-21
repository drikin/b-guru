"use client";
/* ☗ 将棋（Web）。チャットの上の「テキスト｜ルーム」の隣に「☗ 将棋」、開くと上に盤・下にチャット。
 *
 *   ShogiToggle     「☗ 将棋」のボタン（SHOGI_ENABLED で出していない人には何も出さない）
 *   ShogiPanel      ロビー（募集・指名・届いた申し込み・対局中・最近の結果）と盤（対局・観戦・再生）
 *   ShogiChatCard   チャットに流れる kind "shogi" の対局中カード（盤の小さな絵・観戦する）
 * 状態は lib/shogi-client.ts（React の外）。盤は lib/shogi-board/board.ts（アプリの WebView と同じ部品）。 */
import { createPortal } from "react-dom";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ActionIcon, Badge, Button, CloseButton, Group, Switch, Text, useComputedColorScheme } from "@mantine/core";
import { bigViewHeight, setBigView, useBigHost, useBigView } from "@/lib/big-view";
import ShogiBoard from "./ShogiBoard";
import PuzzleView from "./PuzzleView";
import ReviewView from "./ReviewView";
import {
  acceptShogiGame,
  cancelShogiGame,
  clearShogiNotice,
  clockNow,
  commentaryFor,
  createShogiGame,
  declineShogiGame,
  fmtClock,
  getServerSnapshot,
  getSnapshot,
  loadShogi,
  myColorIn,
  openShogiGame,
  playShogiMove,
  requestShogiHint,
  resignShogiGame,
  selectGame,
  setShogiOpen,
  setShogiSettings,
  startBeagleGame,
  subscribe,
  watchShogiGame,
  type ShogiSnapshot,
} from "@/lib/shogi-client";
import { END_REASON_LABEL, INITIAL_SFEN, type EndReason, type Side } from "@/lib/shogi-rules";
import type { ShogiGameDto } from "@/lib/shogi-types";

function useShogi(): ShogiSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}


/** ロビーの「最近の結果」（同上、一旦出さない）。true で戻る。 */
const SHOW_RECENT_RESULTS = false;
/** ビーグル（AI）の表示名（サーバの system アカウント）。 */
const BEAGLE_NAME = "ビーグル";

/** ☗ のボタン（アイコンだけ。ドリキン 2026-10-21「☗ 将棋の文字をやめて ☗ のアイコンだけに」。
 *  読み上げ・ツールチップは「将棋」のまま）。row = 行に置く（ルームが無いとき、ボイスのバーの上）。 */
export function ShogiToggle({ row = false }: { row?: boolean }) {
  const s = useShogi();
  useEffect(() => {
    if (s.status === "unknown") void loadShogi();
  }, [s.status]);
  if (s.status !== "enabled") return null;
  const mineActive = s.games.filter((g) => g.status === "active" && myColorIn(g, s.me)).length;
  const offers = s.games.filter((g) => g.status === "offered" && g.invitee?.user_id === s.me).length;
  const live = s.games.filter((g) => g.status === "active").length;
  const btn = (
    <Button
      size="compact-sm"
      variant={s.open ? "filled" : "light"}
      color="green"
      aria-pressed={s.open}
      aria-label="将棋"
      data-cx="shogi-toggle"
      onClick={() => setShogiOpen(!s.open)}
      title={live ? `将棋（対局中 ${live} 局）` : "将棋"}
      px={8}
    >
      <span aria-hidden>☗</span>
      {offers + mineActive > 0 && (
        <Badge size="xs" color="red" ml={6} circle>
          {offers + mineActive}
        </Badge>
      )}
      {offers + mineActive === 0 && live > 0 && (
        <Text span size="xs" ml={4} style={{ opacity: 0.8 }}>
          {live}
        </Text>
      )}
    </Button>
  );
  if (!row) return btn;
  return (
    <div style={{ padding: "6px 10px 0", display: "flex", justifyContent: "flex-start" }}>{btn}</div>
  );
}

/** 将棋の画面はチャット欄の高さの約半分まで（ルームの地図と同じ考え方）。残りでチャットが見える。 */
function usePanelMax(slotEl: HTMLDivElement | null, on: boolean, page = false): number {
  const [max, setMax] = useState(420);
  useEffect(() => {
    const col = slotEl?.parentElement;
    if (!on || !col || typeof ResizeObserver === "undefined") return;
    // ページ（左のメニューの ☗）では置き場所の高さいっぱい。チャットの中では半分ほど。
    const update = () =>
      setMax(page ? Math.max(320, col.clientHeight) : Math.round(Math.max(420, Math.min(660, col.clientHeight * 0.52))));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(col);
    return () => ro.disconnect();
  }, [slotEl, on, page]);
  return max;
}


/** page: 左のメニュー・下のタブの「☗ 将棋」のページとして出す（大きく表示・閉じるは出さない。2026-12-20 アプリと同じ形に）。 */
export function ShogiPanel({ page = false }: { page?: boolean } = {}) {
  const s = useShogi();
  const ref = useRef<HTMLDivElement>(null);
  // 🧩 練習問題を開いている（対局を選ぶ・ロビーに戻ると閉じる）
  const [puzzle, setPuzzle] = useState(false);
  const fixed = !!s.selectedId || puzzle;
  const on = s.status === "enabled" && s.open;
  const bigView = useBigView("shogi");
  const big = bigView && !page;
  const { host, slot, slotEl } = useBigHost(big);
  const small = usePanelMax(slotEl, on, page);
  const max = big ? bigViewHeight() : small;
  useEffect(() => {
    if (!on && big) setBigView(null);
  }, [on, big]);
  if (!on) return null;
  const panel = (
    <div
      ref={ref}
      data-cx="shogi-panel"
      style={{
        borderBottom: "1px solid var(--border-green-soft, var(--mantine-color-default-border))",
        padding: "6px 8px 8px",
        flex: "0 0 auto",
        // 対局中は高さを決めて、盤が残りにぴったり収まる（スクロールしない。ドリキン 2026-10-21）。
        ...(fixed
          ? { height: max, display: "flex", flexDirection: "column" as const, overflow: "hidden" }
          : { maxHeight: max, overflowY: "auto" as const, overscrollBehavior: "contain" as const }),
        boxSizing: "border-box",
        ...(big ? { flex: 1, minHeight: 0, borderBottom: "none" } : {}),
        ...(page ? { borderBottom: "none" } : {}),
      }}
    >
      <Group gap={6} justify="space-between" wrap="nowrap" mb={4}>
        <GameTabs s={s} puzzle={puzzle} onLobby={() => setPuzzle(false)} />
        {!page && <Group gap={2} wrap="nowrap">
          <ActionIcon
            variant="subtle"
            color="gray"
            size="sm"
            aria-label={big ? "将棋を元の大きさに戻す" : "将棋を大きく表示"}
            title={big ? "元の大きさに戻す（Esc）" : "大きく表示"}
            onClick={() => setBigView(big ? null : "shogi")}
          >
            {big ? "⤡" : "⤢"}
          </ActionIcon>
          <CloseButton size="sm" aria-label="将棋を閉じる" onClick={() => setShogiOpen(false)} />
        </Group>}
      </Group>
      {s.notice && (
        <Group gap={4} wrap="nowrap" align="flex-start" mb={4}>
          <Text size="xs" c="orange" style={{ flex: 1 }} role="status">
            {s.notice}
          </Text>
          <CloseButton size="xs" aria-label="閉じる" onClick={clearShogiNotice} />
        </Group>
      )}
      {/* key: 別の対局に移ったら再生位置・反転・投了の確認を戻す */}
      {s.selectedId ? (
        <GameView key={s.selectedId} s={s} />
      ) : puzzle ? (
        <PuzzleView settings={s.settings} />
      ) : (
        <Lobby s={s} onPuzzle={() => setPuzzle(true)} />
      )}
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

function GameTabs({ s, puzzle, onLobby }: { s: ShogiSnapshot; puzzle: boolean; onLobby: () => void }) {
  const mine = s.games.filter((g) => g.status === "active" && myColorIn(g, s.me));
  const watching = s.selectedId && !mine.some((g) => g.id === s.selectedId) ? s.games.find((g) => g.id === s.selectedId) : null;
  return (
    <Group gap={4} wrap="wrap" style={{ flex: 1 }}>
      <Button
        size="compact-xs"
        variant={s.selectedId || puzzle ? "subtle" : "light"}
        color="green"
        onClick={() => {
          onLobby();
          selectGame(null);
        }}
      >
        ロビー
      </Button>
      {puzzle && !s.selectedId && (
        <Button size="compact-xs" variant="light" color="green">
          🧩 練習問題
        </Button>
      )}
      {mine.map((g) => {
        const my = myColorIn(g, s.me)!;
        const opp = my === "black" ? g.white : g.black;
        const myTurn = g.turn === my;
        return (
          <Button
            key={g.id}
            size="compact-xs"
            variant={s.selectedId === g.id ? "light" : "subtle"}
            color={myTurn ? "red" : "green"}
            onClick={() => selectGame(g.id)}
            title={myTurn ? "あなたの番" : "相手の番"}
          >
            {opp?.name ?? "?"}
            {myTurn ? " ●" : ""}
          </Button>
        );
      })}
      {watching && (
        <Button size="compact-xs" variant="light" color="gray">
          {watching.status === "ended" ? "🎞" : "👀"} {watching.black?.name ?? "?"} vs {watching.white?.name ?? "?"}
        </Button>
      )}
    </Group>
  );
}

// ─────────────────────────── ロビー

function Lobby({ s, onPuzzle }: { s: ShogiSnapshot; onPuzzle: () => void }) {
  const me = s.me;
  const offersToMe = s.games.filter((g) => g.status === "offered" && g.invitee?.user_id === me);
  const myPending = s.games.filter((g) => (g.status === "open" || g.status === "offered") && g.creator.user_id === me);
  const openOthers = s.games.filter((g) => g.status === "open" && g.creator.user_id !== me);
  const active = s.games
    .filter((g) => g.status === "active")
    .sort((a, b) => Number(!!myColorIn(b, me)) - Number(!!myColorIn(a, me)));
  const ended = s.games.filter((g) => g.status === "ended").slice(0, 10);


  // 対局はサイト全体で 1 つだけ・早い者勝ち（ドリキン 2026-10-21）。見えている対局があれば新しく出せない。
  const busy = s.games.some((g) => g.status === "open" || g.status === "offered" || g.status === "active");

  return (
    <div style={{ display: "grid", gap: 10 }}>
      {busy ? (
        <Text size="xs" c="dimmed">
          対局は 1 局ずつです。募集中の対局を受けるか、対局中なら観戦してください。
        </Text>
      ) : (
      // シンプルに 2 つだけ（ドリキン 2026-10-21「はやい、遅いも要らない」「シンプルなデザインに」）。持ち時間は速い将棋に固定。
      <Group gap={8} justify="center" py={6}>
        <Button color="green" disabled={s.busy} onClick={() => void createShogiGame("blitz")}>
          対局を募集
        </Button>
        <Button color="orange" variant="light" disabled={s.busy} onClick={() => void startBeagleGame("blitz")}>
          🐶 ビーグルと対局
        </Button>
      </Group>
      )}
      {/* 🧩 練習問題は対局ではないので、対局中でもいつでも開ける（☗ コーチ 第 3 弾） */}
      <Group justify="center">
        <Button size="xs" color="teal" variant="light" onClick={onPuzzle}>
          🧩 練習問題（詰将棋・手筋）
        </Button>
      </Group>

      {offersToMe.length > 0 && (
        <Section title="届いた申し込み">
          {offersToMe.map((g) => (
            <Row key={g.id}>
              <Text size="sm" style={{ flex: 1 }}>
                {g.creator.name} さんから{g.rematch_of ? "（再戦）" : ""}
              </Text>
              <Button size="compact-xs" color="green" disabled={s.busy} onClick={() => void acceptShogiGame(g.id)}>
                受ける
              </Button>
              <Button size="compact-xs" variant="default" disabled={s.busy} onClick={() => void declineShogiGame(g.id)}>
                断る
              </Button>
            </Row>
          ))}
        </Section>
      )}

      {myPending.length > 0 && (
        <Section title="自分の申し込み">
          {myPending.map((g) => (
            <Row key={g.id}>
              <Text size="sm" style={{ flex: 1 }}>
                {g.status === "offered" ? `${g.invitee?.name ?? "?"} さんへ` : "募集中"}
                <Text span size="xs" c="dimmed">
                  {" "}
                  〜{g.deadline_at ? new Date(g.deadline_at).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }) : ""}
                </Text>
              </Text>
              {s.selfPlay && g.status === "open" && (
                <Button size="compact-xs" color="green" disabled={s.busy} onClick={() => void acceptShogiGame(g.id)}>
                  自分と指す（テスト）
                </Button>
              )}
              <Button size="compact-xs" variant="default" disabled={s.busy} onClick={() => void cancelShogiGame(g.id)}>
                取り下げる
              </Button>
            </Row>
          ))}
        </Section>
      )}

      {openOthers.length > 0 && (
        <Section title="募集中">
          {openOthers.map((g) => (
            <Row key={g.id}>
              <Text size="sm" style={{ flex: 1 }}>
                {g.creator.name} さんが募集中
              </Text>
              <Button size="compact-xs" color="green" disabled={s.busy} onClick={() => void acceptShogiGame(g.id)}>
                受ける
              </Button>
            </Row>
          ))}
        </Section>
      )}

      <Section title="対局中">
        {active.length === 0 ? (
          <Text size="xs" c="dimmed">
            いまはありません
          </Text>
        ) : (
          active.map((g) => (
            <Row key={g.id}>
              <Text size="sm" style={{ flex: 1 }}>
                ☗{g.black?.name} vs ☖{g.white?.name}
                <Text span size="xs" c="dimmed">
                  {" "}
                  {g.ply} 手{g.spectators ? `・👀${g.spectators}` : ""}
                </Text>
              </Text>
              <Button size="compact-xs" variant="light" color="green" onClick={() => selectGame(g.id)}>
                {myColorIn(g, me) ? "指す" : "観戦する"}
              </Button>
            </Row>
          ))
        )}
      </Section>

      {SHOW_RECENT_RESULTS && ended.length > 0 && (
        <Section title="最近の結果">
          {ended.map((g) => (
            <Row key={g.id}>
              <Text size="sm" style={{ flex: 1 }}>
                ☗{g.black?.name} vs ☖{g.white?.name}
                <Text span size="xs" c="dimmed">
                  {" "}
                  {resultText(g)}
                </Text>
              </Text>
              <Button size="compact-xs" variant="subtle" color="gray" onClick={() => selectGame(g.id)}>
                再生
              </Button>
            </Row>
          ))}
        </Section>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <Text size="xs" fw={700} c="dimmed" mb={4}>
        {title}
      </Text>
      <div style={{ display: "grid", gap: 4 }}>{children}</div>
    </div>
  );
}

function Row({ children }: { children: React.ReactNode }) {
  return (
    <Group gap={6} wrap="nowrap" align="center">
      {children}
    </Group>
  );
}

function resultText(g: ShogiGameDto): string {
  const how = g.end_reason && g.end_reason in END_REASON_LABEL ? END_REASON_LABEL[g.end_reason as EndReason] : "";
  if (!g.result) return `中断・${g.ply} 手`;
  if (g.result === "draw") return `引き分け（${how}）・${g.ply} 手`;
  const w = g.result === "black" ? `☗${g.black?.name}` : `☖${g.white?.name}`;
  return `${w} の勝ち（${how}）・${g.ply} 手`;
}

// ─────────────────────────── 盤（対局・観戦・再生）

function GameView({ s }: { s: ShogiSnapshot }) {
  // 🔍 盤で振り返り（終わった自分の対局）。開いている間は盤の代わりに出す。
  const [review, setReview] = useState(false);
  // 盤に渡す高さ: 上の行・ボタンを除いた残り（実際に測る）。振り返りから戻ると盤の箱が作り直されるので測り直す。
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
  }, [review]);
  const listed = s.games.find((g) => g.id === s.selectedId) ?? null;
  const d = s.detail && s.detail.id === s.selectedId ? s.detail : null;
  const g: ShogiGameDto | null = d ?? listed;
  const my = g ? myColorIn(g, s.me) : null;
  const scheme = useComputedColorScheme("light");
  const [flip, setFlip] = useState<Side | null>(null);
  const [replay, setReplay] = useState<number | null>(null);
  const [confirmResign, setConfirmResign] = useState(false);
  const [, setTick] = useState(0);
  const gameId = g?.id ?? null;
  const active = g?.status === "active";

  // 時計を数える（速い将棋の対局中だけ）
  useEffect(() => {
    if (!active || g?.mode !== "blitz") return;
    const t = setInterval(() => setTick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [active, g?.mode]);

  // 観戦中の合図（30 秒ごと）。対局者は送らない。
  useEffect(() => {
    if (!gameId || !active || my) return;
    watchShogiGame(gameId);
    const t = setInterval(() => watchShogiGame(gameId), 30_000);
    return () => clearInterval(t);
  }, [gameId, active, my]);

  const moves = useMemo(() => d?.moves ?? [], [d?.moves]);
  if (!g) {
    return (
      <Text size="sm" c="dimmed">
        読み込み中…
      </Text>
    );
  }
  const ended = g.status === "ended";
  const viewPly = replay ?? (ended ? moves.length : null);
  const shownSfen = viewPly == null ? g.sfen : viewPly === 0 ? INITIAL_SFEN : moves[viewPly - 1]?.sfen ?? g.sfen;
  const shownLast = viewPly == null ? g.last_move : viewPly === 0 ? null : moves[viewPly - 1] ? { usi: moves[viewPly - 1].usi, label: moves[viewPly - 1].label } : null;
  const orientation: Side = flip ?? my ?? "black";
  const top: Side = orientation === "black" ? "white" : "black";
  const clocks = clockNow(g, s.skew);
  const label = (side: Side) => {
    const p = side === "black" ? g.black : g.white;
    const name = p?.name ?? "?";
    if (!clocks) return `${name}${g.status === "active" && g.turn === side ? "（手番）" : ""}`;
    const main = side === "black" ? clocks.black : clocks.white;
    const byo = g.turn === side && clocks.byoyomi != null ? ` 秒読み ${Math.ceil(clocks.byoyomi / 1000)}` : "";
    const t = g.status === "active" && g.ply < 2 ? "10:00" : fmtClock(main);
    return `${name} ${t}${byo}${g.status === "active" && g.turn === side ? " ●" : ""}`;
  };
  const canMove = active && !!my && g.turn === my && replay == null && !s.busy;
  // ビーグルの実況の帯（再生中はその手の分。実況が届いていなければ帯を出さない）。
  const cm = commentaryFor(s, g.id, viewPly != null && (ended || viewPly < moves.length) ? viewPly : null);
  const boardCommentary = cm ? { text: cm.text, evalCp: cm.eval_cp, mate: cm.mate, ply: cm.ply, moveLabel: cm.move_label, coach: cm.source === "coach" } : null;
  const opponent = my === "black" ? g.white : my === "white" ? g.black : null;
  const vsBeagle = opponent?.name === BEAGLE_NAME;

  if (review && ended && my) {
    return <ReviewView key={g.id} gameId={g.id} names={{ black: g.black?.name ?? "先手", white: g.white?.name ?? "後手" }} onClose={() => setReview(false)} />;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, flex: 1, minHeight: 0 }}>
      <Group gap={6} justify="space-between" wrap="nowrap">
        <Text size="xs" c="dimmed" style={{ flex: 1 }}>
          {g.ply} 手{g.spectators ? `・👀 ${g.spectators} 人が観戦中` : ""}
          {ended ? `・${resultText(g)}` : ""}
          {active && my ? (g.turn === my ? "・あなたの番" : vsBeagle ? "・ビーグルが考え中…🐶" : "・相手の番") : ""}
        </Text>
      </Group>
      <div ref={boardBox} style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
      <ShogiBoard
        sfen={shownSfen}
        myColor={my}
        orientation={orientation}
        lastMove={shownLast}
        canMove={canMove}
        settings={s.settings}
        theme={scheme === "dark" ? "dark" : "light"}
        maxHeight={boardMax}
        commentary={boardCommentary}
        topLabel={label(top)}
        bottomLabel={label(orientation)}
        onFlip={(o) => setFlip(o)}
        onMove={(usi) => void playShogiMove(g.id, usi, g.ply)}
        canHint={canMove && !!g.beagle && my !== g.beagle}
        onHint={() => void requestShogiHint(g.id)}
      />
      </div>
      {(ended || (d && moves.length > 0 && !my)) && (
        <Group gap={4} justify="center">
          <ActionIcon variant="default" aria-label="最初へ" onClick={() => setReplay(0)}>
            ⏮
          </ActionIcon>
          <ActionIcon variant="default" aria-label="1 手戻る" onClick={() => setReplay(Math.max(0, (viewPly ?? moves.length) - 1))}>
            ◀
          </ActionIcon>
          <Text size="xs" style={{ minWidth: 70, textAlign: "center", fontVariantNumeric: "tabular-nums" }}>
            {viewPly ?? moves.length} / {moves.length} 手
          </Text>
          <ActionIcon
            variant="default"
            aria-label="1 手進む"
            onClick={() => {
              const n = Math.min(moves.length, (viewPly ?? moves.length) + 1);
              setReplay(!ended && n >= moves.length ? null : n);
            }}
          >
            ▶
          </ActionIcon>
          <ActionIcon variant="default" aria-label="最後へ" onClick={() => setReplay(ended ? moves.length : null)}>
            ⏭
          </ActionIcon>
        </Group>
      )}
      <Group gap={6} wrap="wrap">
        {active && my && g.ply < 2 && (
          <Button size="compact-xs" variant="default" disabled={s.busy} onClick={() => void cancelShogiGame(g.id)}>
            取り消す（中断）
          </Button>
        )}
        {active && my && !confirmResign && (
          <Button size="compact-xs" variant="default" color="red" disabled={s.busy} onClick={() => setConfirmResign(true)}>
            投了
          </Button>
        )}
        {active && my && confirmResign && (
          <>
            <Text size="xs">投了しますか？</Text>
            <Button
              size="compact-xs"
              color="red"
              disabled={s.busy}
              onClick={() => {
                setConfirmResign(false);
                void resignShogiGame(g.id);
              }}
            >
              投了する
            </Button>
            <Button size="compact-xs" variant="default" onClick={() => setConfirmResign(false)}>
              やめる
            </Button>
          </>
        )}
        {ended && my && !vsBeagle && (
          <Button size="compact-xs" variant="light" color="green" disabled={s.busy} onClick={() => void createShogiGame(g.mode, null, g.id)}>
            再戦を申し込む（先後交代）
          </Button>
        )}
        {ended && my && vsBeagle && (
          <Button size="compact-xs" variant="light" color="orange" disabled={s.busy} onClick={() => void startBeagleGame(g.mode, g.id)}>
            🐶 もう一局（先後交代）
          </Button>
        )}
        {ended && my && g.ply >= 2 && (
          <Button size="compact-xs" variant="light" color="teal" onClick={() => setReview(true)}>
            🔍 振り返り
          </Button>
        )}
        {(ended || moves.length > 0) && g.black && (
          <Button size="compact-xs" variant="subtle" color="gray" component="a" href={`/api/shogi/games/${g.id}/kif`} download>
            KIF を書き出す
          </Button>
        )}
        {ended && g.result_post_id && (
          <Button size="compact-xs" variant="subtle" color="gray" component="a" href={`#/post/${g.result_post_id}`}>
            感想戦のスレッド
          </Button>
        )}
      </Group>
      {my && active && (
        <Group gap={12}>
          <Switch size="xs" label="指す前に確認" checked={s.settings.confirmMove} onChange={(e) => setShogiSettings({ confirmMove: e.currentTarget.checked })} />
          <Switch size="xs" label="駒の動きヒント" checked={s.settings.moveHints} onChange={(e) => setShogiSettings({ moveHints: e.currentTarget.checked })} />
        </Group>
      )}
    </div>
  );
}

// ─────────────────────────── チャットの対局中カード

/** SFEN の盤 → 9×9 の色の点（先手 = 濃い、後手 = 薄い）。駒の字は描かない（96px の小さな絵）。 */
export function MiniBoard({ sfen, size = 96 }: { sfen: string; size?: number }) {
  const cells: (0 | 1 | 2)[] = [];
  for (const row of (sfen.split(" ")[0] ?? "").split("/")) {
    for (const ch of row) {
      if (/[1-9]/.test(ch)) for (let i = 0; i < Number(ch); i++) cells.push(0);
      else if (ch === "+") continue;
      else cells.push(ch === ch.toUpperCase() ? 1 : 2);
    }
  }
  const c = size / 9;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label="盤の様子" style={{ flex: "0 0 auto", borderRadius: 4 }}>
      <rect width={size} height={size} fill="#e9c98a" />
      {cells.slice(0, 81).map((v, i) =>
        v === 0 ? null : (
          <circle
            key={i}
            cx={(i % 9) * c + c / 2}
            cy={Math.floor(i / 9) * c + c / 2}
            r={c * 0.36}
            fill={v === 1 ? "#2b1d0e" : "#fff8e6"}
            stroke={v === 2 ? "#8a6a36" : "none"}
            strokeWidth={0.8}
          />
        )
      )}
    </svg>
  );
}

export function ShogiChatCard({ gameId, body }: { gameId: number; body: string }) {
  const s = useShogi();
  const g = s.games.find((x) => x.id === gameId) ?? null;
  const enabled = s.status === "enabled";
  const active = !!g && g.status === "active";
  // 1 行に詰める（盤の絵は出さない。チャットを流さないため。ドリキン 2026-10-21「もっと詰め込む」）。
  const text = active
    ? `☗${g!.black?.name} vs ☖${g!.white?.name} 対局中 ${g!.mode === "blitz" ? "⚡" : "🐢"} ${g!.ply}手${g!.last_move ? `・${g!.last_move.label}` : ""}${g!.spectators ? `・👀${g!.spectators}` : ""}`
    : body;
  return (
    <div
      data-cx="shogi-card"
      style={{
        display: "flex",
        gap: 8,
        alignItems: "center",
        padding: "2px 8px",
        borderRadius: 8,
        border: "1px solid var(--border-green, var(--mantine-color-default-border))",
        background: "var(--bg-subtle)",
        alignSelf: "center",
        maxWidth: "94%",
      }}
    >
      {/* 2 行まで折り返す（折り返さない 1 行にすると、長いカードでチャット欄全体が横に広がった。2026-10-22） */}
      <Text size="xs" lineClamp={2} style={{ lineHeight: 1.4, minWidth: 0, overflowWrap: "anywhere" }} title={text}>
        {text}
      </Text>
      {enabled && (
        <Button size="compact-xs" variant="subtle" color="green" style={{ flex: "none" }} onClick={() => openShogiGame(gameId)}>
          {!g || g.status === "ended" ? "盤" : myColorIn(g, s.me) ? "指す" : "観戦"}
        </Button>
      )}
    </div>
  );
}
