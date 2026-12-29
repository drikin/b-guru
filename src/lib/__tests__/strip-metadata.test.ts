/** 位置情報などの付帯情報だけを消し、中身（画素・動き・映像・音声）は変えない（lib/strip-metadata.ts）。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import sharp from "sharp";
import { stripImageMetadata, stripVideoMetadata } from "../strip-metadata";
import { preparePostImage } from "../upload";

const SECRET = "+35.6586+139.7454/";
let dir = "";
beforeAll(async () => { dir = await mkdtemp(path.join(os.tmpdir(), "strip-")); });
afterAll(() => rm(dir, { recursive: true, force: true }));

const frames = (w = 8, h = 8, n = 3) =>
  sharp(Buffer.from(Array.from({ length: w * h * n * 3 }, (_, i) => (i * 37) % 256)), { raw: { width: w, height: h * n, channels: 3, pageHeight: h } });
const pixels = (b: Buffer) => sharp(b, { animated: true }).raw().toBuffer();

describe("画像", () => {
  it("アニメ WebP: EXIF と XMP を消し、コマはそのまま", async () => {
    const clean = await frames().webp({ lossless: true, loop: 0 }).toBuffer();
    const src = await frames().withExif({ IFD3: { GPSLatitudeRef: "N", GPSLatitude: "35/1 0/1 0/1" } }).withXmp(`<x:xmpmeta xmlns:x="adobe:ns:meta/">${SECRET}</x:xmpmeta>`).webp({ lossless: true, loop: 0 }).toBuffer();
    const before = await sharp(src, { animated: true }).metadata();
    expect(before.pages).toBe(3);
    expect(before.exif).toBeTruthy();
    const { data } = await preparePostImage(src);
    const after = await sharp(data, { animated: true }).metadata();
    expect([after.pages, after.exif, after.xmp]).toEqual([3, undefined, undefined]);
    expect(data.includes(SECRET)).toBe(false);
    expect((await pixels(data)).equals(await pixels(src))).toBe(true);
    expect(stripImageMetadata(clean)).toBe(clean); // 消すものが無ければ 1 バイトも変えない
  });

  it("GIF: コメントと XMP を消し、コマと繰り返しはそのまま", async () => {
    const gif = await frames().gif({ loop: 0 }).toBuffer();
    const at = 13 + (gif[10] & 0x80 ? 3 * 2 ** ((gif[10] & 7) + 1) : 0);
    const comment = Buffer.concat([Buffer.from([0x21, 0xfe, SECRET.length]), Buffer.from(SECRET), Buffer.from([0])]);
    // XMP は「小さなかたまり」に分けず生で入り、最後に 258 バイトの決まった並びが付く（Adobe の仕様）
    const magic = Buffer.from([1, ...Array.from({ length: 256 }, (_, i) => 255 - i), 0]);
    const xmp = Buffer.concat([Buffer.from([0x21, 0xff, 11]), Buffer.from("XMP DataXMP"), Buffer.from(`<x>${SECRET}</x>`), magic]);
    const src = Buffer.concat([gif.subarray(0, at), comment, xmp, gif.subarray(at), Buffer.from(SECRET)]);
    const out = stripImageMetadata(src)!;
    expect(out.equals(gif)).toBe(true);
    expect(out.includes("NETSCAPE2.0")).toBe(true);
    expect(stripImageMetadata(gif)).toBe(gif);
    expect(stripImageMetadata(Buffer.concat([gif.subarray(0, -1), Buffer.from([0, 0x3b])]))!.equals(gif)).toBe(true); // 余分な 0
  });

  it("sharp が読めない JPEG でも EXIF は残さない。知らない形式は断る", async () => {
    const jpg = await frames(128, 128, 1).withExif({ IFD0: { Make: SECRET } }).jpeg().toBuffer();
    const cut = jpg.subarray(0, jpg.length - 400); // 途中で切れた写真
    expect(cut.includes(SECRET)).toBe(true);
    const { data } = await preparePostImage(cut);
    expect(data.includes(SECRET)).toBe(false);
    // 向きの印がある切れた写真は、向きを画素に反映する（横倒しにしない）
    const side = await frames(200, 100, 1).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const up = await sharp((await preparePostImage(side.subarray(0, side.length - 400))).data).metadata();
    expect([up.width, up.height, up.orientation]).toEqual([100, 200, undefined]);
    for (const b of [Buffer.from("ftypheic ........"), Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), Buffer.alloc(0)]) {
      await expect(preparePostImage(b)).rejects.toThrow("位置情報");
    }
  });
});

// ── 小さな MP4 を手で組む ─────────────────────────────
const u32 = (...n: number[]) => { const b = Buffer.alloc(n.length * 4); n.forEach((x, i) => b.writeUInt32BE(x, i * 4)); return b; };
const box = (type: string, ...body: (Buffer | string)[]) => {
  const b = Buffer.concat(body.map((x) => (typeof x === "string" ? Buffer.from(x) : x)));
  return Buffer.concat([u32(b.length + 8), Buffer.from(type, "latin1"), b]);
};
const hdlr = (t: string) => box("hdlr", u32(0, 0), t, u32(0, 0, 0));
/** sizes: コマの大きさ、perChunk: 1 かたまりのコマ数、offs: かたまりの位置 */
const trak = (kind: string, sizes: number[], perChunk: number, offs: number[], wide = false, extra: Buffer[] = []) => {
  const co = wide ? box("co64", u32(0, offs.length, ...offs.flatMap((o) => [0, o]))) : box("stco", u32(0, offs.length, ...offs));
  const stbl = box("stbl", box("stsz", u32(0, 0, sizes.length, ...sizes)), box("stsc", u32(0, 1, 1, perChunk, 1)), co);
  return box("trak", box("tkhd", Buffer.alloc(84, 7)), ...extra, box("mdia", hdlr(kind), box("minf", stbl)));
};

