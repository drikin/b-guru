"use client";
/* 管理者だけ: 届いた通報の一覧と対応（lib/reports.ts、オーナー 2026-12-28）。 */
import { useCallback, useEffect, useState } from "react";
import { Alert, Badge, Button, Container, Group, Loader, Modal, Paper, Stack, Text, Title } from "@mantine/core";
import Link from "next/link";
import { ChatVideo } from "@/components/ChatVideo";
import type { ReportDto } from "@/lib/reports";

const KIND: Record<string, string> = { post: "投稿", chat: "チャット", dm: "DM", gdm: "グループ DM の発言", user: "プロフィール", voice: "ボイスルーム" };
const fmt = (iso: string) => new Date(iso).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

type Confirm = { r: ReportDto; action: "delete" | "suspend" };

export default function ReportsPage() {
  const [state, setState] = useState<"loading" | "ok" | "denied" | "error">("loading");
  const [reports, setReports] = useState<ReportDto[]>([]);
  const [open, setOpen] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ id: number; text: string } | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/admin/reports", { cache: "no-store" });
      if (r.status === 404) return setState("denied");
      if (!r.ok) return setState("error");
      const d = await r.json();
      setReports(d.reports);
      setOpen(d.open);
      setState("ok");
    } catch {
      setState("error");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (r: ReportDto, action: string) => {
    setBusy(`${r.id}:${action}`);
    setError(null);
    try {
      const res = await fetch(`/api/admin/reports/${r.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "うまくいきませんでした");
      await load();
    } catch (e) {
      setError({ id: r.id, text: (e as Error).message });
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  };

  return (
    <Container size="sm" py="xl">
      <Stack gap="md">
        <Title order={2}>通報{state === "ok" ? `（未対応 ${open}）` : ""}</Title>
        <Text size="sm" c="dimmed">
          管理者だけに見えます。中身は、通報されたときの写しです。対応してから 90 日（対応しなくても 180 日）で消えます。
        </Text>
        {state === "loading" && <Loader size="sm" />}
        {state === "denied" && <Alert color="gray">このページは管理者だけが使えます。</Alert>}
        {state === "error" && <Alert color="red">読み込めませんでした。開き直してください。</Alert>}
        {state === "ok" && reports.length === 0 && <Text size="sm">通報はありません。</Text>}
        {reports.map((r) => {
          const b = (a: string) => busy === `${r.id}:${a}`;
          return (
            <Paper key={r.id} withBorder p="md" radius="md" style={{ opacity: r.handledAt ? 0.65 : 1 }} data-cx="report-card">
              <Stack gap={8}>
                <Group gap={8} justify="space-between">
                  <Text fw={700} size="sm" c={r.handledAt ? undefined : "red"}>
                    {r.reason}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {fmt(r.createdAt)}
                  </Text>
                </Group>
                <Group gap={6}>
                  <Text size="sm">
                    対象：<b>{r.target.name}</b> さんの{KIND[r.kind] ?? r.kind}
                  </Text>
                  {r.target.suspended && <Badge color="red" size="sm">利用停止中</Badge>}
                  {r.contentDeleted && <Badge color="gray" size="sm">消しました</Badge>}
                </Group>
                {r.body && (
                  <Text size="sm" p="sm" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", background: "var(--bg-subtle, var(--mantine-color-gray-1))", borderRadius: 10 }}>
                    {r.body}
                  </Text>
                )}
                {!r.body && r.images.length === 0 && r.kind !== "user" && r.kind !== "voice" && (
                  <Text size="sm" c="dimmed">
                    （写真だけの発言です。写真の写しは保存できませんでした）
                  </Text>
                )}
                {r.images.length > 0 && (
                  <Group gap={8}>
                    {r.images.map((u) => (
                      <a key={u} href={u} target="_blank" rel="noreferrer">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={u} alt="通報された写真" style={{ height: 110, maxWidth: "100%", borderRadius: 8 }} />
                      </a>
                    ))}
                  </Group>
                )}
                {r.video && <ChatVideo url={r.video} />}
                {r.videoMissing && (
                  <Text size="sm" c="dimmed">
                    （動画の写しはありません）
                  </Text>
                )}
                {(r.kind === "dm" || r.kind === "gdm") && (
                  <Text size="xs" c="dimmed">
                    通報された 1 通だけです（前後の会話は見えません）。
                  </Text>
                )}
                {r.detail && (
                  <Text size="sm" style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
                    説明：{r.detail}
                  </Text>
                )}
                <Text size="xs" c="dimmed">
                  通報した人：{r.reporter.name}
                  {r.handledAt && ` ・ ${fmt(r.handledAt)} に ${r.handledBy} さんが対応`}
                </Text>
                {error?.id === r.id && (
                  <Text size="sm" c="red" role="alert">
                    {error.text}
                  </Text>
                )}
                <Group gap={8}>
                  {r.openPostId && (
                    <Button component={Link} href={`/#/post/${r.openPostId}`} size="xs" variant="default">
                      投稿を開く
                    </Button>
                  )}
                  {r.canDelete && (
                    <Button size="xs" variant="light" color="red" onClick={() => setConfirm({ r, action: "delete" })}>
                      {r.kind === "post" ? "投稿を消す" : "発言を消す"}
                    </Button>
                  )}
                  {!r.target.admin &&
                    (r.target.suspended ? (
                      <Button size="xs" variant="light" loading={b("unsuspend")} onClick={() => void act(r, "unsuspend")}>
                        利用停止を外す
                      </Button>
                    ) : (
                      <Button size="xs" variant="light" color="red" onClick={() => setConfirm({ r, action: "suspend" })}>
                        利用を止める
                      </Button>
                    ))}
                  {r.handledAt ? (
                    <Button size="xs" variant="subtle" color="gray" loading={b("reopen")} onClick={() => void act(r, "reopen")}>
                      未対応に戻す
                    </Button>
                  ) : (
                    <Button size="xs" color="green" loading={b("handled")} onClick={() => void act(r, "handled")}>
                      対応済み
                    </Button>
                  )}
                </Group>
              </Stack>
            </Paper>
          );
        })}
        <Text size="sm">
          <Link href="/">B-guru に戻る</Link>
        </Text>
      </Stack>
      <Modal opened={!!confirm} onClose={() => setConfirm(null)} title={confirm?.action === "delete" ? "消しますか？" : `${confirm?.r.target.name} さんの利用を止めますか？`} centered>
        <Stack gap="sm">
          <Text size="sm">
            {confirm?.action === "delete"
              ? "全員の画面から消えます。元に戻せません（投稿なら、付いた返信も消えます）。"
              : "B-guru に入れなくなり、いま入っている端末も切れます。BSM の会員登録と会費はそのままです。あとで外せます。"}
          </Text>
          <Group grow>
            <Button variant="default" onClick={() => setConfirm(null)}>
              キャンセル
            </Button>
            <Button color="red" loading={!!busy} onClick={() => confirm && void act(confirm.r, confirm.action)}>
              {confirm?.action === "delete" ? "消す" : "止める"}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Container>
  );
}
