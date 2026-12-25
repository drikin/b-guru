/* SSE: ログインの確認を待つ間に切れた接続の聞き手を残さない（2026-12-24。前は再起動まで残り、
 * 誰も読まないキューに全イベントが溜まった） */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/db", () => ({ pool: { query: async () => ({ rows: [], rowCount: 0 }) }, initSchema: async () => {} }));
const room = vi.hoisted(() => ({ stay: 0, left: 0 }));
vi.mock("@/lib/room", async (orig) => ({
  ...((await orig()) as object),
  roomStay: () => {
    room.stay++;
    return () => void room.left++;
  },
}));
let duringLogin: () => void = () => {};
vi.mock("@/lib/session", () => ({
  getSessionEmail: async () => {
    await Promise.resolve();
    duringLogin();
    return "me@example.com";
  },
}));

import { GET } from "@/app/api/posts/stream/route";
import { liveBus } from "../live";
import { emitLapsed } from "../personal-live";

const listeners = () => liveBus.listenerCount("change");
const open = (signal: AbortSignal, method = "GET") => GET(new NextRequest("http://x/api/posts/stream", { signal, method }));

beforeEach(() => {
  duringLogin = () => {};
  room.stay = room.left = 0;
});

describe("GET /api/posts/stream", () => {
  it("ふつうに切れたら片付く", async () => {
    const before = listeners();
    const ac = new AbortController();
    const res = await open(ac.signal);
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(listeners()).toBe(before + 1);
    expect(room).toEqual({ stay: 1, left: 0 });
    ac.abort();
    expect(listeners()).toBe(before);
    expect(room).toEqual({ stay: 1, left: 1 }); // 部室からも出る
  });

  it("ログインの確認中に切れても残らない", async () => {
    const before = listeners();
    for (let i = 0; i < 20; i++) {
      const ac = new AbortController();
      duringLogin = () => ac.abort();
      await open(ac.signal);
    }
    expect(listeners()).toBe(before);
  });

  it("解約してログインを終えたら、開いたままの接続も切れて、その後の知らせは届かない（ほかの人はそのまま）", async () => {
    const before = listeners();
    const res = await open(new AbortController().signal);
    const reader = res.body!.getReader();
    emitLapsed("someone-else@example.com");
    expect(listeners()).toBe(before + 1);
    emitLapsed("ME@example.com");
    expect(listeners()).toBe(before);
    expect(room).toEqual({ stay: 1, left: 1 });
    liveBus.emit("change", { type: "chat", action: "delete", message: { id: 1 } });
    let text = "";
    for (let r = await reader.read(); !r.done; r = await reader.read()) text += new TextDecoder().decode(r.value);
    expect(text).not.toContain("event: chat");
    emitLapsed("me@example.com"); // 2 回来ても落ちない
  });

  it("HEAD は聞き手を作らない", async () => {
    const before = listeners();
    const res = await open(new AbortController().signal, "HEAD");
    expect(res.status).toBe(200);
    expect(res.body).toBeNull();
    expect(listeners()).toBe(before);
  });
});
