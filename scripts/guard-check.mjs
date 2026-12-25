#!/usr/bin/env node
/**
 * 大事な守りを 1 つずつわざと壊し、テストが気づくかを数える（手元だけ。本番にも作業中のファイルにも触らない）。
 *
 *   node scripts/guard-check.mjs            全部
 *   node scripts/guard-check.mjs ドリ日記   名前にその言葉が入るものだけ
 *
 * 出る数字は「気づかなかった数 / 全部の数」。0 が目標。テストの本数ではなく、壊したときに止まるかを見る。
 * いまのコミットを一時フォルダに取り出して壊すので、リポジトリのコードは変わらない（一時フォルダは OS が片付ける）。
 * 要るもの: Docker（使い捨ての Postgres）。
 * 終了コード: 0 全部気づいた / 1 気づかないものがある / 2 計測の失敗（壊す場所が見つからない・元のままで落ちるなど）。
 * 守りを足したり直したりしたら、LIST も直す。
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const D = "src/app/api/drinews";
const DL = "src/lib/drinews.ts";
const owner = "if (!isDrikin(email))";
const off = "if (false)";
const login = "if (!email)";

/** [名前, ファイル, 元の文, 壊した文, "何個目/全部の数"（省略 = 1 個だけのはず）]。二重の守りは [元の文, 壊した文] を並べて一緒に外す */
const LIST = [
  ["ドリ日記: 他人が新しく書けない", `${D}/route.ts`, owner, off],
  ["ドリ日記: 他人が編集できない", `${D}/[id]/route.ts`, owner, off, "1/2"],
  ["ドリ日記: 他人が削除できない", `${D}/[id]/route.ts`, owner, off, "2/2"],
  ["ドリ日記: 他人が公開できない", `${D}/[id]/publish/route.ts`, owner, off],
  ["ドリ日記: 他人が下書きに戻せない", `${D}/[id]/unpublish/route.ts`, owner, off],
  ["ドリ日記: 他人が予約できない", `${D}/[id]/schedule/route.ts`, owner, off],
  ["ドリ日記: 他人がメールを送れない", `${D}/[id]/send/route.ts`, owner, off],
  ["ドリ日記: 他人が画像を上げられない", `${D}/upload/route.ts`, owner, off],
  ["ドリ日記: 他人に下書きを見せない", `${D}/[id]/route.ts`, `article.status !== "published" && !isDrikin(email)`, "false"],
  ["ドリ日記: 他人に下書きの一覧を見せない", `${D}/route.ts`, "all && isDrikin(email)", "all"],
  ["ドリ日記: ログインなしで読めない", `${D}/[id]/route.ts`, login, off, "1/3"],
  ["ドリ日記: 予約の実行は合言葉が要る", `${D}/process-scheduled/route.ts`, "if (!bearerMatches(auth, secret))", off],
  ["ドリ日記: 他人のコメントを消せない", DL, "author !== userEmail && !isDrikin(userEmail)", "false"],
  ["ドリ日記: 保存で本文が残る", DL, "SET title = $2, body_md = $3, body_html = $4,", "SET title = $2, body_md = COALESCE(body_md, $3), body_html = $4,"],
  ["ドリ日記: 画像を渡さない保存で画像が消えない", DL, `input.headerImage === undefined ? "header_image" : "$5"`, `input.headerImage === undefined ? "NULL" : "$5"`],
  ["ドリ日記: 保存で予約時刻が消えない", DL, "scheduled_at = COALESCE($${scIdx}, scheduled_at)", "scheduled_at = $${scIdx}"],
  ["ドリ日記: 公開済みの記事を下書きの保存で上書きしない", DL, "WHERE id = $1 AND status = 'draft'\n     RETURNING *`,\n    params", "WHERE id = $1\n     RETURNING *`,\n    params"],
  ["ドリ日記: 下書きに戻すと予約も消える", DL, "published_at = NULL, scheduled_at = NULL", "published_at = NULL"],
  ["ドリ日記: 予約の実行が重なっても 1 回だけ", DL, "WHERE id = $1 AND status = 'draft'\n       RETURNING *`,\n      [row.id]", "WHERE id = $1\n       RETURNING *`,\n      [row.id]"],
  // ここから下のドリ日記とチャットの 12 件は 12/25 に足した（それまでの 30 件とは分けて数える）
  ["追加・ドリ日記: コメントの名前を偽れない", `${D}/[id]/comments/route.ts`, "await resolveAuthorName(email)", "(body as { name?: string } | null)?.name || null"],
  ["追加・ドリ日記: メールは有料会員だけ", DL, "members.filter(isPaidMember)", "members"],
  ["追加・ドリ日記: 下書きは配信できない", `${D}/[id]/send/route.ts`, 'if (article.status !== "published")', off],
  ["追加・ドリ日記: ログインなしで一覧が読めない", `${D}/route.ts`, login, off, "1/2"],
  ["追加・ドリ日記: ログインなしでコメントできない", `${D}/[id]/comments/route.ts`, "if (!email) return NextResponse.json", "if (false) return NextResponse.json"],
  ["追加・ドリ日記: 下書きにコメントできない", DL, 'if (art.rows[0].status !== "published")', off],
  ["追加・ドリ日記: 他人が AI の校正を使えない", `${D}/proofread/route.ts`, owner, off],
  ["追加・ドリ日記: 置き場の外のファイルを読めない", `${D}/image/[filename]/route.ts`, 'filename.includes("..") || filename.includes("/")', "false"],
  ["追加・ドリ日記: 画像でないものを上げられない", `${D}/upload/route.ts`, "if (!ALLOWED.has(f.type))", off],
  ["追加・ドリ日記: 大きすぎる画像を上げられない", `${D}/upload/route.ts`, "if (f.size > MAX_BYTES)", off],
  ["追加・ドリ日記: 公開済みの記事は予約できない", DL, "WHERE id = $1 AND status = 'draft'\n     RETURNING *`,\n    [id, scheduledAtISO]", "WHERE id = $1\n     RETURNING *`,\n    [id, scheduledAtISO]"],
  ["追加・ドリ日記: 同じ人に 2 通送らない", DL, [
    ["recipients.filter((e) => !log.has(e))", "recipients"],
    ["WHERE drinews_delivery_log.status = 'failed'\n", "WHERE true\n"],
  ]],
  ["追加・ドリ日記: 下書きに戻したら続きを送らない", DL, "WHERE article_id = $1 AND closed_at IS NULL", "WHERE article_id = $1"],
  ["追加・ドリ日記: 古い配信を突然送らない", DL, [
    ["AND requested_at <= now() - make_interval(hours => $1)", "AND $1 < 0"],
    ["AND d.requested_at > now() - make_interval(hours => $1)", "AND $1 > 0"],
  ]],
  ["追加・ドリ日記: 届いたか分からない人に勝手に送り直さない", DL, '? "failed" : "unknown"', '? "failed" : "failed"'],
  ["追加・ドリ日記: 記録の無い前の号を黙って全員に送らない", DL, "!opts.force && (await maybeMailedBefore(article.id))", "false"],
  ["追加・ドリ日記: 前の号の予約し直しで全員に送らない", DL, "const mailedBefore = await maybeMailedBefore(row.id);", "const mailedBefore = false;"],
  ["追加・会員: 開いたままの画面の接続も切る", "src/app/api/posts/stream/route.ts", "whenLapsed(email, onLapsed);", ""],
  ["追加・会員: 有料の人のログインを終えない", "src/lib/membership-sweep.ts", "else if (!isPaidMember(m)) lapsed.push(e);", "else lapsed.push(e);"],
  ["追加・会員: Ghost に見つからない人のログインを終えない", "src/lib/membership-sweep.ts", "if (!m) out.notFound++;", "if (!m) lapsed.push(e);"],
  ["追加・会員: Ghost がおかしいときは誰も終えない", "src/lib/membership-sweep.ts", "suspects.length > Math.max(10, people.length / 10)", "false"],
  ["追加・会員: 出演者の名前を名乗れない", "src/lib/profile.ts", "isReservedMemberName(displayName) && !isAdmin(email)", "false"],
  ["追加・チャット: 24 時間を過ぎた発言は直せない", "src/lib/chat.ts", "WHERE id = $2 AND author_email = $3\n       AND created_at >= now() - ($4::text)::interval", "WHERE id = $2 AND author_email = $3\n       AND $4::text IS NOT NULL"],

  ["投稿: 他人の投稿をピンできない", "src/lib/posts.ts", "if (authorEmail !== userEmail)", off, "1/3"],
  ["投稿: 他人の投稿を編集できない", "src/lib/posts.ts", "if (authorEmail !== userEmail)", off, "2/3"],
  ["投稿: 他人の投稿を削除できない", "src/lib/posts.ts", "if (authorEmail !== userEmail)", off, "3/3"],
  ["投稿: 他人のお題を編集できない", "src/lib/post-actions.ts", "if (postRow.rows[0].author_email !== email)", off, "1/2"],
  ["投稿: 投票した人は作った人にだけ見せる", "src/lib/post-actions.ts", "if (postRow.rows[0].author_email !== email)", off, "2/2"],
  ["チャット: 他人の発言を編集できない", "src/lib/chat.ts", "WHERE id = $2 AND author_email = $3", "WHERE id = $2 AND $3::text IS NOT NULL"],
  ["チャット: 管理者以外が消せない", "src/app/api/chat/[id]/route.ts", "if (!isAdmin(email))", off],
  ["DM: 他人の DM を編集できない", "src/lib/dm.ts", [
    ['if (normEmail(row.sender_email) !== me) throw new DmError(403, "forbidden", "自分の DM だけ直せます");', ""],
    ["AND sender_email = $3 AND created_at", "AND $3::text IS NOT NULL AND created_at"],
  ]],
  ["DM: 他人の DM の写真を見せない", "src/lib/dm-media.ts", "AND (sender_email = $2 OR recipient_email = $2)", ""],
  ["グループ DM: 参加していない人に見せない", "src/lib/gdm.ts", "(!self && !loaded.group.is_public)", "false"],
  ["グループ DM: 参加していない人が書けない", "src/lib/gdm.ts", "if (!loaded || !self) throw", "if (!loaded) throw"],
];

