/* 写真・動画の Range（206 の中身・末尾・416）と HEAD */
import { it, expect, vi, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server"; import { mkdtemp, mkdir, writeFile, rm } from "fs/promises"; import os from "os"; import path from "path";
vi.mock("@/lib/download-auth", () => ({ mediaViewer: async () => ({ email: "a@x", app: true }), downloadAuthEmail: async () => "a@x" }));
const rel = async () => ({ path: path.join(dir, "public/uploads/1-a.mp4"), size: 1000, file: "a.bin", version: "1" });
vi.mock("@/lib/app-downloads", () => ({ getMacRelease: () => rel(), getAndroidRelease: () => rel() }));
vi.mock("@/lib/dm-media", () => ({ canViewDmMedia: async () => true, dmMediaDir: () => "" }));
import { GET } from "@/app/api/media/[filename]/route";
let dir = ""; const cwd = process.cwd(); const data = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));
beforeAll(async () => { dir = await mkdtemp(path.join(os.tmpdir(), "qa-")); await mkdir(path.join(dir, "public/uploads"), { recursive: true }); await writeFile(path.join(dir, "public/uploads/1-a.mp4"), data); await writeFile(path.join(dir, "public/uploads/1-z.mp4"), ""); process.chdir(dir); });
afterAll(async () => { process.chdir(cwd); await rm(dir, { recursive: true }); });
const call = (range?: string, method = "GET", f = "1-a.mp4") => GET(new NextRequest(`http://x/api/media/${f}`, { method, headers: range ? { range } : {} }), { params: Promise.resolve({ filename: f }) });
it.each([["bytes=10-19", 10, 20, "bytes 10-19/1000"], ["bytes=990-", 990, 1000, "bytes 990-999/1000"], ["bytes=-10", 990, 1000, "bytes 990-999/1000"], ["bytes=990-5000", 990, 1000, "bytes 990-999/1000"]])("%s", async (r, a, b, cr) => {
  const x = await call(r); expect(x.status).toBe(206); expect(x.headers.get("content-range")).toBe(cr); expect(x.headers.get("content-length")).toBe(String(b - a)); expect(Buffer.from(await x.arrayBuffer()).equals(data.subarray(a, b))).toBe(true);
});
it("416", async () => { const x = await call("bytes=1000-"); expect(x.status).toBe(416); expect(x.headers.get("content-range")).toBe("bytes */1000"); });
it("HEAD", async () => { const x = await call(undefined, "HEAD"); expect(x.status).toBe(200); expect(x.body).toBeNull(); expect(x.headers.get("content-length")).toBe("1000"); expect(x.headers.get("accept-ranges")).toBe("bytes"); });
it("答える前に切れていたらファイルを開かない（配布の Mac・Android も）", async () => {
  const signal = AbortSignal.abort();
  const m = await GET(new NextRequest("http://x/api/media/1-a.mp4", { signal }), { params: Promise.resolve({ filename: "1-a.mp4" }) });
  expect(m.body).toBeNull();
  for (const route of [await import("@/app/api/download/mac/route"), await import("@/app/api/download/android/route")]) {
    const full = await route.GET(new Request("http://x/"));
    expect(Buffer.from(await full.arrayBuffer()).equals(data)).toBe(true);
    expect((await route.GET(new Request("http://x/", { signal }))).body).toBeNull();
  }
});
