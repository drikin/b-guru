/* アプリ用の SSE: 確認中に切れた接続と HEAD が、聞き手・部室・接続の枠を残さない */
import { it, expect, vi } from "vitest"; import { NextRequest } from "next/server";
vi.mock("@/lib/db", () => ({ pool: { query: async () => ({ rows: [], rowCount: 0 }) }, initSchema: async () => {} }));
const room = vi.hoisted(() => ({ stay: 0, left: 0 }));
vi.mock("@/lib/room", async (o) => ({ ...(await o() as object), roomStay: () => { room.stay++; return () => { room.left++; }; } }));
let during = () => {};
vi.mock("@/lib/agent-auth", async (o) => ({ ...(await o() as object), withAgent: async (...x: unknown[]) => { during(); const fn = x.find((v) => typeof v === "function") as (c: unknown) => unknown; return fn({ email: "a@x", tokenId: 7, userId: "u", scopes: ["read", "chat"] }); } }));
import { GET } from "@/app/api/agent/stream/route"; import { liveBus } from "../live";
const open = (s: AbortSignal, method = "GET") => GET(new NextRequest("http://x/api/agent/stream", { signal: s, method, headers: { authorization: "Bearer x" } }));
it("abort during auth ×20, HEAD ×20 leave nothing and do not use up the stream limit", async () => {
  const n = liveBus.listenerCount("change");
  for (let i = 0; i < 20; i++) { const ac = new AbortController(); during = () => ac.abort(); await open(ac.signal); }
  during = () => {}; for (let i = 0; i < 20; i++) expect((await open(new AbortController().signal, "HEAD")).status).toBe(200);
  expect(liveBus.listenerCount("change")).toBe(n); expect(room.left).toBe(room.stay);
  const ac = new AbortController(); expect((await open(ac.signal)).status).toBe(200); expect(liveBus.listenerCount("change")).toBe(n + 1); ac.abort(); expect(liveBus.listenerCount("change")).toBe(n); expect(room.left).toBe(room.stay);
});
