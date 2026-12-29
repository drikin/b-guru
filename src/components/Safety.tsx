"use client";
/* ⚑ 通報と ⃠ ブロックの画面（オーナー 2026-12-28）。どこからでも openMore / openReport / askBlock を呼べば、
 * ページに 1 つだけ置いた SafetyHost が出す（投稿カードごとにメニューや窓を作らない。カードは何十枚も並ぶ）。
 * 決まりは lib/reports.ts・lib/blocks.ts。 */
import { useEffect, useState } from "react";
import { ActionIcon, Button, Group, Menu, Modal, Stack, Text, UnstyledButton } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { FitTextarea } from "@/components/FitTextarea";
import { REPORT_DETAIL_MAX, REPORT_REASONS, type ReportReason } from "@/lib/report-reasons";

export type Person = { userId: string; name: string };
export type ReportTarget = { kind: "post" | "chat" | "dm" | "gdm" | "user"; id?: number; person: Person; excerpt?: string };

type Ask = { type: "more"; at: DOMRect; target: ReportTarget } | { type: "report"; target: ReportTarget } | { type: "block"; person: Person };
let show: ((a: Ask) => void) | null = null;
/** 窓を閉じたら、開いたボタンへフォーカスを戻す（メニュー → 通報 → ブロックと続いても、最初のボタンへ）。 */
let opener: HTMLElement | null = null;
function returnFocus() {
  const el = opener;
  setTimeout(() => {
    if (!el || document.querySelector('[role="dialog"]')) return;
    // 一覧の描き直しでボタンが作り直されていたら、同じ投稿・発言のものを探す。
    const now = el.isConnected ? el : el.dataset.more ? document.querySelector<HTMLElement>(`[data-more="${el.dataset.more}"]`) : null;
    now?.focus();
  }, 250); // 窓の消える動きと、Mantine 自身のフォーカスの戻しのあと
}
export const openReport = (target: ReportTarget) => show?.({ type: "report", target });
export const askBlock = (person: Person) => show?.({ type: "block", person });

/** ほかの人の投稿・発言に付ける「…」。 */
export function MoreButton({ target, size = "xs" }: { target: ReportTarget; size?: "xs" | "sm" }) {
  const px = size === "sm" ? 15 : 13;
  return (
    <ActionIcon
      size={size}
      variant="subtle"
      color="gray"
      aria-label="その他（通報）"
      title="その他"
      aria-haspopup="menu"
      data-cx="more"
      data-more={`${target.kind}-${target.id}`}
      onClick={(e: React.MouseEvent) => {
        e.stopPropagation();
        show?.({ type: "more", at: e.currentTarget.getBoundingClientRect(), target });
      }}
    >
      <svg width={px} height={px} viewBox="0 0 24 24" fill="currentColor" aria-hidden>
        <circle cx="5" cy="12" r="2" />
        <circle cx="12" cy="12" r="2" />
        <circle cx="19" cy="12" r="2" />
      </svg>
    </ActionIcon>
  );
}

