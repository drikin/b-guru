/** 🎬 チャットの動画（オーナー 2027-01-01「タイムライン通りの動画を貼れるように、仕様は同じ」）:
 *  1 通 1 本・mp4 / webm / mov・100MB・位置情報は消す・動画だけでも送れる・24 時間でファイルも消える。 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, utimes, writeFile } from "fs/promises";
import os from "os";
import path from "path";

vi.mock("@/lib/db", () => ({ pool: { query: vi.fn() } }));

import { CHAT_FILE_TTL_MS, chatMediaLabel, chatReplyExcerpt, keepChatVideo, normalizeChatInput, purgeExpiredChatFiles, splitChatMedia } from "../chat";
import { agentCapabilities, CHAT_VIDEO_ONLY_BODY, toAgentChatDto } from "../agent-chat";
import { checkChatVideo, videoFiles } from "../chat-photos";
import { bubbleText } from "../room-logic";
import { speechText } from "../offkai-tts";
import { LOCAL_IMAGE_RE, publishPost } from "../publish";
import { CHAT_UPLOAD, handleUpload } from "../upload";

const IMG = "/api/media/chat-1792300000000-aaaaaaaaaaaa.jpg";
const VID = "/api/media/chat-1792300000000-bbbbbbbbbbbb.mp4";

describe("送る内容の検査", () => {
  it("動画だけ・本文と動画・写真と動画（動画は最後に入る）", () => {
    expect(normalizeChatInput("", undefined, VID)).toEqual({ ok: true, body: "", images: [VID], video: VID });
    expect(normalizeChatInput("見て", [IMG], VID)).toEqual({ ok: true, body: "見て", images: [IMG, VID], video: VID });
  });
  it("チャット用でない動画・写真の欄に入れた動画・外部 URL・形式違いは断る", () => {
    for (const bad of ["/api/media/1792-abc.mp4", "https://evil.example/x.mp4", "/api/media/chat-../../x.mp4", IMG, 42, [VID], ""]) {
      expect(normalizeChatInput("x", undefined, bad)).toEqual({ ok: false, error: "bad video" });
    }
    expect(normalizeChatInput("x", [VID])).toEqual({ ok: false, error: "bad images" });
  });
  it("表の images を写真と動画に分ける・1 行の言葉", () => {
    expect(splitChatMedia([IMG, VID])).toEqual({ images: [IMG], video: VID });
    expect(splitChatMedia([IMG])).toEqual({ images: [IMG] });
    expect(splitChatMedia(null)).toEqual({ images: [] });
    expect([chatMediaLabel([IMG, VID]), chatMediaLabel([VID]), chatMediaLabel([])]).toEqual(["📷 写真", "🎬 動画", ""]);
    expect(chatReplyExcerpt("", [VID])).toBe("🎬 動画");
    expect(bubbleText("", 0, true)).toBe("🎬");
    expect(speechText("たけし", "", 0, false, true)).toBe("たけしさんが動画を送りました");
  });
  it("タイムラインの写真・動画には使えない（1 日で消えるため）", async () => {
    expect(LOCAL_IMAGE_RE.test(VID)).toBe(false);
    expect(await publishPost("me@example.com", { text: "x", videoUrl: VID } as never)).toMatchObject({ status: 400, body: { error: "不正な動画URLです" } });
  });
});

describe("アプリ向けの形", () => {
  const viewer = { userId: "me", mentionNames: new Set<string>() };
  it("動画だけなら video_url と、古いアプリ向けの本文「🎬 動画」", () => {
    expect(toAgentChatDto({ id: 1, body: "", images: [], video: VID }, viewer)).toMatchObject({ body: CHAT_VIDEO_ONLY_BODY, images: [], video_url: VID });
  });
  it("動画のない発言には video_url の欄を足さない（sig が変わって全員が読み直さないように）", () => {
    expect("video_url" in toAgentChatDto({ id: 2, body: "hi" }, viewer)).toBe(false);
  });
  it("動画を送れるのはアプリのログインの鍵だけ", () => {
    expect(agentCapabilities(["read", "chat", "post"], { appIssued: true }).features.chat).toMatchObject({ video: true, max_media_mb: 100 });
    expect(agentCapabilities(["read", "chat", "post"]).features.chat.video).toBe(false);
    expect(agentCapabilities(["read"], { appIssued: true }).features.chat.video).toBe(false);
  });
});

describe("選んだ動画の検査（Web）", () => {
  it("100MB・形式はタイムラインと同じ言葉", () => {
    expect(checkChatVideo({ size: 1, type: "video/quicktime" })).toBeNull();
    expect(checkChatVideo({ size: 101 * 1024 * 1024, type: "video/mp4" })).toBe("動画は100MBまでです");
    expect(checkChatVideo({ size: 1, type: "video/x-msvideo" })).toBe("対応形式: MP4 / WebM / MOV");
    expect(videoFiles([new File(["x"], "a.jpg", { type: "image/jpeg" }), new File(["x"], "b.mp4", { type: "video/mp4" })]).map((f) => f.name)).toEqual(["b.mp4"]);
  });
});

describe("アップロードとファイル", () => {
  let cwd: string;
  let tmp: string;
  const dir = () => path.join(tmp, "public", "uploads");
  beforeEach(async () => {
    cwd = process.cwd();
    tmp = await mkdtemp(path.join(os.tmpdir(), "chatvid-"));
    process.chdir(tmp);
    await mkdir(dir(), { recursive: true });
  });
  afterEach(async () => {
    process.chdir(cwd);
    await rm(tmp, { recursive: true, force: true });
  });

  const box = (type: string, ...body: (Buffer | string)[]) => {
    const b = Buffer.concat(body.map((x) => (typeof x === "string" ? Buffer.from(x, "latin1") : x)));
    const h = Buffer.alloc(8);
    h.writeUInt32BE(b.length + 8);
    h.write(type, 4, "latin1");
    return Buffer.concat([h, b]);
  };
  const mp4 = () =>
    Buffer.concat([box("ftyp", "isom\0\0\0\0isom"), box("moov", box("mvhd", Buffer.alloc(100)), box("udta", box("\xa9xyz", "\0\x12\0\0+35.2810+139.6720/"))), box("mdat", "movie")]);
  const req = (field: string, data: Buffer, name: string, type: string, len = 1000) => {
    const form = new FormData();
    form.append(field, new File([new Uint8Array(data)], name, { type }));
    return new Request("http://x/api/chat/upload", { method: "POST", body: form, headers: { "content-length": String(len) } });
  };
  const opts = { chat: true, chatVideo: true };

  it("chat-… の名前で保存し、位置情報は残さない", async () => {
    const res = await handleUpload(req("video", mp4(), "v.mp4", "video/mp4"), "me@x", opts);
    expect(res.status).toBe(201);
    const { videoUrl } = await res.json();
    expect(normalizeChatInput("", null, videoUrl).ok).toBe(true);
    const saved = await readFile(path.join(dir(), videoUrl.slice("/api/media/".length)));
    expect(saved.toString("latin1")).toContain("movie");
    expect(saved.toString("latin1")).not.toContain("+35.2810");
  });
  it("外部の鍵（chatVideo なし）・違う形式・大きすぎ・音声は断り、何も残さない", async () => {
    expect((await handleUpload(req("video", mp4(), "v.mp4", "video/mp4"), "me@x", { chat: true })).status).toBe(400);
    expect((await handleUpload(req("video", mp4(), "v.avi", "video/x-msvideo"), "me@x", opts)).status).toBe(400);
    expect((await handleUpload(req("video", mp4(), "v.mp4", "video/mp4", 102 * 1024 * 1024), "me@x", opts)).status).toBe(413);
    expect((await handleUpload(req("audio", mp4(), "a.m4a", "audio/mp4"), "me@x", opts)).status).toBe(400);
    expect(await readdir(dir())).toEqual([]);
  });
  it("動画も受ける口でも、写真だけの合計の上限は今までどおり", async () => {
    const r = await handleUpload(req("images", Buffer.from("x"), "p.jpg", "image/jpeg", CHAT_UPLOAD.maxTotalBytes + 1), "me@x", opts);
    expect(r.status).toBe(413);
  });
  it("付けてから送るまで時間がたっても、送った時から 25 時間は残る・無い動画は送れない", async () => {
    const f = path.join(dir(), VID.slice("/api/media/".length));
    await writeFile(f, "x");
    const old = (Date.now() - CHAT_FILE_TTL_MS + 60_000) / 1000;
    await utimes(f, old, old);
    expect(await keepChatVideo(VID)).toBe(true);
    expect(Date.now() - (await stat(f)).mtimeMs).toBeLessThan(10_000);
    expect(await purgeExpiredChatFiles(Date.now() + 2 * 60_000)).toBe(0);
    expect(await purgeExpiredChatFiles(Date.now() + CHAT_FILE_TTL_MS + 60_000)).toBe(1);
    expect(await keepChatVideo(VID)).toBe(false);
  });
});