const FTYP = box("ftyp", "qt  ", u32(0));
const VIDEO = "VIDEOFRAMES!", GPS = SECRET.padEnd(20, "#"), AUDIO = "AUDIO!!!";
/** mdat: 映像 12・GPS 10・音 8・GPS 10 */
const payload = VIDEO + GPS.slice(0, 10) + AUDIO + GPS.slice(10);
const base = FTYP.length + 8;
const movie = (opts: { wide?: boolean; first?: boolean } = {}) => {
  const make = (off: number) => box("moov",
    box("mvhd", Buffer.alloc(100, 1)),
    trak("vide", [12], 1, [off], false, [box("udta", SECRET)]),
    trak("soun", [4, 4], 2, [off + 22]),
    trak("meta", [5, 5, 5, 5], 2, [off + 12, off + 30], opts.wide),
    box("udta", box("\xa9xyz", SECRET)),
    box("meta", hdlr("mdta"), box("ilst", SECRET)));
  const mdat = box("mdat", payload);
  const tail = box("uuid", "0123456789abcdef", SECRET);
  if (opts.first) { const n = make(0).length; return Buffer.concat([FTYP, make(base + n), mdat, tail]); }
  return Buffer.concat([FTYP, mdat, make(base), tail]);
};

describe("動画", () => {
  const run = async (b: Buffer) => {
    const p = path.join(dir, "v.mp4");
    await writeFile(p, b);
    return { r: await stripVideoMetadata(p), out: await readFile(p) };
  };

  for (const o of [{}, { wide: true }, { first: true }]) {
    it(`位置情報を消し、映像と音声はそのまま ${JSON.stringify(o)}`, async () => {
      const src = movie(o);
      const { r, out } = await run(src);
      expect(r).toBe("ok");
      expect(out.length).toBe(src.length); // 長さが変わらない＝映像・音声の位置の表が崩れない
      const text = out.toString("latin1");
      for (const s of [SECRET, GPS.slice(0, 10), GPS.slice(10)]) expect(text.includes(s)).toBe(false);
      expect(text.indexOf(VIDEO)).toBe(src.toString("latin1").indexOf(VIDEO));
      expect(text.indexOf(AUDIO)).toBe(src.toString("latin1").indexOf(AUDIO));
      expect(text.match(/trak/g)?.length).toBe(2);
      const again = await run(out);
      expect(again.r).toBe("ok");
      expect(again.out.equals(out)).toBe(true);
    });
  }

  it("小さな部品を並べた細工で、メモリと時間を使い切らない", async () => {
    const t = Date.now();
    const mem = process.memoryUsage().rss;
    const gif = Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(7), Buffer.alloc(30_000_000, Buffer.from([0x21, 0xf9, 0]))]);
    expect(stripImageMetadata(gif)).toBeNull();
    const many = Buffer.alloc(40_000_000, box("free"));
    expect((await run(Buffer.concat([FTYP, box("moov", many)]))).r).toBe("unsupported");
    const n = 5_000_000;
    const stbl = box("stbl", box("stsz", u32(0, 1, n)), box("stsc", u32(0, 1, 1, 1, 1)), box("stco", u32(0, n), Buffer.alloc(n * 4)));
    expect((await run(Buffer.concat([FTYP, box("moov", box("trak", box("mdia", hdlr("meta"), box("minf", stbl)))), box("mdat", GPS)]))).r).toBe("unsupported");
    const mdats = Buffer.alloc(8 * 5000, box("mdat"));
    expect((await run(Buffer.concat([FTYP, mdats, box("moov", trak("meta", [1], 1, [0]))]))).r).toBe("unsupported");
    expect(Date.now() - t).toBeLessThan(5000);
    expect(process.memoryUsage().rss - mem).toBeLessThan(500 * 1024 * 1024);
  });

  it("後ろに付いた、つくりの違う続きは、中身だけ消して通す", async () => {
    const src = Buffer.concat([movie(), Buffer.from([0, 0, 0, 2]), Buffer.from(SECRET.repeat(3))]);
    const { r, out } = await run(src);
    expect([r, out.length]).toEqual(["ok", src.length]);
    expect(out.includes(SECRET)).toBe(false);
    expect(out.includes(VIDEO)).toBe(true);
  });

  it("つくりが読めないものは unsupported（呼ぶ側が断る）・WebM は対象外", async () => {
    expect((await run(Buffer.from("not a movie at all........"))).r).toBe("unsupported");
    expect((await run(FTYP)).r).toBe("unsupported");
    expect((await run(Buffer.concat([FTYP, box("moov", box("cmov", "x"))]))).r).toBe("unsupported");
    // 消す場所が中身の箱の外を指す（細工した表）
    const evil = Buffer.concat([FTYP, box("mdat", payload), box("moov", trak("meta", [50], 1, [0]))]);
    const e = await run(evil);
    expect(e.r).toBe("unsupported");
    expect(e.out.equals(evil)).toBe(true);
    // 分割された MP4 で、残さないトラックがある（中身の場所は moof が持つので消しきれない）
    expect((await run(Buffer.concat([FTYP, box("moov", trak("vide", [], 1, []), trak("meta", [], 1, [])), box("moof", "x"), box("mdat", GPS)]))).r).toBe("unsupported");
    expect((await run(Buffer.concat([FTYP, box("moov", trak("vide", [], 1, [])), box("moof", "x"), box("mdat", VIDEO)]))).r).toBe("ok");
    expect((await run(Buffer.concat([u32(0x1a45dfa3), Buffer.alloc(40)]))).r).toBe("other");
  });
});
