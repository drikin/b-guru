/* /api/img の控え（HIT/MISS・14 日）と、失敗の答え・取得枠の解放 */
import { it, expect, vi, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server"; import { mkdtemp, rm, readdir, readFile, writeFile } from "fs/promises"; import os from "os"; import path from "path"; import sharp from "sharp";
const safeGet = vi.hoisted(() => vi.fn());
vi.mock("@/lib/neta-urlinfo", async (o) => ({ ...(await o() as object), safeGet }));
const cwd = process.cwd(); let dir = "", GET: typeof import("@/app/api/img/route").GET, png: Buffer;
beforeAll(async () => { dir = await mkdtemp(path.join(os.tmpdir(), "qa-")); process.chdir(dir); vi.resetModules(); ({ GET } = await import("@/app/api/img/route")); png = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#c33" } }).png().toBuffer(); });
afterAll(async () => { process.chdir(cwd); await rm(dir, { recursive: true }); });
const img = (u: string) => GET(new NextRequest(`http://x/api/img?u=${encodeURIComponent(u)}`));
const ok = () => ({ status: 200, url: "", headers: { "content-type": "image/png" }, body: png });
it("MISS, HIT, 13 days HIT, 15 days MISS", async () => {
  safeGet.mockImplementation(async () => ok());
  const u = "https://example.com/a.png";
  const a = await img(u); expect(a.headers.get("x-img-cache")).toBe("MISS"); const b1 = Buffer.from(await a.arrayBuffer());
  const b = await img(u); expect(b.headers.get("x-img-cache")).toBe("HIT"); expect(Buffer.from(await b.arrayBuffer()).equals(b1)).toBe(true); expect(safeGet).toHaveBeenCalledTimes(1);
  const f = (await readdir(path.join(dir, "data/img-cache"))).find((x) => x.endsWith(".meta"))!; const p = path.join(dir, "data/img-cache", f);
  const age = async (d: number) => writeFile(p, JSON.stringify({ ...JSON.parse(await readFile(p, "utf8")), ts: Date.now() - d * 86400_000 }));
  await age(13); expect((await img(u)).headers.get("x-img-cache")).toBe("HIT");
  await age(15); expect((await img(u)).headers.get("x-img-cache")).toBe("MISS"); expect(safeGet).toHaveBeenCalledTimes(2);
});
it("status map, nothing saved, slots released", async () => {
  const n = (await readdir(path.join(dir, "data/img-cache"))).length;
  const cases: [object | Error, number][] = [[{ ...ok(), status: 404 }, 404], [{ ...ok(), status: 302 }, 502], [{ ...ok(), headers: { "content-type": "text/html" } }, 415], [Object.assign(new Error(), { code: "EBLOCKED" }), 403], [Object.assign(new Error(), { code: "ETOOLARGE" }), 413], [new Error("x"), 502]];
  for (let k = 0; k < 3; k++) for (const [v, s] of cases) { safeGet.mockImplementationOnce(async () => { if (v instanceof Error) throw v; return v; }); expect((await img(`https://example.com/${k}-${s}.png`)).status).toBe(s); }
  expect((await readdir(path.join(dir, "data/img-cache"))).length).toBe(n);
});
