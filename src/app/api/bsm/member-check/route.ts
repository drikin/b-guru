import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { avatarPathForMd5 } from "@/lib/custom-avatar";
import { findMemberByEmail, isPaidMember } from "@/lib/ghost";
import { isReviewEmail } from "@/lib/review-login";
import { gravatarUrl } from "@/lib/posts";
import { clientIp } from "@/lib/client-ip";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_CACHE = { "Cache-Control": "no-store, no-cache, must-revalidate" };

// ---- Caller allowlist (defense in depth) ----
// Only nicenaito's app at bsm-contents-club.nicenaito.workers.dev may call this.
// Browsers always send an Origin on cross-origin requests; a server-side caller
// sends a Referer when it sets one. We require a matching Origin OR Referer, else 403.
const ALLOWED_ORIGIN =
  process.env.BSM_CHECK_ALLOWED_ORIGIN ??
  "https://bsm-contents-club.nicenaito.workers.dev";

function allowedCaller(req: NextRequest): boolean {
  const origin = (req.headers.get("origin") || "").trim().toLowerCase();
  if (origin && origin.startsWith(ALLOWED_ORIGIN.toLowerCase())) return true;
  const referer = (req.headers.get("referer") || "").trim().toLowerCase();
  if (referer) {
    try {
      return new URL(referer).origin.toLowerCase() === ALLOWED_ORIGIN.toLowerCase();
    } catch {
      return false;
    }
  }
  return false;
}

// ---- In-process rate limit (per source IP) ----
// This endpoint is only called by nicenaito's app with a shared secret token.
// Allow a modest burst to absorb the member-facing load while capping abuse.
const REQ_LIMIT = 300;     // requests
const REQ_WINDOW = 60_000; // per millis window
const rate = new Map<string, { count: number; resetAt: number }>();
function allow(key: string): boolean {
  const now = Date.now();
  const cur = rate.get(key);
  if (!cur || now > cur.resetAt) {
    rate.set(key, { count: 1, resetAt: now + REQ_WINDOW });
    return true;
  }
  cur.count += 1;
  return cur.count <= REQ_LIMIT;
}

// Constant-time string comparison for the Bearer token.
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function normalizeEmail(raw: string): string | null {
  const e = (raw || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return null;
  if (e.length > 320) return null;
  return e;
}

// GET /api/bsm/member-check?email=<address>
// A narrow, least-privilege proxy for the BSM members: nicenaito's app sends
// an email + Bearer token, we look the member up via the Ghost Admin API and
// answer only "is this an active paid member" plus (for verified members only)
// their name and avatar. The broad Ghost Admin API key never leaves this server.
export async function GET(req: NextRequest) {
  const expected = process.env.BSM_CHECK_TOKEN;
  if (!expected) {
    return NextResponse.json({ error: "not configured" }, { status: 500, headers: NO_CACHE });
  }

  const auth = req.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token || !safeEqual(token, expected)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_CACHE });
  }

  if (!allowedCaller(req)) {
    return NextResponse.json({ error: "forbidden origin" }, { status: 403, headers: NO_CACHE });
  }

  const ip = clientIp(req) ?? "unknown";
  if (!allow(ip)) {
    return NextResponse.json({ error: "too many requests" }, { status: 429, headers: NO_CACHE });
  }

  const email = normalizeEmail(req.nextUrl.searchParams.get("email") || "");
  if (!email) {
    return NextResponse.json({ error: "email required" }, { status: 400, headers: NO_CACHE });
  }

  try {
    // 審査用の期限つきのアドレスは、外のアプリでは会員として扱わない（lib/review-login.ts）。
    const member = isReviewEmail(email) ? null : await findMemberByEmail(email);
    if (!member || !isPaidMember(member)) {
      // Do not leak identity of non-members / non-paid — only isPaidMember:false.
      return NextResponse.json({ isPaidMember: false }, { headers: NO_CACHE });
    }
    const name = member.name && member.name.trim() ? member.name.trim() : null;
    // Ghost's avatar_image is a full gravatar.com URL; rewrite it to our
    // same-origin proxy so the client does not fetch it cross-origin.
    const rawAvatar =
      member.avatar_image && member.avatar_image.trim() ? member.avatar_image.trim() : null;
    const gm = rawAvatar?.match(/gravatar\.com\/avatar\/([a-f0-9]{32})/i);
    const avatar = gm ? avatarPathForMd5(gm[1].toLowerCase()) : rawAvatar || gravatarUrl(email);
    return NextResponse.json({ isPaidMember: true, name, avatar }, { headers: NO_CACHE });
  } catch (e: any) {
    console.error("bsm/member-check:", e?.message);
    return NextResponse.json({ error: "upstream error" }, { status: 502, headers: NO_CACHE });
  }
}
