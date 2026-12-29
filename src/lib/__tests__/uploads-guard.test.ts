/* 上げられた写真の出口（セキュリティレビュー 2026-12-24）:
 *  - /uploads/<名前>（public の直配り）は、ログイン確認つきの /api/media へ流す
 *  - DM の写真は当事者だけ。ほかの人には 404、確かめに失敗しても 404
 *  - /api/episodes は会員だけ */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { mkdtemp, mkdir, writeFile, rm } from "fs/promises";
import { tmpdir } from "os";
import path from "path";

const auth = vi.fn();
const canView = vi.fn();
const session = vi.fn();
const episodes = vi.fn();
let dmDir = "";
vi.mock("@/lib/download-auth", () => ({ mediaViewer: async () => { const e = await auth(); return e ? { email: e, app: true } : null; } }));
vi.mock("@/lib/dm-media", () => ({ canViewDmMedia: (...a: unknown[]) => canView(...a), dmMediaDir: () => dmDir }));
vi.mock("@/lib/session", () => ({ getSessionEmail: () => session() }));
vi.mock("@/lib/bsm", () => ({ fetchBsmEpisodes: () => episodes() }));

import nextConfig from "../../../next.config";
import { GET as media } from "@/app/api/media/[filename]/route";
import { GET as episodesGET } from "@/app/api/episodes/route";

const call = (name: string) => media(new NextRequest(`https://x/api/media/${name}`), { params: Promise.resolve({ filename: name }) });

beforeAll(async () => {
  dmDir = await mkdtemp(path.join(tmpdir(), "bguru-dm-guard-"));
  await mkdir(dmDir, { recursive: true });
  await writeFile(path.join(dmDir, "dm-1700000000000-a.mp4"), Buffer.alloc(100, 1));
});
afterAll(() => rm(dmDir, { recursive: true, force: true }));
beforeEach(() => {
  auth.mockReset();
  canView.mockReset();
  session.mockReset();
  episodes.mockReset();
});

describe("/uploads の直配りを塞ぐ", () => {
  type Rule = { source: string; destination: string };
  const rules = async () => ((await nextConfig.rewrites!()) as { beforeFiles: Rule[] }).beforeFiles;
  // Next と同じ部品（path-to-regexp）で、どの経路へ行くかを見る
  const route = async (p: string) => {
    // @ts-expect-error 型の無い同梱の部品
    const { pathToRegexp } = await import("next/dist/compiled/path-to-regexp");
    return (await rules()).find((r) => pathToRegexp(r.source, [], { strict: true, sensitive: false }).test(p))?.destination ?? null;
  };

  it("写真は /api/media へ、ドリ日記はメール用の公開の経路へ", async () => {
    expect(await route("/uploads/a.jpg")).toBe("/api/media/:filename");
    expect(await route("/uploads/drinews/a.jpg")).toBe("/api/drinews/image/:filename");
  });
  it("符号化した書き方・深い書き方も素通りさせない", async () => {
    for (const p of ["/%75ploads/a.jpg", "/upload%73/a.jpg", "/%75%70%6c%6f%61%64%73/a.jpg", "/%75%70%6C%6F%61%64%73/a.jpg"]) expect(await route(p), p).toBe("/api/media/:filename");
    for (const p of ["/uploads%2Fa.jpg", "/uploads%2fa.jpg", "/%75ploads%2Fa.jpg", "/uploads/x/a.jpg"]) expect(await route(p), p).toBe("/api/media/-");
  });
  it("ほかの public のファイルには触らない", async () => {
    for (const p of ["/icon-192.png", "/watch/player.js", "/minigame/game.js", "/uploadsx/a.jpg", "/api/media/a.jpg", "/"]) expect(await route(p), p).toBeNull();
  });
  it("使っていない /_next/image は閉じたまま", () => {
    expect(nextConfig.images?.unoptimized).toBe(true);
  });
});

describe("GET /api/media の DM の写真", () => {
  const F = "dm-1700000000000-a.mp4";
  it("未ログインは 401", async () => {
    auth.mockResolvedValue(null);
    expect((await call(F)).status).toBe(401);
    expect(canView).not.toHaveBeenCalled();
  });
  it("当事者は 200 で、どこにも保存させない", async () => {
    auth.mockResolvedValue("a@example.com");
    canView.mockResolvedValue(true);
    const r = await call(F);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(canView).toHaveBeenCalledWith("a@example.com", F);
    await r.arrayBuffer();
  });
  it("第三者は 404、確かめに失敗しても 404", async () => {
    auth.mockResolvedValue("c@example.com");
    canView.mockResolvedValue(false);
    expect((await call(F)).status).toBe(404);
    canView.mockRejectedValue(new Error("db down"));
    expect((await call(F)).status).toBe(404);
  });
});

describe("GET /api/episodes", () => {
  it("未ログインは 401 で、Ghost に聞きに行かない", async () => {
    session.mockResolvedValue(null);
    expect((await episodesGET()).status).toBe(401);
    expect(episodes).not.toHaveBeenCalled();
  });
  it("会員には今までどおり", async () => {
    session.mockResolvedValue("a@example.com");
    episodes.mockResolvedValue([{ id: "1" }]);
    expect(await (await episodesGET()).json()).toEqual({ episodes: [{ id: "1" }] });
  });
});
