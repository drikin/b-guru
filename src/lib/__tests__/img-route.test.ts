/* GET /api/img（外の画像の中継）を実物のハンドラで: 内部の宛先に届かないこと、画像だけ返すこと。
 * 名前解決だけ差し替える（*.test → 手元のサーバ。手元のサーバに届いたら失敗）。 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import http from "node:http";
import { mkdtemp, rm } from "fs/promises";
import os from "os";
import path from "path";
import { NextRequest } from "next/server";
import sharp from "sharp";

const answers = new Map<string, string>();
vi.mock("node:dns", async (orig) => {
  const real = (await orig()) as typeof import("node:dns");
  const lookup = (host: string, opts: unknown, cb: (e: unknown, a?: unknown, f?: number) => void) => {
    const address = answers.get(host);
    if (!address) return cb(Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }));
    cb(null, [{ address, family: 4 }]);
  };
  return { ...real, default: { ...real, lookup }, lookup };
});

import { __getOnceForTest, blockedForPort, publicHttpUrl } from "../neta-urlinfo";
import { GET } from "@/app/api/img/route";

let srv: http.Server;
let port = 0;
let hits = 0;
let png: Buffer;
let dir: string;
const cwd = process.cwd();
const img = (u: string) => GET(new NextRequest(new Request(`http://x/api/img?u=${encodeURIComponent(u)}`)));

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "img-route-"));
  process.chdir(dir);
  png = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#c33" } }).png().toBuffer();
  srv = http.createServer((req, res) => {
    hits++;
    if (req.url === "/ok.png") return res.writeHead(200, { "Content-Type": "image/png" }).end(png);
    if (req.url === "/html") return res.writeHead(200, { "Content-Type": "text/html" }).end("<p>secret</p>");
    if (req.url === "/cut.png") {
      res.writeHead(200, { "Content-Type": "image/png", "Content-Length": String(png.length) });
      res.write(png.subarray(0, 20));
      return void setTimeout(() => res.socket?.destroy(), 20);
    }
    if (req.url === "/big.png") {
      res.writeHead(200, { "Content-Type": "image/png" });
      return res.end(Buffer.alloc(3000, 1));
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  port = (srv.address() as { port: number }).port;
});
afterAll(async () => {
  process.chdir(cwd);
  srv.closeAllConnections();
  srv.close();
  await rm(dir, { recursive: true, force: true });
});

describe("GET /api/img: 内部の宛先", () => {
  it("内部の IP・localhost・.local/.internal・http(s) 以外は、つながずに断る", async () => {
    hits = 0;
    for (const u of [
      `http://127.0.0.1:${port}/ok.png`, `http://localhost:${port}/ok.png`, `http://[::1]:${port}/ok.png`, `http://[::ffff:127.0.0.1]:${port}/ok.png`,
      "http://10.0.0.1/a.png", "http://169.254.169.254/latest", "http://172.16.3.4/a.png", "http://192.168.1.1/a.png", "http://100.64.0.1/a.png",
      "http://0.0.0.0/a.png", "http://db.internal/a.png", "http://nas.local/a.png",
    ]) expect((await img(u)).status, u).toBe(403);
    for (const u of ["file:///etc/passwd", "ftp://example.com/a.png", "not a url"]) expect((await img(u)).status, u).toBe(400);
    expect(hits).toBe(0);
  });

  it("内部を指す名前は 403", async () => {
    answers.set("evil.test", "127.0.0.1");
    hits = 0;
    expect((await img(`http://evil.test:${port}/ok.png`)).status).toBe(403);
    expect(hits).toBe(0);
  });

  it("先に確かめてから名前を引き直す取り方（fetch）に戻さない — DNS の差し替えが通ってしまう", async () => {
    const { readFileSync } = await import("fs");
    expect(readFileSync(path.join(cwd, "src/app/api/img/route.ts"), "utf8")).not.toMatch(/\bfetch\(/);
  });

  it("自分のサーバは 80/443 だけ（公開のサイトの画像は今までどおり）", () => {
    expect(blockedForPort("153.127.201.139", "")).toBe(false);
    expect(blockedForPort("153.127.201.139", "443")).toBe(false);
    expect(blockedForPort("153.127.201.139", "5432")).toBe(true);
    expect(publicHttpUrl("http://153.127.201.139:5432/", { anyPort: true })).toBeNull();
    expect(publicHttpUrl("https://example.com:8443/a.png", { anyPort: true })?.port).toBe("8443");
    expect(publicHttpUrl("https://example.com:8443/a.png")).toBeNull();
  });

  it("自分の中継を入れ子にした呼び方は断る（1 本で取得枠を使い切らせない）", async () => {
    const res = await GET(new NextRequest(new Request("http://x/api/img?u=https%3A%2F%2Fexample.com%2Fa.png", { headers: { "x-bguru-img-proxy": "1" } })));
    expect(res.status).toBe(403);
    const { readFileSync } = await import("fs");
    expect(readFileSync(path.join(cwd, "src/app/api/img/route.ts"), "utf8")).toContain('[PROXY_MARK]: "1"'); // 出ていく側にも付ける
  });

  it("引けない名前は 502", async () => {
    expect((await img("http://nowhere.test/a.png")).status).toBe(502);
  });
});

describe("GET /api/img が使う取り方", () => {
  const strict = { strict: true, wantBody: (s: number, h: http.IncomingHttpHeaders) => s === 200 && String(h["content-type"]).startsWith("image/") };
  const get = (p: string, o = {}) => __getOnceForTest(new URL(`http://127.0.0.1:${port}${p}`), {}, Date.now() + 3000, { ...strict, ...o });

  it("画像は全部読む", async () => {
    expect((await get("/ok.png")).body.equals(png)).toBe(true);
  });
  it("画像でないものは本文を読まない", async () => {
    const r = await get("/html");
    expect(r.status).toBe(200);
    expect(r.body.length).toBe(0);
  });
  it("途中で切れた画像は失敗（壊れたまま 14 日保存しない）", async () => {
    await expect(get("/cut.png")).rejects.toThrow();
  });
  it("上限を超えたら失敗", async () => {
    await expect(get("/big.png", { maxBytes: 1000 })).rejects.toMatchObject({ code: "ETOOLARGE" });
  });
});