const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ["pipe", "pipe", "pipe"], maxBuffer: 1e9, ...opts });
const die = (m) => {
  console.error(m);
  process.exit(2);
};

function broken(src, [name, file, from, to, which = "1/1"]) {
  if (Array.isArray(from)) return from.reduce((t, [a, b]) => broken(t, [name, file, a, b]), src);
  const [n, all] = which.split("/").map(Number);
  const parts = src.split(from);
  if (parts.length - 1 !== all) die(`壊す場所の数が違う（コードが変わった？ LIST を直す）: ${name} — ${file} に ${parts.length - 1} か所`);
  return parts.slice(0, n).join(from) + to + parts.slice(n).join(from);
}

process.on("uncaughtException", (e) => die(e)); // 計測の失敗は 2

const only = process.argv[2];
const list = LIST.filter(([n]) => !only || n.includes(only));
if (!list.length) die("当てはまるものがありません");

const dir = mkdtempSync(path.join(os.tmpdir(), "bguru-guard-"));
sh("tar", ["-xf", "-", "-C", dir], { input: sh("git", ["-C", ROOT, "archive", "HEAD"]) });
symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"));
for (const m of list) broken(readFileSync(path.join(dir, m[1]), "utf8"), m); // 先に全部見つかるか

const port = await new Promise((res) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => {
    const p = s.address().port;
    s.close(() => res(p));
  });
});
const pg = `bguru-guard-pg-${process.pid}`;
sh("docker", ["run", "-d", "--rm", "--name", pg, "-e", "POSTGRES_PASSWORD=x", "-p", `127.0.0.1:${port}:5432`, "postgres:16-alpine"]);
process.on("exit", () => spawnSync("docker", ["stop", "-t", "1", pg]));
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => process.exit(130));
for (let i = 0; ; i++) {
  try {
    sh("docker", ["exec", pg, "psql", "-h", "127.0.0.1", "-U", "postgres", "-c", "select 1"]);
    break;
  } catch (e) {
    if (i > 60) die(String(e));
    await new Promise((r) => setTimeout(r, 500));
  }
}
// DB を使うテストの接続先は scripts/test-db.sh と同じ組。1 回ごとに新しい空の DB を使う
const dbs = [...readFileSync(path.join(dir, "scripts/test-db.sh"), "utf8").matchAll(/(\w+_TEST_DATABASE_URL)=\$U\/(\w+)/g)];
if (!dbs.length) die("scripts/test-db.sh から DB の組を読めない");

