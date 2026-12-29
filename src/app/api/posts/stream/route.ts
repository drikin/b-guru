import { NextRequest } from "next/server";
import { toAgentVoiceDto } from "@/lib/agent-chat";
import { roomEnabledFor, roomStay } from "@/lib/room";
import { liveBus, LiveEvent } from "@/lib/live";
import { getSessionEmail } from "@/lib/session";
import {
  ensurePresenceSweeper,
  getOnlineMembers,
  markOffline,
  markOnline,
} from "@/lib/presence";
import { ensureChatSweeper } from "@/lib/chat";
import { ensureTrendSweeper } from "@/lib/trends";
import { offLapsed, personalBus, personalKey, whenLapsed, type PersonalEvent } from "@/lib/personal-live";
import { shogiEnabledFor } from "@/lib/shogi";
import { commentaryEnabledFor } from "@/lib/shogi-commentary-store";
import { minigameEnabledFor } from "@/lib/minigame";
import { watchEnabledFor } from "@/lib/watch";
import { ensureOffkaiSweeper, offkaiEnabledFor } from "@/lib/offkai";
import { dmEnabledFor, ensureDmSweeper } from "@/lib/dm";
import { gdmEnabledFor } from "@/lib/gdm";
import { isMutedFor } from "@/lib/muted-words";
import { liveForViewer, watchBlocks } from "@/lib/blocks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const encoder = new TextEncoder();

