"use client";
/* 管理者だけ: アプリ審査の人が入るための、期限つきのログインを発行する（lib/review-login.ts、オーナー 2026-12-28）。 */
import { useEffect, useState } from "react";
import { Alert, Button, Code, Container, CopyButton, Group, Loader, Paper, SegmentedControl, Stack, Text, Title } from "@mantine/core";
import Link from "next/link";

type Active = { email: string; until: string; lastUsedAt: string | null };
type Issued = { email: string; code: string; until: string };
const fmt = (iso: string) => new Date(iso).toLocaleString("ja-JP");

function Value({ label, value }: { label: string; value: string }) {
  return (
    <Group justify="space-between" wrap="nowrap" gap="xs">
      <div style={{ minWidth: 0 }}>
        <Text size="xs" c="dimmed">{label}</Text>
        <Code style={{ wordBreak: "break-all", fontSize: 15 }}>{value}</Code>
      </div>
      <CopyButton value={value}>
        {({ copied, copy }) => (
          <Button size="xs" variant="light" onClick={copy} style={{ flexShrink: 0 }}>{copied ? "コピーしました" : "コピー"}</Button>
        )}
      </CopyButton>
    </Group>
  );
}

export default function ReviewLoginPage() {
  const [state, setState] = useState<"loading" | "ok" | "denied" | "error">("loading");
  const [active, setActive] = useState<Active | null>(null);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [days, setDays] = useState("14");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let on = true;
    fetch("/api/admin/review-login", { cache: "no-store" })
      .then(async (r) => {
        if (!on) return;
        if (r.status === 404) return setState("denied");
        if (!r.ok) return setState("error");
        setActive((await r.json()).active);
        setState("ok");
      })
      .catch(() => on && setState("error"));
    return () => {
      on = false;
    };
  }, []);

  const call = async (method: "POST" | "DELETE") => {
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/admin/review-login", {
        method,
        ...(method === "POST" ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ days: Number(days) }) } : {}),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error);
      if (method === "POST") {
        setIssued(d);
        setActive({ email: d.email, until: d.until, lastUsedAt: null });
      } else {
        setIssued(null);
        setActive(null);
      }
      setConfirming(false);
    } catch (e) {
      setError((e as Error)?.message || "通信エラー");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Container size="sm" py="xl">
      <Stack gap="md">
        <Title order={2}>アプリ審査用のログイン</Title>
        <Text size="sm" c="dimmed">
          Apple などの審査の人が B-guru に入るためのアドレスとコードです。入った人には、会員のタイムラインとチャットが見え、投稿もできます（名前は「Apple 審査（テスト）」）。
          「止める」を押すと、入っている端末も使えなくなります（開いたままのアプリは 5 分以内）。期限が来たときは、1 時間以内に切れます。
        </Text>
        {state === "loading" && <Loader size="sm" />}
        {state === "denied" && <Alert color="gray">このページは管理者だけが使えます。</Alert>}
        {state === "error" && <Alert color="red">読み込めませんでした。開き直してください。</Alert>}
        {error && <Alert color="red">{error}</Alert>}
        {issued && (
          <Alert color="green" title="発行しました。コードが見られるのは今だけです">
            <Stack gap="sm">
              <Value label="メールアドレス（App Store Connect の「ユーザー名」）" value={issued.email} />
              <Value label="コード（「パスワード」）" value={issued.code} />
              <Text size="xs">{fmt(issued.until)} まで使えます。</Text>
            </Stack>
          </Alert>
        )}
        {state === "ok" && (
          <Paper withBorder p="md" radius="md">
            <Stack gap="sm">
              {active ? (
                <>
                  <Text size="sm" fw={600}>使える状態です（{fmt(active.until)} まで）</Text>
                  {!issued && <Text size="sm">アドレス: <Code>{active.email}</Code></Text>}
                  <Text size="sm">最後に入った日時: {active.lastUsedAt ? fmt(active.lastUsedAt) : "まだ使われていません"}</Text>
                  <Button color="red" variant="light" loading={busy} onClick={() => call("DELETE")}>止める</Button>
                </>
              ) : (
                <Text size="sm" fw={600}>いまは使えません（発行していません）</Text>
              )}
              <Group gap="sm">
                <SegmentedControl value={days} onChange={setDays} data={[{ value: "7", label: "7 日" }, { value: "14", label: "14 日" }, { value: "30", label: "30 日" }]} />
                {active && !confirming ? (
                  <Button variant="default" onClick={() => setConfirming(true)}>作り直す</Button>
                ) : (
                  <Button loading={busy} onClick={() => call("POST")}>{active ? "前のものを止めて作り直す" : "発行する"}</Button>
                )}
              </Group>
            </Stack>
          </Paper>
        )}
        <Text size="sm"><Link href="/">B-guru に戻る</Link></Text>
      </Stack>
    </Container>
  );
}
