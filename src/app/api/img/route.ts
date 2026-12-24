import { NextRequest, NextResponse } from "next/server";
import { createHash } from "crypto";
import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";
import { diskCacheBudget } from "@/lib/disk-cache-budget";
import { shrinkProxyImage } from "@/lib/image-resize";
import { publicHttpUrl, safeGet } from "@/lib/neta-urlinfo";

// GET /api/img?u=<encoded-url> — proxy + disk-cache external preview images.
//
// Why: the timeline renders 100+ external images per page (YouTube thumbnails,
// Twitter cards, news-site og:image) straight from third-party origins. Each one
// costs a fresh DNS lookup + TLS handshake to a different host, measured at
// 3,000-8,500ms, and they compete with our own API calls for the browser's
// 6-connections-per-host budget. Proxying through our origin collapses all of
// them onto one already-open HTTP/2 connection and lets us cache on disk.
//
// Security model: DENY-list, not allow-list. The posts table references 156
// distinct image hosts and grows with every link posted, so an allow-list would
// silently break new posts. Instead we block the things that make an open proxy
// dangerous — private/loopback/link-local address space (SSRF), non-http(s)
// schemes, non-image responses, oversized bodies. The address is checked at the
// moment of connecting, on every redirect hop (lib/neta-urlinfo.ts safeGet), so a
// name that answers a public IP first and a private one next does not get through
// (2026-12-24; before, DNS was checked here and then looked up again by fetch).

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const CACHE_DIR = path.join(process.cwd(), "data", "img-cache");
const CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const MAX_CACHE_BYTES = 500 * 1024 * 1024; // 500MB hard cap (disk is at 82%)
const MAX_BYTES = 8 * 1024 * 1024; // refuse images over 8MB
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 12000; // one hop: connecting or going silent
const FETCH_TOTAL_MS = 20000; // all hops and the body: a slow host must not keep one of the 8 slots
const MAX_URL_LENGTH = 8000;
// An image opened on its own (an SVG above all) must not run script on our origin: SVGs pass
// through unshrunk, and /api/img?u=<someone's svg> is a link anyone can send (security review 2026-12-07).
const IMG_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";

// Upstream concurrency cap.
//
// The timeline fires ~40 /api/img requests at once. Without a cap, all 40 miss
// the cache simultaneously and open 40 outbound TLS connections to third-party
// hosts; measured TTFB was 2,000-3,200ms per image because the box was
// thrashing on connection setup rather than transferring bytes. Queueing them
// through a small pool keeps each individual image fast (the first ones return
// in ~200ms) and the total wall time is lower than the unbounded case.
const MAX_UPSTREAM_CONCURRENCY = 8;
let activeUpstream = 0;
const upstreamQueue: Array<() => void> = [];

async function acquireUpstreamSlot(): Promise<void> {
  if (activeUpstream < MAX_UPSTREAM_CONCURRENCY) {
    activeUpstream++;
    return;
  }
  await new Promise<void>((resolve) => upstreamQueue.push(resolve));
  activeUpstream++;
}

function releaseUpstreamSlot(): void {
  activeUpstream--;
  const next = upstreamQueue.shift();
  if (next) next();
}

const budget = diskCacheBudget(CACHE_DIR, MAX_CACHE_BYTES);

/** Bumped when the cached bytes change shape (2 = resized to PROXY_IMAGE_MAX_SIDE). */
const PROXY_CACHE_VERSION = 2;

/** Marks our own outgoing requests. /api/img?u=<our own /api/img?u=…> nested a few levels deep would
 *  hold all the upstream slots with one request, so a request carrying the mark is refused. */
const PROXY_MARK = "x-bguru-img-proxy";