// GET /api/posts/stream — Server-Sent Events stream of timeline changes.
// Sends an initial "ready" ping, then pushes a JSON {type, postId, action}
// message whenever any timeline mutation happens elsewhere in this process.
// Also drives the realtime presence panel: opening this stream marks the
// logged-in member online, and closing it marks them offline.
export async function GET(req: NextRequest) {
  ensurePresenceSweeper();
  ensureChatSweeper();
  ensureTrendSweeper();
  const email = await getSessionEmail();
  // Members only (security review 2026-12-07): this stream carries chat messages, reactions with names,
  // polls and link cards, and /api/chat itself is members-only. The web opens it only while signed in;
  // a non-200 answer ends an EventSource without retries.
  if (!email) {
    return new Response(JSON.stringify({ error: "ログインが必要です" }), {
      status: 401,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  // HEAD has no body, so nothing would ever read or cancel the stream.
  if (req.method === "HEAD") return new Response(null, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform" } });
  // ⃠ ブロック中の人の発言は流さない。読めないまま流し始めない（DB に届かないときは、この前のログインの確認も失敗する）。
  let blocks: Awaited<ReturnType<typeof watchBlocks>>;
  try {
    blocks = await watchBlocks(email);
  } catch {
    return new Response(null, { status: 503, headers: { "Retry-After": "5", "Cache-Control": "no-store" } });
  }
  const roomOn = roomEnabledFor(email);
  // ☗ 将棋: signed-in members with the feature (SHOGI_ENABLED). Offers to me come over the
  // personal bus (the same `event: shogi` shape, action "offer").
  const shogiOn = shogiEnabledFor(email);
  // ☗ ビーグルの実況 (SHOGI_COMMENTARY_ENABLED; the owner first).
  const commentaryOn = commentaryEnabledFor(email);
  // 🎮 散財ダッシュ (MINIGAME_ENABLED): today's top 10 over the broadcast bus, my own best over the personal bus.
  const minigameOn = minigameEnabledFor(email);
  // 📺 共同鑑賞 (WATCH_ENABLED): signed-in members with the feature only.
  const watchOn = !!email && watchEnabledFor(email);
  // 🍻 オフ会 (OFFKAI_ENABLED): signed-in members with the feature only.
  const offkaiOn = !!email && offkaiEnabledFor(email);
  // 再起動のあとも、誰かがつなげば見回り（期限・話す人の離席・後処理のやり直し）が動く。
  if (offkaiOn) ensureOffkaiSweeper();
  // ✉️ 簡易 DM (DM_ENABLED): my DMs and read marks over the personal bus (`event: dm`, per-recipient DTO).
  const dmOn = dmEnabledFor(email);
  if (dmOn) ensureDmSweeper();
  // 👥 グループ DM (GROUP_DM_ENABLED): `event: gdm`, per-member DTO (docs/group-dm-spec.md).
  const gdmOn = gdmEnabledFor(email);
  const shogiKey = email && (shogiOn || minigameOn || dmOn || gdmOn) ? personalKey(email) : null;
  let onPersonal: ((ev: PersonalEvent) => void) | null = null;

  let send: (event: LiveEvent | { type: "ping" }) => void = () => {};
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let disconnected = false;
  let onLapsed: () => void = () => {};
  let leaveRoom: () => void = () => {};

  // Guard against duplicate teardown: both the stream's cancel() and the
  // request's abort event can fire on disconnect, which would over-decrement
  // the member's presence connection count.
  const disconnect = () => {
    if (disconnected) return;
    disconnected = true;
    if (email) {
      markOffline(email);
      leaveRoom();
    }
    liveBus.off("change", send);
    blocks.close();
    if (shogiKey && onPersonal) personalBus.off(shogiKey, onPersonal);
    if (heartbeat) clearInterval(heartbeat);
    offLapsed(email, onLapsed);
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      send = (raw) => {
        const seen = raw.type === "ping" ? raw : liveForViewer(raw, blocks.ids());
        if (!seen) return;
        let event = seen;
        // Who is in the voice room goes to signed-in members only (this stream is
        // also open to signed-out visitors). Same DTO as the apps: user_id / name / avatar.
        // The club room likewise: signed-in members who have it (rollout flag).
        if (event.type === "room" && !roomOn) return;
        if (event.type === "shogi" && !shogiOn) return;
        if (event.type === "shogi_commentary" && !commentaryOn) return;
        if (event.type === "minigame" && !minigameOn) return;
        if (event.type === "watch" && !watchOn) return;
        if (event.type === "offkai" && !offkaiOn) return;
        // Names / avatars of who is online: signed-in members only (same as
        // GET /api/presence, which returns [] to visitors).
        if (event.type === "presence" && !email && event.members) {
          event = { type: "presence", userIds: event.userIds };
        }
        if (event.type === "voice") {
          if (!email) return;
          try {
            controller.enqueue(encoder.encode(`event: voice\ndata: ${JSON.stringify(toAgentVoiceDto(event.state))}\n\n`));
          } catch {
            // stream closed
          }
          return;
        }
        // NG ワード (2026-10-29): a new post or comment this member's timeline hides is not
        // announced (the web counts these for the NEW badge). One lookup per create, only for
        // members with words.
        if (event.type === "post" && event.action === "create" && email) {
          const ev = event;
          void isMutedFor(email, [ev.postId])
            .catch(() => false)
            .then((muted) => {
              if (muted || disconnected) return;
              try {
                controller.enqueue(encoder.encode(`event: post\ndata: ${JSON.stringify(ev)}\n\n`));
              } catch {
                // stream closed
              }
            });
          return;
        }
        try {
          const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
          controller.enqueue(encoder.encode(payload));
        } catch {
          // stream closed
        }
      };

      if (email) {
        markOnline(email);
        leaveRoom = roomStay(email);
        // Send the current online list to this freshly-connected client so the
        // panel renders immediately without waiting for the next change.
        // Opaque user ids only — this used to ship every online member's email
        // address to every client that opened the stream.
        void getOnlineMembers().then((members) => {
          send({ type: "presence", userIds: members.map((m) => m.userId), members });
        });
      }

      // Initial ping so the client knows the connection is alive.
      send({ type: "ping" });

      // Heartbeat every 25s to keep the connection (and proxies) alive.
      heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": heartbeat\n\n"));
        } catch {
          /* ignore */
        }
      }, 25000);

      liveBus.on("change", send);
      // 解約してログインを終えたら、開いたままの画面にも流さない（つなぎ直しは 401）
      onLapsed = () => {
        disconnect();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      whenLapsed(email, onLapsed);
      if (shogiKey) {
        onPersonal = (ev) => {
          if (ev.type === "shogi" ? !shogiOn : ev.type === "minigame" ? !minigameOn : ev.type === "dm" ? !dmOn : ev.type === "gdm" ? !gdmOn : true) return;
          try {
            const data = ev.type === "dm" || ev.type === "gdm" ? ev.data : ev;
            controller.enqueue(encoder.encode(`event: ${ev.type}\ndata: ${JSON.stringify(data)}\n\n`));
          } catch {
            // stream closed
          }
        };
        personalBus.on(shogiKey, onPersonal);
      }
    },
    cancel() {
      disconnect();
    },
  });

  req.signal.addEventListener("abort", disconnect);
  // The browser may have gone while we looked up the session: "abort" has already fired then and nothing
  // reads or cancels the stream, so the listener and its queue stayed until a restart (2026-12-24).
  if (req.signal.aborted) disconnect();

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}