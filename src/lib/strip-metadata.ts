/* 上げられた画像と動画から、位置情報などの付帯情報を消す（オーナー 2026-12-28）。中身（画素・音・動き）は変えない。
 *
 *   - 画像 stripImageMetadata: sharp で作り直すと動きが消える GIF・アニメ WebP と、sharp が読めない写真のため。
 *     ファイルのつくりをたどって、EXIF・XMP・コメントの部分だけを抜く。
 *   - 動画 stripVideoMetadata: MP4・MOV。ffmpeg で詰め直すと HDR などの印が落ちうるので、詰め直さずに、
 *     付帯情報の箱（udta・meta・uuid など）と、映像・音声以外のトラック（iPhone の時刻つきの情報、ドローンや
 *     アクションカメラの GPS など）の中身を、同じ長さの空き（free）に書きかえる。長さが変わらないので位置の表も崩れない。
 *
 * ふつうの写真（JPEG・PNG・動かない WebP）は lib/image-resize.ts が落とす。 */
import { open, type FileHandle } from "fs/promises";

const ascii = (b: Buffer, at: number, n: number) => b.toString("latin1", at, at + n);

/** 付帯情報を抜いた画像。抜くものが無ければ同じ Buffer をそのまま返す。知らない形式・壊れた形式なら null。 */
export function stripImageMetadata(b: Buffer): Buffer | null {
  if (b.length < 12) return null;
  if (ascii(b, 0, 3) === "GIF") return stripGif(b);
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return stripWebp(b);
  if (b[0] === 0xff && b[1] === 0xd8) return stripJpeg(b);
  if (b.readUInt32BE(0) === 0x89504e47) return stripPng(b);
  return null;
}

/** 1 枚の画像の部品の数の上限。小さな部品を並べた細工で、メモリと時間を使い切らせない（security-reviewer 2026-12-28）。 */
const MAX_PARTS = 100_000;

/** 残す部分をつなぐ。全部残るなら元の Buffer（1 バイトも変えない）。 */
function joinKept(b: Buffer, parts: Buffer[]): Buffer {
  return parts.reduce((n, p) => n + p.length, 0) === b.length ? b : Buffer.concat(parts);
}

const GIF_APPS = new Set(["NETSCAPE2.0", "ANIMEXTS1.0", "ICCRGBG1012"]); // 繰り返しと色だけ残す

function stripGif(b: Buffer): Buffer | null {
  if (b.length < 13) return null;
  let at = 13 + (b[10] & 0x80 ? 3 * 2 ** ((b[10] & 7) + 1) : 0);
  const parts = [b.subarray(0, at)];
  /** 小さなかたまりの列の終わり（途中で切れていれば末尾）。 */
  const blocksEnd = (p: number) => {
    while (p < b.length && b[p] !== 0) p += b[p] + 1;
    return Math.min(p + 1, b.length);
  };
  while (at < b.length) {
    if (parts.length > MAX_PARTS) return null;
    const start = at;
    if (b[at] === 0x3b) {
      parts.push(b.subarray(at, at + 1)); // 終わりの印。後ろに付け足されたものは捨てる
      return joinKept(b, parts);
    }
    if (b[at] === 0x2c) {
      if (at + 10 > b.length) break;
      at = blocksEnd(at + 10 + (b[at + 9] & 0x80 ? 3 * 2 ** ((b[at + 9] & 7) + 1) : 0) + 1);
      parts.push(b.subarray(start, at));
    } else if (b[at] === 0x21) {
      if (at + 2 >= b.length) break;
      const label = b[at + 1];
      const keep = label === 0xf9 || label === 0x01 || (label === 0xff && b[at + 2] === 11 && GIF_APPS.has(ascii(b, at + 3, 11)));
      at = blocksEnd(at + 2);
      if (keep) parts.push(b.subarray(start, at));
    } else if (b[at] === 0) at++; // 余分な 0（ブラウザも読み飛ばす）
    else return null;
  }
  return joinKept(b, parts);
}

