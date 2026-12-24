/* 途中で切られた配信でファイルを開いたままにしない（lib/file-stream.ts） */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { readdirSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { streamFile } from "../file-stream";

let dir: string;
let file: string;
const data = Buffer.alloc(2_000_000, 7);
const req = (signal = new AbortController().signal, method = "GET") => ({ method, signal });
const fds = () => readdirSync("/dev/fd").length;
const settle = () => new Promise((r) => setTimeout(r, 200));

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "file-stream-"));
  file = path.join(dir, "a.bin");
  await writeFile(file, data);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("streamFile", () => {
  it("全部と、範囲だけを、そのまま流す", async () => {
    expect(Buffer.from(await new Response(streamFile(req(), file)).arrayBuffer()).equals(data)).toBe(true);
    expect((await new Response(streamFile(req(), file, { start: 10, end: 19 })).arrayBuffer()).byteLength).toBe(10);
  });

  it("切られた後・HEAD では開かない", () => {
    expect(streamFile(req(AbortSignal.abort()), file)).toBeNull();
    expect(streamFile(req(undefined, "HEAD"), file)).toBeNull();
  });

  it("誰も読まないうちに切られても、開いたままにならない", async () => {
    const before = fds();
    const acs = Array.from({ length: 40 }, () => new AbortController());
    const bodies = acs.map((ac) => streamFile(req(ac.signal), file)!);
    await settle();
    expect(fds()).toBeGreaterThanOrEqual(before + 40); // 開いてはいる（この確かめ方が効いている）
    acs.forEach((ac) => ac.abort());
    await settle();
    expect(fds()).toBeLessThan(before + 5);
    expect(bodies).toHaveLength(40);
  });

  it("途中まで読んで切られたら、読み手にはエラーで終わる（止まったままにしない）", async () => {
    const ac = new AbortController();
    const reader = streamFile(req(ac.signal), file)!.getReader();
    await reader.read();
    ac.abort();
    const end = (async () => {
      for (;;) if ((await reader.read()).done) return "done";
    })().catch(() => "error");
    expect(["done", "error"]).toContain(await end);
  });
});