export async function GET(req: NextRequest) {
  if (req.headers.get(PROXY_MARK)) return NextResponse.json({ error: "host not allowed" }, { status: 403 });
  const raw = req.nextUrl.searchParams.get("u");
  if (!raw) {
    return NextResponse.json({ error: "u is required" }, { status: 400 });
  }

  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return NextResponse.json({ error: "invalid url" }, { status: 400 });
  }

  if (target.protocol !== "http:" && target.protocol !== "https:") {
    return NextResponse.json({ error: "invalid protocol" }, { status: 400 });
  }
  // Shape only (localhost, .local, literal private IPs). Names are checked when connecting, so a
  // cached image needs no DNS lookup.
  if (!publicHttpUrl(target.toString(), { anyPort: true, maxLength: MAX_URL_LENGTH })) {
    return NextResponse.json({ error: "host not allowed" }, { status: 403 });
  }

  const key = createHash("sha256").update(target.toString()).digest("hex");
  const cachePath = path.join(CACHE_DIR, `${key}.img`);
  const metaPath = path.join(CACHE_DIR, `${key}.meta`);

  // ---- cache hit ----
  try {
    const [buf, metaRaw] = await Promise.all([
      readFile(cachePath),
      readFile(metaPath, "utf8"),
    ]);
    const meta = JSON.parse(metaRaw) as { ct: string; ts: number; v?: number };
    if (Date.now() - meta.ts < CACHE_TTL_MS) {
      let body: Buffer = buf;
      let ct = meta.ct || "image/jpeg";
      // Entries cached before resizing existed: shrink once and rewrite in place
      // (local CPU only — no second trip to the third-party host).
      if (meta.v !== PROXY_CACHE_VERSION) {
        const shrunk = await shrinkProxyImage(buf, ct);
        body = shrunk.buf;
        ct = shrunk.ct;
        try {
          await Promise.all([
            writeFile(cachePath, body),
            writeFile(metaPath, JSON.stringify({ ct, ts: meta.ts, v: PROXY_CACHE_VERSION })),
          ]);
        } catch {
          /* best-effort */
        }
      }
      return new NextResponse(new Uint8Array(body), {
        status: 200,
        headers: {
          "Content-Type": ct,
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": IMG_CSP,
          "Cache-Control": "public, max-age=1209600, immutable",
          "X-Img-Cache": "HIT",
        },
      });
    }
  } catch {
    /* cache miss */
  }

  // ---- fetch upstream; every hop is validated when it connects ----
  await acquireUpstreamSlot();
  try {
    const isImage = (h: { "content-type"?: string }) => (h["content-type"] || "").startsWith("image/");
    let got: Awaited<ReturnType<typeof safeGet>>;
    try {
      got = await safeGet(
        target.toString(),
        {
          "User-Agent": "Mozilla/5.0 (compatible; bsm-portal/1.0; +https://bsm.backspace.fm)",
          [PROXY_MARK]: "1",
          Accept: "image/avif,image/webp,image/*,*/*;q=0.8",
        },
        Date.now() + FETCH_TOTAL_MS,
        {
          maxBytes: MAX_BYTES,
          timeoutMs: FETCH_TIMEOUT_MS,
          maxRedirects: MAX_REDIRECTS,
          maxUrlLength: MAX_URL_LENGTH,
          anyPort: true,
          strict: true,
          wantBody: (status, h) => status >= 200 && status < 300 && isImage(h) && !(Number(h["content-length"] || 0) > MAX_BYTES),
        }
      );
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === "EBLOCKED") return NextResponse.json({ error: "host not allowed" }, { status: 403 });
      if (code === "ETOOLARGE") return NextResponse.json({ error: "too large" }, { status: 413 });
      return new NextResponse(null, { status: 502 });
    }
    if (got.status >= 300 && got.status < 400) return new NextResponse(null, { status: 502 }); // no Location
    if (got.status < 200 || got.status >= 300) return new NextResponse(null, { status: 404 });
    if (!isImage(got.headers)) return NextResponse.json({ error: "not an image" }, { status: 415 });
    if (Number(got.headers["content-length"] || 0) > MAX_BYTES) return NextResponse.json({ error: "too large" }, { status: 413 });
    const ct = got.headers["content-type"] || "";
    const raw = got.body;
    // Shrink before caching: og:images are often 2-4 MB PNGs for a ~500 px card.
    const shrunk = await shrinkProxyImage(raw, ct);
    const buf = shrunk.buf;
    const outCt = shrunk.ct;

    await mkdir(CACHE_DIR, { recursive: true });

    try {
      await Promise.all([
        writeFile(cachePath, buf),
        writeFile(metaPath, JSON.stringify({ ct: outCt, ts: Date.now(), v: PROXY_CACHE_VERSION })),
      ]);
      budget.wrote(buf.length); // evicts the oldest half when over the cap
    } catch {
      /* cache write failure must not break the response */
    }

    return new NextResponse(new Uint8Array(buf), {
      status: 200,
      headers: {
        "Content-Type": outCt,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": IMG_CSP,
        "Cache-Control": "public, max-age=1209600, immutable",
        "X-Img-Cache": "MISS",
      },
    });
  } finally {
    releaseUpstreamSlot();
  }
}