const WEBP_KEEP = new Set(["VP8X", "ANIM", "ANMF", "ICCP", "ALPH", "VP8 ", "VP8L"]);

function stripWebp(b: Buffer): Buffer | null {
  const parts = [Buffer.from(b.subarray(0, 12))];
  const end = Math.min(b.length, 8 + b.readUInt32LE(4));
  let at = 12;
  while (at + 8 <= end) {
    if (parts.length > MAX_PARTS) return null;
    const size = b.readUInt32LE(at + 4);
    const next = at + 8 + size + (size & 1);
    if (at + 8 + size > b.length) return null;
    const id = ascii(b, at, 4);
    if (WEBP_KEEP.has(id)) {
      const chunk = Buffer.from(b.subarray(at, Math.min(next, b.length)));
      if (id === "VP8X" && size > 0) chunk[8] &= ~0x0c; // 「EXIF あり・XMP あり」の印も消す
      parts.push(chunk);
    }
    at = next;
  }
  if (parts.length < 2) return null;
  const out = Buffer.concat(parts);
  out.writeUInt32LE(out.length - 8, 4);
  return out.equals(b) ? b : out;
}

function stripJpeg(b: Buffer): Buffer | null {
  const parts = [b.subarray(0, 2)];
  let at = 2;
  while (at + 4 <= b.length) {
    if (parts.length > MAX_PARTS) return null;
    if (b[at] !== 0xff) return null;
    const m = b[at + 1];
    if (m === 0xff) {
      at++; // 詰め物
      continue;
    }
    if (m === 0xda) {
      parts.push(b.subarray(at)); // ここから先は画素
      return joinKept(b, parts);
    }
    const end = at + 2 + b.readUInt16BE(at + 2);
    if (end > b.length) return null;
    // APP0（JFIF）・ICC の APP2・APP14（色）だけ残す。ほかの APPn とコメントに EXIF・XMP・IPTC が入る
    const app = m >= 0xe0 && m <= 0xef;
    const keepApp = m === 0xe0 || m === 0xee || (m === 0xe2 && ascii(b, at + 4, 11) === "ICC_PROFILE");
    if (m !== 0xfe && (!app || keepApp)) parts.push(b.subarray(at, end));
    at = end;
  }
  return null;
}

const PNG_DROP = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);

function stripPng(b: Buffer): Buffer | null {
  const parts = [b.subarray(0, 8)];
  let at = 8;
  while (at + 12 <= b.length) {
    if (parts.length > MAX_PARTS) return null;
    const end = at + 12 + b.readUInt32BE(at);
    if (end > b.length) return null;
    const id = ascii(b, at + 4, 4);
    if (!PNG_DROP.has(id)) parts.push(b.subarray(at, end));
    at = end;
    if (id === "IEND") return joinKept(b, parts);
  }
  return null;
}

// ── 動画（MP4・MOV）─────────────────────────────────────────────

type Box = { type: string; start: number; body: number; end: number };

/** ファイルのいちばん外の箱で残すもの。ほかは空きにする。 */
const TOP_KEEP = new Set(["ftyp", "moov", "mdat", "moof", "mfra", "sidx", "ssix", "styp", "pdin", "wide"]);
const MOOV_KEEP = new Set(["mvhd", "trak", "mvex", "iods"]);
/** 残すトラック: 映像・音声・時刻のコード・補助の映像・字幕（放送用）。text・sbtl・meta などには GPS が入ることがある。 */
const TRACK_KEEP = new Set(["vide", "soun", "tmcd", "auxv", "clcp"]);
const PRIVATE = new Set(["udta", "meta", "uuid"]);
const MAX_MOOV = 64 * 1024 * 1024;
/** 消す場所・箱の数の上限（ふつうの動画は、箱が数十、消す場所が数千まで）。 */
const MAX_WRITES = 200_000;
const MAX_BOXES = 10_000;
/** 分割された長い動画は、いちばん外の箱が 1 万を超えることがある。 */
const MAX_TOP = 100_000;
const MAX_MDAT = 100;