async function call(url: string, method: string, body?: unknown): Promise<string | null> {
  try {
    const r = await fetch(url, { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
    const d = await r.json().catch(() => ({}));
    return r.ok ? null : d?.error || "うまくいきませんでした。もう一度お試しください";
  } catch {
    return "通信できませんでした。もう一度お試しください";
  }
}

/** ブロックする・外す。だめなら理由を返す。 */
export const setBlocked = (userId: string, on: boolean) => call(`/api/user/${encodeURIComponent(userId)}/block`, on ? "POST" : "DELETE");

export function SafetyHost({ onBlocked }: { onBlocked: (userId: string) => void }) {
  const [more, setMore] = useState<Extract<Ask, { type: "more" }> | null>(null);
  const [report, setReport] = useState<ReportTarget | null>(null);
  const [block, setBlock] = useState<Person | null>(null);
  useEffect(() => {
    const f = (a: Ask) => {
      opener = document.activeElement as HTMLElement | null;
      if (a.type === "more") setMore(a);
      else if (a.type === "report") setReport(a.target);
      else setBlock(a.person);
    };
    show = f;
    return () => {
      if (show === f) show = null;
    };
  }, []);
  return (
    <>
      {more && (
        <Menu opened onClose={() => (setMore(null), returnFocus())} position="bottom-end" withinPortal shadow="md" width={180}>
          <Menu.Target>
            <div aria-hidden style={{ position: "fixed", left: more.at.left, top: more.at.top, width: more.at.width, height: more.at.height, pointerEvents: "none" }} />
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item color="red" onClick={() => setReport(more.target)} data-cx="report">
              ⚑ 通報…
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      )}
      {report && (
        <ReportModal
          target={report}
          onClose={() => (setReport(null), returnFocus())}
          onBlock={() => {
            setBlock(report.person);
            setReport(null);
          }}
        />
      )}
      {block && <BlockModal person={block} onClose={() => (setBlock(null), returnFocus())} onBlocked={onBlocked} />}
    </>
  );
}

function ReportModal({ target, onClose, onBlock }: { target: ReportTarget; onClose: () => void; onBlock: () => void }) {
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const isDm = target.kind === "dm" || target.kind === "gdm";
  const send = async () => {
    if (!reason) return;
    setBusy(true);
    const e = await call("/api/reports", "POST", {
      kind: target.kind,
      ...(target.kind === "user" ? { user_id: target.person.userId } : { id: target.id }),
      reason,
      detail: detail.trim() || undefined,
    });
    setBusy(false);
    setError(e ?? "");
    if (!e) setSent(true);
  };
  if (sent) {
    return (
      <Modal key="sent" opened onClose={onClose} title="通報を送りました" centered>
        <Stack gap="sm">
          <Text size="sm">
            管理者が確認します。
            <br />
            この人をブロックすることもできます。
          </Text>
          <Button color="red" onClick={onBlock}>
            {target.person.name} をブロック…
          </Button>
          <Button variant="default" onClick={onClose} data-autofocus>
            閉じる
          </Button>
        </Stack>
      </Modal>
    );
  }
  return (
    <Modal opened onClose={onClose} title="通報する" centered>
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          管理者だけが見ます。相手には知らせません。
          {isDm && "この 1 通だけが管理者に見えます。内容から、だれが通報したか相手に分かることがあります。"}
        </Text>
        <div style={{ background: "var(--bg-subtle, var(--mantine-color-gray-1))", borderRadius: 10, padding: 12 }}>
          <Text size="sm" lineClamp={4} style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
            {target.person.name}
            {target.kind === "user" ? "（プロフィール）" : `：${target.excerpt || "（写真）"}`}
          </Text>
        </div>
        <div role="group" aria-label="通報の理由">
          {(Object.keys(REPORT_REASONS) as ReportReason[]).map((k) => (
            <UnstyledButton
              key={k}
              aria-pressed={reason === k}
              onClick={() => setReason(k)}
              data-cx={`reason-${k}`}
              style={{ display: "flex", justifyContent: "space-between", width: "100%", minHeight: 44, alignItems: "center", borderBottom: "1px solid var(--mantine-color-default-border)", fontSize: "0.9375rem" }}
            >
              <span>{REPORT_REASONS[k]}</span>
              {reason === k && <b style={{ color: "var(--mantine-color-green-7)" }}>✓</b>}
            </UnstyledButton>
          ))}
        </div>
        <FitTextarea
          autosize
          minRows={1}
          maxRows={5}
          maxLength={REPORT_DETAIL_MAX}
          value={detail}
          onChange={(e) => setDetail(e.currentTarget.value)}
          placeholder="くわしく（なくても送れます）"
          aria-label="くわしく"
        />
        {error && (
          <Text size="sm" c="red" role="alert">
            {error}
          </Text>
        )}
        <Button color="red" disabled={!reason} loading={busy} onClick={() => void send()} data-cx="report-send">
          通報を送る
        </Button>
        <Button variant="default" onClick={onClose}>
          キャンセル
        </Button>
      </Stack>
    </Modal>
  );
}

function BlockModal({ person, onClose, onBlocked }: { person: Person; onClose: () => void; onBlocked: (userId: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const go = async () => {
    setBusy(true);
    const e = await setBlocked(person.userId, true);
    setBusy(false);
    if (e) return setError(e);
    onClose();
    onBlocked(person.userId);
    notifications.show({ message: `${person.name} さんをブロックしました`, color: "gray" });
  };
  return (
    <Modal opened onClose={onClose} title={`${person.name} をブロックしますか？`} centered>
      <Stack gap="sm">
        <ul style={{ margin: 0, paddingLeft: 20, listStyle: "disc", fontSize: "0.875rem", lineHeight: 1.7 }}>
          <li>この人の投稿・チャット・DM が見えなくなり、知らせも来ません</li>
          <li>1 対 1 の DM は、お互いに送れなくなります。この人からグループに入れられることもありません</li>
          <li>この人からは、あなたの投稿とチャットは見えたままです</li>
          <li>相手には知らせません（DM が送れないことで気づく場合はあります）</li>
        </ul>
        <Text size="xs" c="dimmed">
          「NG ワード・ミュート・ブロック」でいつでも外せます。
        </Text>
        {error && (
          <Text size="sm" c="red" role="alert">
            {error}
          </Text>
        )}
        <Group grow>
          <Button variant="default" onClick={onClose}>
            キャンセル
          </Button>
          <Button color="red" loading={busy} onClick={() => void go()} data-cx="block-go">
            ブロックする
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
