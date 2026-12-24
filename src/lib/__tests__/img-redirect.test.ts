/* /api/img: 転送先も毎回確かめる。IP を直に書いた転送先は名前解決を通らないので、publicHttpUrl の検査だけが守り */
import { it, expect, vi, beforeAll, afterAll } from "vitest"; import http from "node:http"; import { NextRequest } from "next/server";
import { GET } from "@/app/api/img/route";
let srv: http.Server, port = 0; const hits: string[] = []; const real = http.request;
beforeAll(async () => {
  srv = http.createServer((q, r) => { hits.push(q.url!); if (q.url!.startsWith("/to?")) return void r.writeHead(302, { Location: decodeURIComponent(q.url!.slice(4)) }).end(); r.writeHead(200, { "Content-Type": "image/png" }).end("x"); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r())); port = (srv.address() as { port: number }).port;
  // 公開のサーバのつもりの pub.test だけを手元へ（ほかの宛先は本物の request のまま）
  vi.spyOn(http, "request").mockImplementation(((u: URL, o: http.RequestOptions, cb: never) => u.hostname === "pub.test" ? real(new URL(u.pathname + u.search, `http://127.0.0.1:${port}`), { ...o, lookup: undefined }, cb) : real(u, o, cb)) as never);
});
afterAll(() => { srv.closeAllConnections(); srv.close(); vi.restoreAllMocks(); });
it.each(["http://127.0.0.1:PORT/in.png", "http://localhost:PORT/in.png", "http://[::ffff:127.0.0.1]:PORT/in.png", "file:///etc/passwd"])("転送先 %s は 403 で、つながない", async (to) => {
  hits.length = 0; const u = `http://pub.test/to?${encodeURIComponent(to.replace("PORT", String(port)))}`;
  expect((await GET(new NextRequest(`http://x/api/img?u=${encodeURIComponent(u)}`))).status).toBe(403); expect(hits).toHaveLength(1);
});