/** buf の from〜to に並ぶ箱。つくりがおかしければ null。 */
function boxes(b: Buffer, from: number, to: number): Box[] | null {
  const out: Box[] = [];
  let at = from;
  while (at + 8 <= to) {
    let size = b.readUInt32BE(at);
    let body = at + 8;
    if (size === 1) {
      if (at + 16 > to) return null;
      size = Number(b.readBigUInt64BE(at + 8));
      body = at + 16;
    } else if (size === 0) size = to - at;
    if (size < body - at || at + size > to || out.length >= MAX_BOXES) return null;
    out.push({ type: ascii(b, at + 4, 4), start: at, body, end: at + size });
    at += size;
  }
  return out;
}

/** 箱を、同じ長さの空きにする。 */
function blank(b: Buffer, x: Box): void {
  b.write("free", x.start + 4, "latin1");
  b.fill(0, x.body, x.end);
}

const child = (b: Buffer, x: Box | undefined, type: string) => (x ? boxes(b, x.body, x.end)?.find((c) => c.type === type) : undefined);

/** トラックの中身がファイルのどこにあるか [位置, 長さ][]。表が読めなければ null。 */
function sampleRanges(b: Buffer, stbl: Box): [number, number][] | null {
  const kids = boxes(b, stbl.body, stbl.end);
  if (!kids) return null;
  const get = (t: string) => kids.find((k) => k.type === t);
  const stsz = get("stsz");
  const stsc = get("stsc");
  const stco = get("stco");
  const co64 = get("co64");
  const offs = stco ?? co64;
  if (get("stz2")) return null;
  if (!stsz || !stsc || !offs) return [];
  const fits = (x: Box, head: number, n: number, each: number) => x.body + head + n * each <= x.end;
  if (!fits(stsz, 12, 0, 0) || !fits(stsc, 8, 0, 0) || !fits(offs, 8, 0, 0)) return null;
  const fixed = b.readUInt32BE(stsz.body + 4);
  const samples = b.readUInt32BE(stsz.body + 8);
  const nMap = b.readUInt32BE(stsc.body + 4);
  const nChunks = b.readUInt32BE(offs.body + 4);
  const wide = offs === co64 ? 8 : 4;
  if (nChunks > MAX_WRITES) return null;
  if ((!fixed && !fits(stsz, 12, samples, 4)) || !fits(stsc, 8, nMap, 12) || !fits(offs, 8, nChunks, wide)) return null;
  const out: [number, number][] = [];
  let s = 0;
  let m = 0;
  for (let c = 0; c < nChunks && s < samples && nMap > 0; c++) {
    while (m + 1 < nMap && b.readUInt32BE(stsc.body + 8 + (m + 1) * 12) <= c + 1) m++;
    const per = Math.min(b.readUInt32BE(stsc.body + 8 + m * 12 + 4), samples - s);
    let len = fixed * per;
    if (!fixed) for (let i = 0; i < per; i++) len += b.readUInt32BE(stsz.body + 12 + (s + i) * 4);
    s += per;
    const at = offs.body + 8 + c * wide;
    if (len > 0) out.push([wide === 8 ? Number(b.readBigUInt64BE(at)) : b.readUInt32BE(at), len]);
  }
  return out;
}

/** moov を書きかえ、あわせて消す中身の場所と、消したトラックの数を返す。扱えなければ null。 */
function cleanMoov(b: Buffer, moov: Box): { ranges: [number, number][]; dropped: number } | null {
  const kids = boxes(b, moov.body, moov.end);
  if (!kids || kids.some((k) => k.type === "cmov")) return null; // 圧縮された moov（ごく古い QuickTime）
  const ranges: [number, number][] = [];
  let dropped = 0;
  for (const k of kids) {
    if (k.type !== "trak") {
      if (!MOOV_KEEP.has(k.type)) blank(b, k);
      continue;
    }
    const parts = boxes(b, k.body, k.end);
    const mdia = parts?.find((p) => p.type === "mdia");
    const mdiaKids = mdia && boxes(b, mdia.body, mdia.end);
    const hdlr = mdiaKids?.find((p) => p.type === "hdlr");
    if (!parts || !mdiaKids || !hdlr || hdlr.body + 12 > hdlr.end) return null;
    if (TRACK_KEEP.has(ascii(b, hdlr.body + 8, 4))) {
      for (const p of [...parts, ...mdiaKids]) if (PRIVATE.has(p.type)) blank(b, p);
      continue;
    }
    const stbl = child(b, mdiaKids.find((p) => p.type === "minf"), "stbl");
    const r = stbl ? sampleRanges(b, stbl) : [];
    if (!r) return null;
    for (const x of r) ranges.push(x);
    if (ranges.length > MAX_WRITES) return null;
    blank(b, k);
    dropped++;
  }
  return { ranges, dropped };
}