let runs = 0;
/** そのファイルに関係するテストだけ流す → 落ちたテストの名前 */
function run(files, how = "related") {
  const n = ++runs;
  // 鍵や本番の設定を渡さない（送信の守りを外すので、本物のメールに届かせない）
  const env = Object.fromEntries(["PATH", "HOME", "TMPDIR", "LANG", "USER", "SHELL"].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  for (const [, key, db] of dbs) {
    sh("docker", ["exec", pg, "psql", "-U", "postgres", "-qc", `CREATE DATABASE ${db}_${n}`]);
    env[key] = `postgres://postgres:x@127.0.0.1:${port}/${db}_${n}`;
  }
  const out = path.join(dir, `result-${n}.json`);
  spawnSync("npx", ["vitest", how, ...files, "--run", "--no-file-parallelism", "--reporter=json", `--outputFile=${out}`], { cwd: dir, env, stdio: "ignore", timeout: 20 * 60_000, killSignal: "SIGKILL" });
  const r = JSON.parse(readFileSync(out, "utf8"));
  const tests = r.testResults.flatMap((f) => f.assertionResults.map((a) => ({ ...a, file: f.name })));
  const failed = tests.filter((a) => a.status === "failed").map((a) => `${path.relative(realpathSync(dir), a.file)} › ${a.fullName}`);
  // 1 件も落ちていないのにファイルごと失敗 = 壊し方が悪くて読み込めない
  if (!failed.length && r.testResults.some((f) => f.status === "failed")) throw new Error("テストのファイルが読み込めない");
  return { failed, passed: tests.filter((a) => a.status === "passed").length, skipped: tests.filter((a) => a.status !== "passed" && a.status !== "failed").length };
}

/** 混んだ機械でたまたま落ちたものを外す: 2 回続けて落ちたテストだけを「落ちた」とする */
function steady(files) {
  const r = run(files);
  if (!r.failed.length) return r;
  const again = run(files).failed;
  return { ...r, failed: r.failed.filter((t) => again.includes(t)) };
}
const base = steady([...new Set(list.map((m) => m[1]))]);
if (base.failed.length) die(`壊す前から落ちている: ${base.failed.join(" / ")}`);
console.error(`壊す前: 関係するテスト ${base.passed} 件は全部通る（飛ばした ${base.skipped} 件）`);

let missed = 0;
const groups = {};
for (const m of list) {
  const file = path.join(dir, m[1]);
  const src = readFileSync(file, "utf8");
  writeFileSync(file, broken(src, m));
  let r;
  try {
    r = steady([m[1]]);
  } catch (e) {
    die(`${m[0]}: ${e.message}`);
  }
  writeFileSync(file, src);
  // 元に戻して、落ちたファイルだけもう一度。通ったものだけが、壊したせいで落ちたと言える
  if (r.failed.length) {
    const flaky = run([...new Set(r.failed.map((t) => t.split(" › ")[0]))], "run").failed;
    r.failed = r.failed.filter((t) => !flaky.includes(t));
  }
  const g = (groups[m[0].split(":")[0]] ??= [0, 0]);
  g[1]++;
  if (!r.failed.length) {
    missed++;
    g[0]++;
  }
  console.log(`${r.failed.length ? "気づいた    " : "気づかない  "}${m[0]}（${r.failed.join(" / ") || `関係するテスト ${r.passed} 件は通ったまま`}）`);
}
console.log(`\n気づかなかった数: ${missed} / ${list.length}（${Object.entries(groups).map(([k, [a, b]]) => `${k} ${a}/${b}`).join("、")}）`);
process.exit(missed ? 1 : 0);