async function zero(f: FileHandle, at: number, len: number): Promise<void> {
  const z = Buffer.alloc(Math.min(len, 1024 * 1024));
  for (let done = 0; done < len; done += z.length) await f.write(z, 0, Math.min(z.length, len - done), at + done);
}

/** 保存した動画ファイルの付帯情報を、その場で消す。
 *  "ok" = 消した・もともと無い、"other" = 対象外（WebM）、"unsupported" = つくりが読めず消せない（保存してはいけない）。 */
export async function stripVideoMetadata(file: string): Promise<"ok" | "other" | "unsupported"> {
  const f = await open(file, "r+");
  try {
    const { size: total } = await f.stat();
    const head = Buffer.alloc(16);
    const read = async (at: number) => (await f.read(head, 0, 16, at)).bytesRead;
    if ((await read(0)) >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) return "other"; // WebM（EBML）
    const top: Box[] = [];
    for (let at = 0; at + 8 <= total; ) {
      const n = await read(at);
      let size = head.readUInt32BE(0);
      let body = at + 8;
      if (size === 1) {
        if (n < 16) return "unsupported";
        size = Number(head.readBigUInt64BE(8));
        body = at + 16;
      } else if (size === 0) size = total - at;
      const type = ascii(head, 4, 4);
      if (size < body - at || (at + size > total && type === "moov")) {
        // 必要な箱がそろったあとの、つくりの違う続き（再生には使われない）: 中身だけ消す
        if (!["moov", "mdat"].every((t) => top.some((x) => x.type === t))) return "unsupported";
        top.push({ type: "junk", start: at, body: at, end: total });
        break;
      }
      top.push({ type, start: at, body, end: Math.min(at + size, total) });
      if (top.length > MAX_TOP) return "unsupported";
      at += size;
    }
    const moovs = top.filter((x) => x.type === "moov");
    if (moovs.length !== 1 || moovs[0].end - moovs[0].start > MAX_MOOV) return "unsupported";
    const m = moovs[0];
    const buf = Buffer.alloc(m.end - m.start);
    await f.read(buf, 0, buf.length, m.start);
    const cleaned = cleanMoov(buf, { type: "moov", start: 0, body: m.body - m.start, end: buf.length });
    const ranges = cleaned?.ranges;
    if (!ranges) return "unsupported";
    // 分割された MP4（moof）: 残さないトラックの中身の場所は moof が持つ。たどって消せないので、あれば断る。
    if (cleaned.dropped && top.some((x) => x.type === "moof")) return "unsupported";
    // 消す場所は、中身の箱（mdat）の中だけ。
    const data = top.filter((x) => x.type === "mdat");
    if (ranges.length && data.length > MAX_MDAT) return "unsupported";
    let sum = 0;
    for (const [at, len] of ranges) {
      sum += len;
      if (sum > total || !data.some((d) => at >= d.body && at + len <= d.end)) return "unsupported";
    }
    for (const [at, len] of ranges) await zero(f, at, len);
    await f.write(buf, 0, buf.length, m.start);
    for (const x of top) {
      if (TOP_KEEP.has(x.type)) continue;
      if (x.type !== "junk") await f.write(Buffer.from("free", "latin1"), 0, 4, x.start + 4);
      await zero(f, x.body, x.end - x.body);
    }
    return "ok";
  } finally {
    await f.close();
  }
}
