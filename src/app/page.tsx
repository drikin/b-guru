"use client";

import NetaBoard from "./neta/NetaBoard";
import ScriptBoard from "./neta/ScriptBoard";
import GuestShell from "./GuestShell";
import { useNetaUrlInfo } from "./neta/useNetaUrlInfo";
import { isAppLoginWebView } from "@/lib/app-login-webview";
import { Fragment, memo, startTransition, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { buildReadPayload, mergeReadState, normalizeReadIds, PG_INT_MAX } from "@/lib/read-state";
import { sizedAvatarSrc } from "@/lib/avatar-size";
import { AUTH_ATTEMPT_TIMEOUT_MS, earlyOrFetch, FEED_TIMEOUT_MS, withTimeout } from "@/lib/early-fetch";
import { fetchWithRetry } from "@/lib/fetch-retry";
import { scrollReleasesPin } from "@/lib/chat-pin";
import { formatJSTPDT, chatTimeStr, jstDateLabel } from "@/lib/date-format";
import {
  AppShell,
  NavLink,
  Stack,
  Group,
  Avatar,
  Text,
  Badge,
  Button,
  Title,
  Paper,
  TextInput,
  Card,
  Divider,
  ScrollArea,
  SegmentedControl,
  Switch,
  ThemeIcon,
  Box,
  Image,
  Modal,
  Select,
  ActionIcon,
  Burger,
  Popover,
  Loader,
  Tooltip,
  Menu,
  UnstyledButton,
  Collapse,
  useMantineColorScheme,
} from "@mantine/core";
import { FitTextarea } from "@/components/FitTextarea";
import { notifications as mantineNotifications } from "@mantine/notifications";
import { mdToHtml } from "@/lib/md";
import { computeNextKbdId } from "@/lib/kbd-nav";
import { createLatestOnly } from "@/lib/latest-only";
import { mergeLoadedReplies, settleReply } from "@/lib/thread-replies";
import { ChatCatchup, catchupOffer, type CatchupOffer } from "@/components/ChatCatchup";
import { ThreadMuteButton, type ThreadNotify } from "@/components/ThreadMuteButton";
import { askBlock, MoreButton, openReport, SafetyHost, setBlocked } from "@/components/Safety";
import { refreshAfterBlock } from "@/lib/dm-client";
import { orderClubKeys } from "@/lib/club-order";
import { notifJumpClub } from "@/lib/notif-jump";
import {
  PostReactionBar,
  ReactionBar,
  usePostReactionStore,
  useReactions,
  useCustomEmojis,
  type ReactionSummary,
} from "@/components/ReactionBar";
import {
  CLUB_UNSET,
  clubLabel,
  setLiveCatalog,
  activeClubDefs,
  allClubs,
  currentCategories,
} from "@/lib/club-catalog";
import type { Profile as ProfileData } from "@/lib/profile";
import {
  FeedPost,
  FeedGroup,
  jstDateKey,
  groupFeed,
  appendReplyLocal,
  parentInFeed,
  replaceReplyInFeed,
  removeReplyTemp,
  mergeFreshFeed,
} from "@/lib/feed";
import type { ChatMessage } from "@/lib/chat";
import { type ChatRow, CHAT_BODY_LIMIT, newChatClientId, newChatTempId, reconcileChat, markChatFailed, markChatRetrying } from "@/lib/chat-optimistic";
import { CHAT_MAX_PHOTOS, CHAT_MEDIA_ACCEPT, checkChatVideo, imageFiles, photoSlots, prepareChatPhoto, uploadChatPhotos, uploadChatVideo, videoFiles } from "@/lib/chat-photos";
import { ChatVideo } from "@/components/ChatVideo";
import { normWs, isMentionedIn, mentionToken } from "@/lib/chat-mention";
import { POST_PERMALINK_ORIGIN, appendQuote, postPermalink, quoteText, splitPostLinks } from "@/lib/chat-quote";
import { splitChatUrls } from "@/lib/chat-links";
import { netaCandidates, netaDefaultTitle } from "@/lib/neta-client";
import MacAppCard from "@/components/MacAppCard";
import TtsVoiceSetting from "@/components/TtsVoiceSetting";
import AndroidAppCard from "@/components/AndroidAppCard";
import { askMacApp, inMacApp } from "@/lib/mac-app-client";
import MutedWordsModal from "@/components/MutedWordsModal";
import { POLL_DURATIONS, POLL_LABEL_MAX, POLL_MAX_OPTIONS, POLL_MIN_OPTIONS, POLL_QUESTION_MAX, type PostPoll } from "@/lib/poll";
import type { DuplicateCandidate } from "@/lib/duplicates";
import { DuplicateWarning } from "@/components/DuplicateWarning";
import VoiceBar, { VoiceMini } from "@/components/VoiceBar";
import { applyVoiceEvent, loadVoice, type VoiceRoomInfo } from "@/lib/voice-client";
import RoomPanel from "@/components/RoomView";
import { ChatTtsToggle, OverlayLayer, OverlaySwitches, OverlayVoiceFallback } from "@/components/overlay/ChatOverlay";
import { FEATURE_ICONS, FEATURE_LABELS, FeaturePage, FloatingWatch, RoomHereBar, isFeatureKey, useFeatureNav, useFeatures } from "@/components/FeatureTabs";
import { applyRoomEvent, reloadRoomIfOn, roomChatBubble } from "@/lib/room-client";
import { ShogiChatCard, ShogiPanel } from "@/components/shogi/ShogiPanel";
import { GameToggles, MinigamePanel } from "@/components/minigame/MinigamePanel";
import { DmPane, DmNameMenu, DmTabLabel, useDm, useDmEnabled, useDmUnread } from "@/components/dm/DMPanel";
import { applyDmEvent, closeDm, openDmList } from "@/lib/dm-client";
import { DmChatKitProvider, type DmChatKit } from "@/components/dm/DmChatKit";
import { applyGdmEvent, closeGroup } from "@/lib/gdm-client";
import { applyMinigameEvent, reloadMinigame } from "@/lib/minigame-client";
import { applyWatchEvent, isYoutubeVideoUrl, reloadWatch } from "@/lib/watch-client";
import { WatchPanel, WatchTogetherButton } from "@/components/watch/WatchPanel";
import { OffkaiPanel } from "@/components/offkai/OffkaiPanel";
import { applyOffkaiEvent, reloadOffkai, setMyUserId as setOffkaiUserId } from "@/lib/offkai-client";
import { speakChat } from "@/lib/offkai-tts";
import { applyShogiCommentaryEvent, applyShogiEvent, openShogiGame, reloadShogi } from "@/lib/shogi-client";
import { bubbleText } from "@/lib/room-logic";
import { EDIT_HINT, SAVE_HINT, SEND_HINT, handleComposerKeyDown, useEnterSends } from "@/lib/composer-keys";
import { mediaSized, mediaSrcSet } from "@/lib/media-url";
import { toggleReactionOptimistic } from "@/lib/reaction-optimistic";
import {
  foldPoint,
  foldedText,
  highlightMentions,
  imageColumns,
  IMAGE_SINGLE_MAX_HEIGHT,
  IMAGE_SINGLE_MAX_WIDTH,
  LINK_CARD_IMAGE_MAX_HEIGHT,
  linkCardOf,
  linkifyUserLinks,
  replyFold,
} from "@/lib/timeline-display";
import { createDeferredRefresh } from "@/lib/deferred-refresh";
import { memberKey, noteMentions, rememberMyself, useKnownMembers, useMemberSearch } from "@/lib/member-search-client";
import { useStableHandler } from "@/lib/use-stable-handler";
import { useChatSidePref, useChatSideWide, useUiB } from "@/lib/ui-b";
import { type NavLayout, loadNavLayout, parseNavLayout, saveNavLayout, visibleNavKeys } from "@/lib/nav-layout";
import { NavIcon } from "@/components/NavIcon";
import { NavCustomizeModal } from "@/components/NavCustomizeModal";

/** Who is online (GET /api/presence and the SSE presence event's `members`). */
type OnlineMember = { userId: string; name: string | null; avatar?: string | null; visible?: boolean | null };
/** Coalescing window for sidebar re-fetches triggered by SSE events. */
const SIDEBAR_REFRESH_COALESCE_MS = 3000;

/** このブラウザの通知をオンにした人（user_id）。別の人がログインしたら引き継がない。 */
const PUSH_OWNER_KEY = "bsm_push_owner";

async function savePushSub(sub: PushSubscription): Promise<void> {
  const raw = sub.toJSON();
  const save = await fetch("/api/push/subscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      endpoint: sub.endpoint,
      keys: { p256dh: raw.keys?.p256dh, auth: raw.keys?.auth },
      userAgent: navigator.userAgent,
    }),
  });
  if (!save.ok) throw new Error("subscribe 保存失敗");
}

/** Decode a base64url VAPID public key into a Uint8Array for pushManager.subscribe. */
function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const buf = new ArrayBuffer(raw.length);
  const arr = new Uint8Array(buf);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}



/** Slack-like emoji picker set for the chat composer (common, hand-picked). */
const CHAT_EMOJIS = [
  "😀","😄","😁","😆","😅","😂","🤣","😊","😇","🙂","😉","😍","😘","😜","🤪","😝",
  "😎","🤓","🥳","😏","😌","😴","🤤","😪","😷","🤒","🤕","🤢","🤮","🥴","😵","🤯",
  "😤","😠","😡","🤬","😭","😢","😱","😨","😰","😥","😓","🫡","🤝","👍","👎","👌",
  "✌️","🤞","🙏","👏","💪","🤙","👋","🤌","🖐️","✋","🤚","👈","👉","👆","👇","🏆",
  "🔥","❤️","🧡","💛","💚","💙","💜","🖤","🤍","💔","💯","💥","✨","⭐","🌟","💫",
  "🎉","🎊","🎁","🎂","🍰","🍺","🍻","🥂","☕","🍵","🍜","🍣","🍩","🍪","🍎","🍉",
  "🚀","👏","🤔","🥇","🗽","🎬","📷","🎧","🎮","💻","📱","⌚","💾","☁️","🌧️","☀️",
  "🌙","🌈","⚡","❄️","🚗","🚕","✈️","🏠","🌸","🐶","🐱","🦊","🐻","🐼","🐨","🐸",
  "🐝","🦄","🐙","🍀","🌍","🏳️","⚽","🏀","🎯","🎲","🎳","🎹","🎸","🥁","🎨","🧸",
  "🪙","💰","💎","⏰","📌","🔔","🔒","✅","❌","⚠️","❓","❗","💬","📢","🗯️","🧦",
];

/** Slack-like: a chat body is "emoji only" when, ignoring whitespace, it
 *  consists solely of emoji (incl. ZWJ/family sequences, skin tones, VS16).
 *  Such messages are rendered at a large size like Slack. Length-capped so a
 *  giant wall doesn't blow up the bubble. */
function isEmojiOnly(text: string): boolean {
  const t = text.replace(/\s/g, "");
  if (!t || t.length > 32) return false;
  return /^(?:\p{Extended_Pictographic}(?:\uFE0F|\u200D|[\u{1F3FB}-\u{1F3FF}])*)+$/u.test(t);
}

/** Return the date parts (JST) of the NEXT 18:00 JST. If it's already past
 *  18:00 JST today, returns tomorrow's date. 18:00 JST = 09:00 UTC. */
function nextJst18Date(): { y: number; mo: number; d: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  const h = +p.hour;
  // If it's already >= 18:00 JST, bump to the following day's 18:00.
  const today18 = Date.UTC(+p.year, +p.month - 1, +p.day, 9);
  const target = new Date(h >= 18 ? today18 + 86400000 : today18);
  return {
    y: target.getUTCFullYear(),
    mo: target.getUTCMonth() + 1,
    d: target.getUTCDate(),
  };
}

/** Auto title for the next entry: "ドリ日記 2026年12月22日"（2026-12 にドリニュースから改名。過去の号の題名はそのまま）. */
function drinewsNextTitle(): string {
  const { y, mo, d } = nextJst18Date();
  return `ドリ日記 ${y}年${mo}月${d}日`;
}


/** Format a human label for a JST date key (rendered between date groups).
 *  (jstDateKey / groupFeed / FeedGroup moved to @/lib/feed) */

interface DrinewsArticle {
  id: number;
  authorId: string | null;
  isAuthor: boolean;
  title: string;
  bodyMd: string;
  bodyHtml: string;
  headerImage: string | null;
  status: string;
  scheduledAt: string | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  commentCount: number;
}

interface DrinewsComment {
  id: number;
  articleId: number;
  authorId: string | null;
  isAuthor: boolean;
  canDelete: boolean;
  authorName: string | null;
  authorAvatar?: string | null;
  comment: string;
  createdAt: string;
}

const NAV_ITEMS: { key: string; label: string; icon: string }[] = [
  { key: "feed", label: "タイムライン", icon: "🏠" },
  // エピソード / ギャラリー / 記事 のメニューは drikin 指定で削除（2026-08-27）。
  // 各ビュー（?filter=images/links/episodes 等）自体は残る。
  { key: "drinews", label: "ドリ日記", icon: "📮" },
];

// External-link menu bookmarks are DB-backed (admins manage them from the UI).
// Admin status comes from the server (`isAdmin` on /api/auth/me, computed by
// lib/admin.ts). The allowlist itself must not ship in the client bundle: it
// would publish the admins' addresses to every visitor.

/** メニューの外部リンクのうち、ネタ帳（neta.backspace.fm・/neta）を指すもの。タイムラインの下の 📝 ネタ帳と二重にしない。 */
function isOldNetaLink(href: string): boolean {
  return /^https?:\/\/neta\.backspace\.fm(\/|$)/i.test(href) || /^(https:\/\/bsm\.backspace\.fm)?\/neta(\/|$|\?)/.test(href);
}

interface MenuLinkItem {
  id: number;
  label: string;
  icon: string;
  href: string;
}

/** Route an external image URL through our own /api/img proxy.
 *
 * The timeline renders 100+ third-party images (YouTube thumbnails, Twitter
 * cards, news og:image). Loading them straight from their origins costs a fresh
 * DNS lookup + TLS handshake per host (measured 3,000-8,500ms each) and they
 * compete with our API calls for the browser's 6-connections-per-host budget.
 * The proxy collapses them onto one already-open connection and caches on disk.
 *
 * Same-origin paths (uploads, /icon-192.png) and data: URLs pass through
 * untouched. If the proxy rejects a host it returns 403/404 and the <img>
 * onError fallback handles it, so this is safe to apply unconditionally.
 */
function proxiedImage(src: string | null | undefined): string | undefined {
  if (!src) return undefined;
  if (!/^https?:\/\//i.test(src)) return src; // already same-origin or data:
  return `/api/img?u=${encodeURIComponent(src)}`;
}

/** Avatar that falls back to the initial-letter placeholder when the image
 * fails to load (e.g. user has no Gravatar → 404). */
function SafeAvatar({
  src,
  initial,
  size = "sm",
  radius = "xl",
  color = "green",
}: {
  src?: string | null;
  initial: string;
  size?: "xs" | "sm" | "md" | "lg";
  radius?: string;
  color?: string;
}) {
  // 失敗を src ごとに覚える（アイコンを上げ直したら新しい URL でもう一度読む）
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImg = !!src && failedSrc !== src;
  return (
    <Avatar
      src={showImg ? sizedAvatarSrc(src, size) : undefined}
      radius={radius}
      color={color}
      size={size}
      onError={() => setFailedSrc(src ?? null)}
    >
      {initial
        .charAt(0)
        .toUpperCase()}
    </Avatar>
  );
}


// ---- @mention support ----
interface MentionMember { userId: string; name: string; avatar: string | null }

// highlightMentions / linkifyUserLinks live in lib/timeline-display.ts: the native apps get
// the same decisions from the API (include=display → mentions / user_links), docs/timeline-spec.md.

/** highlightMentions に、本文の @名前 を「会員か聞く」リストに入れることを足したもの。会員の一覧は
 *  全員分は持たない（2026-12-07）ので、分かった人（members）から描き、分かったら描き直す。 */
function highlightKnownMentions(text: string, members: readonly MentionMember[]): string {
  noteMentions(text);
  return highlightMentions(text, members);
}

/** Render a chat message body with @mention tokens highlighted. Tokens that
 *  match a member get a subtle blue tint; the current user's own name (if
 *  mentioned) is emphasised in the brand blue + bold. Plain text is untouched. */
function renderChatBody(
  body: string,
  members: MentionMember[],
  myUserId: string,
  onOpenPost?: (postId: number) => void
): React.ReactNode {
  // 「チャットに引用」で貼られた B-guru 投稿リンク（<origin>/#/post/<id>）は
  // 新しいタブではなくこのページ内でスレッドを開く。修飾キー付きクリックは
  // ブラウザ既定（新しいタブ等）に任せる。
  if (onOpenPost) {
    const origins =
      typeof window !== "undefined" ? [POST_PERMALINK_ORIGIN, window.location.origin] : [POST_PERMALINK_ORIGIN];
    const parts = splitPostLinks(body, origins);
    if (parts.some((p) => p.kind === "post")) {
      return parts.map((p, i) =>
        p.kind === "post" ? (
          <a
            key={`pl${i}`}
            href={`#/post/${p.postId}`}
            onClick={(e) => {
              if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              onOpenPost(p.postId);
            }}
            style={{ color: "var(--mantine-color-anchor)", textDecoration: "underline", wordBreak: "break-all" }}
          >
            {p.text}
          </a>
        ) : (
          <Fragment key={`pt${i}`}>{renderChatBody(p.text, members, myUserId)}</Fragment>
        )
      );
    }
  }
  // http(s) の URL は新しいタブで開くリンクに（@メンションは URL 以外の部分だけで探す）。
  const urlParts = splitChatUrls(body);
  if (urlParts.some((p) => p.url)) {
    return urlParts.map((p, i) =>
      p.url ? (
        <Fragment key={`u${i}`}>
          <a
            href={p.text}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: "var(--mantine-color-anchor)", textDecoration: "underline", overflowWrap: "anywhere" }}
          >
            {p.text}
          </a>
          {/* 📺 YouTube の動画はチャットのみんなと同時に見られる（WATCH_ENABLED の人だけ出る） */}
          {isYoutubeVideoUrl(p.text) && (
            <>
              {" "}
              <WatchTogetherButton url={p.text} compact />
            </>
          )}
        </Fragment>
      ) : (
        <Fragment key={`ut${i}`}>{renderChatBody(p.text, members, myUserId)}</Fragment>
      )
    );
  }
  noteMentions(body); // 会員かまだ分からない @名前 は聞いておく（分かったら描き直す）
  const nameSet = new Set(members.map((m) => normWs(m.name)));
  const myNameSet = new Set(
    members.filter((m) => !!myUserId && m.userId === myUserId).map((m) => normWs(m.name))
  );
  const parts: React.ReactNode[] = [];
  const re = /(@\[[^\]]+\]|@[^\s@\[\]]+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(body))) {
    if (m.index > last) parts.push(body.slice(last, m.index));
    const token = m[0];
    const nm = normWs(token.slice(1).replace(/^\[|\]$/g, ""));
    const isMember = nameSet.has(nm);
    const isMe = myNameSet.has(nm);
    parts.push(
      <span
        key={k++}
        style={{
          background: isMember ? "rgba(31,144,255,0.14)" : undefined,
          color: isMe ? "#1F90FF" : isMember ? "inherit" : undefined,
          fontWeight: isMe ? 700 : undefined,
          borderRadius: 4,
          padding: isMember ? "0 2px" : undefined,
        }}
      >
        {token}
      </span>
    );
    last = m.index + token.length;
  }
  if (last < body.length) parts.push(body.slice(last));
  return parts.length ? parts : body;
}

/** Photos attached to a chat message: one image shows up to ~240px wide,
 *  2–4 images become a grid of small squares. Clicking opens the lightbox. */
function ChatImageGrid({ urls, onOpen }: { urls: string[]; onOpen: (src: string, group: string[]) => void }) {
  if (urls.length === 0) return null;
  const single = urls.length === 1;
  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: single ? "1fr" : "repeat(2, 104px)",
        gap: 4,
        maxWidth: single ? "min(240px, 100%)" : undefined,
      }}
    >
      {urls.map((src) => (
        <UnstyledButton
          key={src}
          onClick={() => onOpen(src, urls)}
          aria-label="写真を拡大"
          style={{ display: "block", borderRadius: 10, overflow: "hidden", lineHeight: 0, background: "var(--bg-subtle)" }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt="写真"
            loading="lazy"
            decoding="async"
            style={
              single
                ? { display: "block", width: "100%", height: "auto", maxHeight: 320, objectFit: "cover" }
                : { display: "block", width: 104, height: 104, objectFit: "cover" }
            }
          />
        </UnstyledButton>
      ))}
    </div>
  );
}

/* ---- Beagle bark sound (SE) ----
 * The center-screen bark also plays a short recorded dog-bark sound effect via
 * Web Audio. An AudioContext is created lazily and resumed on the first user
 * interaction (browsers block audio that starts outside a user gesture), and
 * the /bark.mp3 buffer is preloaded on mount so the first bark plays at once.
 */
let barkCtx: AudioContext | null = null;
let barkBuf: AudioBuffer | null = null;

function ensureBarkCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!barkCtx) {
    const AC: typeof AudioContext | undefined =
      window.AudioContext || (window as any).webkitAudioContext;
    if (!AC) return null;
    barkCtx = new AC();
  }
  if (barkCtx.state === "suspended") barkCtx.resume().catch(() => {});
  return barkCtx;
}

// The mp3 BYTES are prefetched on mount; the AudioContext is only created on
// the first user gesture (or the first bark). Creating it at mount cost ~270ms
// of main-thread time on the measured first load (CPU profile 2026-09-28) and
// raised "AudioContext encountered an error" on machines without an audio
// device — while it could not play anything before a gesture anyway.
let barkBytes: Promise<ArrayBuffer | null> | null = null;
function prefetchBarkBytes(): Promise<ArrayBuffer | null> {
  if (!barkBytes) {
    barkBytes = fetch("/bark.mp3", { cache: "no-store" })
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .catch(() => null);
  }
  return barkBytes;
}

async function loadBarkBuf(): Promise<void> {
  if (barkBuf || typeof window === "undefined") return;
  const ctx = ensureBarkCtx();
  if (!ctx) return;
  try {
    const ab = await prefetchBarkBytes();
    if (!ab || barkBuf) return;
    // decodeAudioData detaches its input; decode a copy so a retry can reuse it.
    barkBuf = await ctx.decodeAudioData(ab.slice(0));
  } catch {
    /* ignore — the bark just stays silent if the sound can't load */
  }
}

function playBark(): void {
  const ctx = ensureBarkCtx();
  if (!ctx) return;
  if (!barkBuf) {
    // Not decoded yet (the AudioContext is now created lazily, so a bark that
    // arrives before any user gesture finds no buffer). Decode, then play this
    // bark — where the browser allows audio without a gesture it used to sound
    // on the very first mention, and still must.
    loadBarkBuf().then(() => {
      if (barkBuf) startBark(ctx, barkBuf);
    });
    return;
  }
  startBark(ctx, barkBuf);
}

function startBark(ctx: AudioContext, buf: AudioBuffer): void {
  try {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const gain = ctx.createGain();
    gain.gain.value = 0.8;
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start();
  } catch {
    /* ignore */
  }
}

/** Highlight search keyword in rendered HTML by wrapping matches in <mark>.
 *  Escapes regex special chars in the keyword. Only operates outside HTML tags
 *  (between > and <) to avoid corrupting attributes. */
function highlightSearchTerm(html: string, keyword: string): string {
  const kw = keyword.trim();
  if (!kw) return html;
  const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(${escaped})`, "gi");
  // Split by HTML tags so we only highlight text content, not attributes.
  return html.replace(/(>)([^<]+)(<)/g, (_match, openTag, text, closeTag) => {
    return openTag + text.replace(re, '<mark style="background:var(--mark-bg);color:inherit;padding:0 2px;border-radius:2px">$1</mark>') + closeTag;
  });
}

/** Textarea with @mention autocomplete. Shows a suggestion popover when the
 *  user types @ followed by characters. Selecting a member inserts @name. */
// Audio attachment validation (client-side pre-check). Kept in ONE place so the
// composer and the edit modal can't drift apart. The server's ALLOWED_AUDIO /
// AUDIO_EXTS in src/app/api/upload/route.ts stays authoritative — this only
// avoids a pointless round-trip for obviously-wrong files.
const AUDIO_EXTS = [".mp3", ".m4a", ".aac", ".wav", ".ogg", ".oga", ".opus", ".webm", ".flac"];
const AUDIO_MIME = [
  "audio/mpeg",
  "audio/mp4",
  "audio/x-m4a",
  "audio/aac",
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/ogg",
  "audio/webm",
  "audio/flac",
  "audio/x-flac",
];
/** True when the file looks like an audio file we accept. Falls back to the
 *  extension when the browser reports no/unknown MIME type (.m4a, .flac). */
function isAudioFile(f: File): boolean {
  if (AUDIO_MIME.includes(f.type)) return true;
  const ext = (f.name.match(/\.[^.]+$/) || [""])[0].toLowerCase();
  return AUDIO_EXTS.includes(ext);
}

// Copy-paste image support. Extracts image file(s) from a paste event and
// returns them as a FileList (built via DataTransfer so it matches
// uploadImages' signature). Returns null when there is no image in the
// clipboard, letting the browser's normal text paste proceed untouched.
function imagesFromPaste(e: React.ClipboardEvent): FileList | null {
  const items = e.clipboardData?.items;
  if (!items || items.length === 0) return null;
  const files: File[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const f = item.getAsFile();
      if (f) files.push(f);
    }
  }
  if (files.length === 0) return null;
  const dt = new DataTransfer();
  files.forEach((f) => dt.items.add(f));
  return dt.files;
}

/** ドラッグ＆ドロップの画像（ドリキン 2026-11-08「貼り付けられる場所ではドラッグ＆ドロップでも」）。
 *  画像が 1 枚も無ければ null（ふつうのテキストのドロップはそのまま）。 */
function imagesFromDrop(e: React.DragEvent): FileList | null {
  const files = Array.from(e.dataTransfer?.files ?? []).filter((f) => f.type.startsWith("image/"));
  if (files.length === 0) return null;
  const dt = new DataTransfer();
  files.forEach((f) => dt.items.add(f));
  return dt.files;
}
const dragHasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/** The chat composer's textarea with its own state (see chatDraftRef in Home):
 *  a keystroke re-renders only this, not Home and the timeline. */
function ChatDraftInput({
  draftRef,
  sinkRef,
  onHasText,
  ...rest
}: {
  draftRef: React.MutableRefObject<string>;
  sinkRef: React.MutableRefObject<((v: string) => void) | null>;
  onHasText: (v: boolean) => void;
} & Omit<React.ComponentProps<typeof MentionTextarea>, "value" | "onChange">) {
  // Read once to seed the state (the draft kept while the chat was closed).
  // eslint-disable-next-line react-hooks/refs
  const [text, setText] = useState(() => draftRef.current);
  useEffect(() => {
    sinkRef.current = setText;
    // Pick up a write that happened between the first render and this effect.
    setText(draftRef.current);
    return () => {
      if (sinkRef.current === setText) sinkRef.current = null;
    };
  }, [draftRef, sinkRef]);
  const onChange = useCallback(
    (v: string) => {
      draftRef.current = v;
      setText(v);
      onHasText(v.trim() !== "");
    },
    [draftRef, onHasText]
  );
  return <MentionTextarea {...rest} value={text} onChange={onChange} />;
}

function MentionTextarea({
  value, onChange, onKeyDown, onSend, onCancel, onPaste, placeholder, autosize, minRows, maxRows, mb,
  maxLength, label, description, autoFocus, ariaLabel, suggestUp, wrapperStyle,
  initialMention, inputRef, onDropImages,
}: {
  value: string;
  onChange: (v: string) => void;
  /** Send (or save, when editing). Enables the Enter/newline rule of
   *  docs/composer-keys.md for this textarea. */
  onSend?: () => void;
  /** Cancel an edit (Esc). Pass only for an edit box. */
  onCancel?: () => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste?: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  placeholder?: string | readonly string[];
  autosize?: boolean;
  minRows?: number;
  maxRows?: number;
  mb?: string | number;
  maxLength?: number;
  label?: string;
  description?: React.ReactNode;
  autoFocus?: boolean;
  ariaLabel?: string;
  /** Render the suggestion popover above the input (for compact widgets like
   *  the chat composer where opening downward would be clipped). */
  suggestUp?: boolean;
  /** Extra style on the outer wrapper (e.g. flex:1 inside a Group). */
  wrapperStyle?: React.CSSProperties;
  /** Forward the inner <textarea> DOM node so a parent can focus/refocus it
   *  (e.g. keep the mobile soft keyboard open after sending a chat message). */
  inputRef?: React.MutableRefObject<HTMLTextAreaElement | null>;
  /** When non-null, pre-open the @-suggestion for this member name and focus
   *  the textarea (used when the user clicks an online member in the chat
   *  widget so they can immediately mention that person). */
  initialMention?: string | null;
  /** 画像のドラッグ＆ドロップで添付（貼り付けと同じ先へ）。渡したときだけ受け付ける。 */
  onDropImages?: (files: FileList) => void;
}) {
  const [dragOver, setDragOver] = useState(false);
  const dropProps = onDropImages
    ? {
        onDragOver: (e: React.DragEvent<HTMLDivElement>) => {
          if (!dragHasFiles(e)) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "copy";
          if (!dragOver) setDragOver(true);
        },
        onDragLeave: (e: React.DragEvent<HTMLDivElement>) => {
          const next = e.relatedTarget as Node | null;
          if (!next || !e.currentTarget.contains(next)) setDragOver(false);
        },
        onDrop: (e: React.DragEvent<HTMLDivElement>) => {
          if (!dragHasFiles(e)) return;
          e.preventDefault();
          e.stopPropagation();
          setDragOver(false);
          const files = imagesFromDrop(e);
          if (files) onDropImages(files);
        },
      }
    : {};
  const [query, setQuery] = useState<string | null>(null);
  const [suggestIndex, setSuggestIndex] = useState(0);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  // 会員は全員の一覧を持たず、打った名前でサーバに聞く（lib/member-search-client.ts・2026-12-07）。
  // 「@」だけのうちは、本文に出てきて会員だと分かった人から出す（全員は出さない）。
  const mentionQuery = query === null ? null : query.replace(/^\[/, "");
  const searched = useMemberSearch(mentionQuery);
  const knownMembers = useKnownMembers();
  const members: MentionMember[] = mentionQuery && memberKey(mentionQuery) ? searched.members : knownMembers;

  // When a caller pre-fills a mention (e.g. clicking an online member in the
  // chat widget), open the suggestion dropdown for that person and focus the
  // input with the caret at the end — the user can immediately hit Enter/Tab
  // to insert the mention, or keep typing to filter.
  const seededRef = useRef(false);
  useEffect(() => {
    if (!initialMention) return;
    seededRef.current = true;
    setQuery(initialMention.replace(/^\[/, ""));
    setSuggestIndex(0);
    const ta = taRef.current;
    if (ta) {
      ta.focus();
      const p = ta.value.length;
      ta.setSelectionRange(p, p);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialMention]);

  // Detect the active @mention token. `before` is the text up to the caret;
  // `detect` extracts the last `@...` token that reaches the end of the text.
  const detect = (text: string): string | null => {
    const m = text.match(/@(\[?[^\s@\[\]]*)$/);
    return m ? m[1] : null;
  };

  // Update the mention query from the current textarea content. Prefer the
  // caret-based trigger (lets suggestions open while editing mid-text), but
  // fall back to the whole value's last @token — IME composition (Japanese
  // etc.) makes the caret position unreliable, so `@柳家` filters correctly
  // even right after the user commits 2-byte text.
  const updateQuery = (v: string) => {
    const ta = taRef.current;
    const pos = ta?.selectionStart ?? v.length;
    const before = v.slice(0, pos);
    setQuery(detect(before) ?? detect(v));
    setSuggestIndex(0);
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const v = e.currentTarget.value;
    onChange(v);
    updateQuery(v);
  };

  // Name matching is normalized so white-space never blocks an @-candidate:
  // spaces and full-width spaces are stripped from both the query and each
  // member name before comparing. A Japanese/2-byte name registered with a
  // space (e.g. 「柳家 三之助」) therefore matches whether the user types
  // `@柳家`, `@柳家三之助`, or `@柳家三`.
  // （サーバも同じ決まりで探す — lib/members.ts matchMembers。ここは答えを待つ間に前の答えを絞るため。）
  const filtered =
    mentionQuery !== null
      ? members
          .filter((m) => memberKey(m.name).includes(memberKey(mentionQuery)))
          .slice(0, 6)
      : [];

  const insertMention = (member: MentionMember) => {
    const ta = taRef.current;
    if (!ta) return;
    const v = ta.value;
    const pos = ta.selectionStart;
    const before = v.slice(0, pos);
    const after = v.slice(pos);
    const mentionText = member.name.includes(" ") ? `@[${member.name}] ` : `@${member.name} `;
    const replaced = before.replace(/@([^\s@\[\]]*)$/, mentionText);
    const newVal = replaced + after;
    onChange(newVal);
    setQuery(null);
    requestAnimationFrame(() => {
      ta.focus();
      const cursorPos = replaced.length;
      ta.setSelectionRange(cursorPos, cursorPos);
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const mentionOpen = query !== null && filtered.length > 0;
    // Arrow/Tab navigate the @-list — but never during IME composition
    // (Japanese etc.), where the IME owns those keys.
    const native = e.nativeEvent as KeyboardEvent;
    const composing = !!native?.isComposing || e.keyCode === 229;
    if (mentionOpen && !composing) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSuggestIndex(i => (i + 1) % filtered.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSuggestIndex(i => (i - 1 + filtered.length) % filtered.length);
        return;
      }
      if (e.key === "Tab" && !e.shiftKey) {
        e.preventDefault();
        insertMention(filtered[suggestIndex]);
        return;
      }
    }
    // Enter / Esc follow the one rule in docs/composer-keys.md
    // (@/lib/composer-keys): physical keyboard → Enter sends (or picks the
    // @-candidate), ⇧Enter newline; on-screen keyboard → Enter is a newline.
    if (onSend) {
      const done = handleComposerKeyDown(e, {
        onSend,
        onCancel,
        mentionOpen,
        onPickMention: () => insertMention(filtered[suggestIndex]),
        onCloseMention: () => setQuery(null),
      });
      if (done !== "none") return;
    } else if (mentionOpen && !composing && e.key === "Escape") {
      setQuery(null);
      return;
    }
    onKeyDown?.(e);
  };

  return (
    <div
      {...dropProps}
      style={{
        position: "relative",
        ...(dragOver ? { outline: "2px dashed var(--mantine-color-green-6, #2f9e44)", outlineOffset: 2, borderRadius: 8 } : {}),
        ...(wrapperStyle ? wrapperStyle : {}),
      }}
    >
      {dragOver && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 2,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
            borderRadius: 8,
            background: "rgba(47, 158, 68, 0.10)",
            color: "var(--mantine-color-green-8, #2b8a3e)",
            fontSize: "0.85rem",
            fontWeight: 600,
          }}
        >
          ここにドロップして画像を添付
        </div>
      )}
      <FitTextarea
        ref={(node: HTMLTextAreaElement | null) => {
          taRef.current = node;
          if (inputRef) inputRef.current = node;
        }}
        value={value}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onPaste={onPaste}
        onCompositionEnd={() => {
          // After IME commits 2-byte text (Japanese etc.), re-detect the
          // mention query from the real value — onChange may not have delivered
          // the composing text, which left the suggestion list unfiltered.
          const ta = taRef.current;
          if (ta) updateQuery(ta.value);
        }}
        aria-label={ariaLabel}
        placeholder={placeholder}
        autosize={autosize}
        minRows={minRows}
        maxRows={maxRows}
        mb={mb}
        maxLength={maxLength}
        label={label}
        description={description}
        autoFocus={autoFocus}
      />
      {query !== null && filtered.length > 0 && (
        <div
          style={{
            position: "absolute",
            zIndex: 1000,
            left: 0,
            right: 0,
            top: suggestUp ? undefined : "100%",
            bottom: suggestUp ? "calc(100% + 4px)" : undefined,
            background: "var(--bg-surface)",
            border: "1px solid var(--border-default)",
            borderRadius: 8,
            boxShadow: "0 4px 12px rgba(0,0,0,0.1)",
            maxHeight: 220,
            overflowY: "auto",
          }}
        >
          {filtered.map((m, i) => (
            <div
              key={m.userId}
              onClick={() => insertMention(m)}
              style={{
                padding: "6px 10px",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                gap: 8,
                background: i === suggestIndex ? "var(--bg-suggest-active)" : "var(--bg-surface)",
              }}
              onMouseEnter={() => setSuggestIndex(i)}
            >
              <SafeAvatar src={m.avatar} initial={m.name} size="xs" />
              <Text size="sm" c="inherit">{m.name}</Text>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Live countdown of a pinned post's remaining 24h window. Ticks every second.
 *  Shows "あと 23:59:59" style until expiry, then renders nothing (the post
 *  will drop out of the pinned section on the next feed reload). */
function PinCountdown({ pinnedAt }: { pinnedAt: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const expiry = new Date(pinnedAt).getTime() + 24 * 60 * 60 * 1000;
  const remainMs = expiry - now;
  if (remainMs <= 0) return null;

  const totalSec = Math.floor(remainMs / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");

  return (
    <Text size="xs" c="green.7" fw={600} style={{ fontVariantNumeric: "tabular-nums" }}>
      残り {pad(h)}:{pad(m)}:{pad(s)}
    </Text>
  );
}

/** Live countdown to a poll's closing time. Ticks every second.
 *  Shows "あと hh:mm:ss" style until expiry, then "終了". Used in the
 *  right-sidebar poll widget (compact) where a real timer is wanted. */
function PollCountdown({ endsAt }: { endsAt: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const remainMs = new Date(endsAt).getTime() - now;
  if (remainMs <= 0) return <Text size="xs" c="dimmed">終了</Text>;

  const totalSec = Math.floor(remainMs / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");

  return (
    <Text size="xs" c="green.7" fw={600} style={{ fontVariantNumeric: "tabular-nums" }}>
      残り {pad(h)}:{pad(m)}:{pad(s)}
    </Text>
  );
}

/* Shared post card used both in the timeline feed and the thread view.
 * Holds the single implementation of like/reply/edit/delete/image/URL so we
 * never duplicate post UI between the timeline and thread views. */
// =====================================================================
// Auto read/unread (per-card, client-side)
// ---------------------------------------------------------------------
// A card is "unread" (subtly highlighted) when this browser has not yet
// marked it "read". Read state is persisted per browser/user in
// localStorage and judged per individual card (each root card AND each
// reply has its own id — not per group), and survives reloads via the
// persisted read-set. Any unread card that stays in the viewport for
// AUTO_READ_DWELL_MS is automatically marked read (highlight removed).
//
// Implementation is self-contained: every PostCard subscribes to the same
// module store via useSyncExternalStore, and a single shared
// IntersectionObserver watches every [data-unread-id] card so dwell-based
// auto-read works everywhere the card is rendered (feed + thread view).
// =====================================================================
const BGURU_READ_KEY = "bguru_read_posts_v2";
const BGURU_UNREAD_ON_KEY = "bguru_auto_unread_v1";
const BGURU_FONT_SIZE_KEY = "bguru_font_size_v1";

/** 右サイドバーのトレンド・ピン留め・ホットトピック。2026-11-08 オーナー「一旦非表示でいいかもしれません」で隠す（戻すときは true）。 */
const SHOW_RIGHT_EXTRAS = false;

/** 文字サイズ設定。iOS PWA で文字が小さく感じる問題への対策。 */
type FontSize = "sm" | "md" | "lg" | "xl";
const FONT_SIZE_OPTIONS: { value: FontSize; label: string }[] = [
  { value: "sm", label: "小" },
  { value: "md", label: "中" },
  { value: "lg", label: "大" },
  { value: "xl", label: "特大" },
];
const FONT_SIZE_VALUES: FontSize[] = ["sm", "md", "lg", "xl"];

/** localStorage から読み出し（不正値は "md" にフォールバック）。 */
function readStoredFontSize(): FontSize {
  if (typeof window === "undefined") return "md";
  try {
    const raw = localStorage.getItem(BGURU_FONT_SIZE_KEY);
    return FONT_SIZE_VALUES.includes(raw as FontSize) ? (raw as FontSize) : "md";
  } catch {
    return "md";
  }
}

/** html の data-font-size を更新する（globals.css が font-size を切り替える）。 */
function applyFontSize(size: FontSize) {
  if (typeof document === "undefined") return;
  document.documentElement.setAttribute("data-font-size", size);
}
const AUTO_READ_DWELL_MS = 1000;

type ReadStore = { enabled: boolean; read: Set<number> };

function loadReadStore(): ReadStore {
  const fallback: ReadStore = { enabled: true, read: new Set<number>() };
  try {
    // Auto-unread highlight on/off (default ON, persisted).
    let enabled = true;
    try {
      const en = localStorage.getItem(BGURU_UNREAD_ON_KEY);
      if (en !== null) enabled = en === "1";
    } catch {}
    const raw = localStorage.getItem(BGURU_READ_KEY);
    if (!raw) return { enabled, read: new Set<number>() };
    const d = JSON.parse(raw);
    const read = new Set<number>(
      Array.isArray(d.read) ? d.read.filter((n: unknown) => typeof n === "number") : []
    );
    return { enabled, read };
  } catch {
    return fallback;
  }
}

let readStore: ReadStore = loadReadStore();
const readListeners = new Set<() => void>();

// =====================================================================
// ★ 既読のサーバー同期（tochi 2026-09-27「PCとスマホの両方でみた場合に、
//   未読管理を共通管理にしたい」）
//
//   設計: localStorage は**同期ファーストペイントのキャッシュ**として残し、
//   PostgreSQL を権威とする。初回ペイントは現行と完全に同一（同期読み）で、
//   サーバーの値は到着後に差分適用する。これで往復は増えず、振る舞いも変わらない。
//
//   ★ 新規 GET エンドポイントは作らない。既存の /api/posts 応答に readIds を
//     同梱する（listPosts は既に viewerEmail を受け取っている）。往復ゼロ増。
// =====================================================================

/** サーバーへ送る未送信の既読 ID。デバウンスしてまとめて送る。 */
const pendingReadIds = new Set<number>();
let readFlushTimer: ReturnType<typeof setTimeout> | null = null;
/** 送信中のフラッシュがあるか（多重送信を防ぐ）。 */
let readFlushInFlight = false;

/**
 * 送信間隔。
 *
 * ★ 自動既読は「スクロールするだけで」発火する。1 件ずつ送るとスクロールだけで
 *   毎秒数十リクエストになる。実測: DB プールは max: 10、pm2 は fork_mode
 *   （単一プロセス）なので、まとめて送らないとサイト全体が無応答になる。
 */
const READ_FLUSH_DEBOUNCE_MS = 5000;

/** サーバーへ既読を送る。失敗したらキューに戻す（既読を失わない）。 */
async function flushReadIds(useBeacon = false): Promise<void> {
  if (readFlushInFlight) return;
  if (pendingReadIds.size === 0) return;
  const ids = [...pendingReadIds];
  const payload = buildReadPayload(ids);
  if (!payload) {
    pendingReadIds.clear();
    return;
  }
  // 送信済みとして先にキューから外す。失敗したら戻す。
  for (const id of payload.ids) pendingReadIds.delete(id);

  // ★ ページ離脱時は sendBeacon。fetch だと離脱でキャンセルされる。
  if (useBeacon && typeof navigator !== "undefined" && navigator.sendBeacon) {
    try {
      const blob = new Blob([JSON.stringify(payload)], { type: "application/json" });
      navigator.sendBeacon("/api/posts/read", blob);
      return;
    } catch {
      // フォールバックして fetch を試す
    }
  }

  readFlushInFlight = true;
  try {
    const res = await fetch("/api/posts/read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
    });
    if (!res.ok) {
      // ★ 401（セッション切れ）でも 500 でも、既読は失わない。
      //   キューに戻して次回に再送する。localStorage には既に入っているので
      //   この端末では既読のまま。サーバー同期だけが遅れる。
      for (const id of payload.ids) pendingReadIds.add(id);
    }
  } catch {
    for (const id of payload.ids) pendingReadIds.add(id);
  } finally {
    readFlushInFlight = false;
  }
}

function scheduleReadFlush() {
  if (readFlushTimer !== null) return;
  readFlushTimer = setTimeout(() => {
    readFlushTimer = null;
    void flushReadIds();
  }, READ_FLUSH_DEBOUNCE_MS);
}

/**
 * サーバーの既読を取得してローカルと統合する（移行 + 差分適用）。
 *
 * ★★ 順序が本質: **GET → ローカルと和集合 → サーバーに無い分を POST**。
 *   逆順にすると既読が消える。統合は必ず和集合で、どちらの既読も失わない。
 *
 * 移行は初回 1 回だけ。フラグで二重実行を防ぐ。
 */
const READ_MIGRATED_KEY = "bguru_read_migrated_v1";
async function syncReadFromServer(serverIds: number[]): Promise<void> {
  const { merged, toPost } = mergeReadState(readStore.read, serverIds);
  // サーバーに無いローカル分を送る（移行）。初回だけフラグを立てる。
  let migrated = false;
  try {
    migrated = localStorage.getItem(READ_MIGRATED_KEY) === "1";
  } catch {}
  if (!migrated && toPost.length > 0) {
    for (const id of toPost) pendingReadIds.add(id);
    scheduleReadFlush();
    try {
      localStorage.setItem(READ_MIGRATED_KEY, "1");
    } catch {}
  }
  // 和集合をローカルに反映（サーバー分を追加。既読は減らさない）。
  if (merged.size !== readStore.read.size) {
    const before = readStore.read;
    readStore = { ...readStore, read: merged };
    persistReadStore();
    readListeners.forEach((l) => l());
    // もう出ているカードにも知らせる（前は、リアクションが届くたびの全カードの描き直しに頼っていた）
    for (const id of merged) if (!before.has(id)) notifyReadId(id);
  }
}

/** フィード応答に同梱された readIds を適用する。 */
export function applyServerReadIds(ids: unknown): void {
  const clean = normalizeReadIds(ids);
  if (clean.length === 0) return;
  void syncReadFromServer(clean);
}

function persistReadStore() {
  try {
    localStorage.setItem(BGURU_READ_KEY, JSON.stringify({ read: [...readStore.read] }));
    localStorage.setItem(BGURU_UNREAD_ON_KEY, readStore.enabled ? "1" : "0");
  } catch {}
}
function subscribeRead(l: () => void) {
  readListeners.add(l);
  return () => {
    readListeners.delete(l);
  };
}
function isReadId(id: number) {
  return readStore.read.has(id);
}

// =====================================================================
// ★ カード単位の購読（パフォーマンス改善の本命）
//
//   現行は PostCard が1枚ごとに `useSyncExternalStore(subscribeRead, ...)` を
//   呼んでいた。readStore は markReadId のたびに identity が変わるので、
//   **既読1件につきマウント済みの全カードが再レンダリングされる**。
//
//   本番実測: 描画カード 112枚（うち未読95枚）。jump-to-post は最大 4,000
//   ルートまで遡ってマウントするので、深く遡った状態では 4,000枚が全部
//   再レンダリングされる。これが現行の支配的コスト。
//
//   ★ id ごとに購読を分けると、既読1件につき**そのカード1枚**しか
//     再レンダリングしない。112分の1 になる。
//
//   ★ 振る舞いは変えない。ハイライトの見た目・タイミング・粒度は同一。
// =====================================================================

/** id ごとのリスナー。既読になった id のカードだけを起こす。 */
const readIdListeners = new Map<number, Set<() => void>>();

function subscribeReadId(id: number, l: () => void) {
  let set = readIdListeners.get(id);
  if (!set) {
    set = new Set();
    readIdListeners.set(id, set);
  }
  set.add(l);
  return () => {
    const s = readIdListeners.get(id);
    if (!s) return;
    s.delete(l);
    if (s.size === 0) readIdListeners.delete(id);
  };
}

/** その id が既読かどうかだけを購読する。boolean を返すので参照が安定する。 */
function useIsRead(id: number): boolean {
  return useSyncExternalStore(
    useCallback((l: () => void) => subscribeReadId(id, l), [id]),
    () => readStore.read.has(id),
    () => false
  );
}

/** 自動既読の ON/OFF だけを購読する（カードごとに readStore 全体を購読しない）。 */
function useUnreadEnabled(): boolean {
  return useSyncExternalStore(
    subscribeRead,
    () => readStore.enabled,
    () => true
  );
}

/** 既読になった id のカードだけを起こす。 */
function notifyReadId(id: number) {
  const s = readIdListeners.get(id);
  if (s) s.forEach((l) => l());
}

/**
 * 既読キャッシュを消す（ログアウト時）。
 *
 * ★ 共用端末で A がログアウト → B がログインしたとき、A の既読 Set が
 *   B の初回 GET に和集合として POST され、B のアカウントに A の既読が
 *   恒久保存される。localStorage だけの時代は B のブラウザに見えるだけだったが、
 *   サーバー化で新たに生じるデグレ。ログアウトで必ず消す。
 */
function clearReadCache() {
  readStore = { enabled: readStore.enabled, read: new Set<number>() };
  pendingReadIds.clear();
  try {
    localStorage.removeItem(BGURU_READ_KEY);
    localStorage.removeItem(READ_MIGRATED_KEY);
  } catch {}
  readListeners.forEach((l) => l());
  // カード単位の購読も全部起こす（全カードが未読に戻る）
  readIdListeners.forEach((s) => s.forEach((l) => l()));
}
function setUnreadEnabled(v: boolean) {
  if (readStore.enabled === v) return;
  readStore = { ...readStore, enabled: v };
  persistReadStore();
  readListeners.forEach((l) => l());
}
function markReadId(id: number) {
  if (readStore.read.has(id)) return;
  readStore = { ...readStore, read: new Set(readStore.read).add(id) };
  persistReadStore();
  // ★ 全カードを起こすのではなく、この id のカードだけを起こす。
  //   実測: 112枚 → 1枚。振る舞いは同じ（このカードのハイライトが消える）。
  notifyReadId(id);
  // サーバーへはデバウンスしてまとめて送る（楽観更新。UI は待たない）。
  pendingReadIds.add(id);
  scheduleReadFlush();
}

// ★ ページ離脱時に未送信分を確実に送る。fetch は離脱でキャンセルされるので
//   sendBeacon を使う。visibilitychange は iOS Safari でも発火する。
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushReadIds(true);
  });
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => void flushReadIds(true));
}

// Shared IntersectionObserver: a single observer tracks every unread card and
// marks it read once it stays in the viewport for AUTO_READ_DWELL_MS.
let readObserver: IntersectionObserver | null = null;
const readDwellTimers = new Map<number, ReturnType<typeof setTimeout>>();
function readIdOf(el: Element) {
  const n = Number(el.getAttribute("data-unread-id"));
  // ★ int32 の上限も見る。楽観投稿の tempId = Date.now()（13 桁）を observe すると
  //   markPostsRead が 22003 で失敗し続ける（実測 119 件）。上限は read-state.ts の
  //   PG_INT_MAX を正本として共有する。
  return Number.isFinite(n) && n > 0 && n <= PG_INT_MAX ? n : null;
}
function ensureReadObserver() {
  if (readObserver || typeof IntersectionObserver === "undefined") return;
  readObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const id = readIdOf(entry.target);
        if (id === null) continue;
        if (entry.isIntersecting) {
          if (isReadId(id) || readDwellTimers.has(id)) continue;
          readDwellTimers.set(
            id,
            setTimeout(() => {
              readDwellTimers.delete(id);
              markReadId(id);
            }, AUTO_READ_DWELL_MS)
          );
        } else {
          const t = readDwellTimers.get(id);
          if (t) {
            clearTimeout(t);
            readDwellTimers.delete(id);
          }
        }
      }
    },
    { threshold: 0.25 }
  );
}
function observeUnreadCard(el: HTMLElement | null) {
  ensureReadObserver();
  if (!el || !readObserver) return;
  if (!readStore.enabled) return;
  const id = readIdOf(el);
  if (id === null || isReadId(id)) return;
  readObserver.observe(el);
}

// ---- Header logo "NEW" badge (drikin 2026-08) ----
// Shows ONLY the live pending counter: the number of new posts/comments that
// streamed in via SSE since the page loaded (or since the logo was last tapped).
// It does NOT count the already-loaded timeline's unread items — those are
// handled by the per-post auto-read/unread markers on the cards themselves.
// Tapping the logo clears it.
let pendingNew = 0;
const pendingListeners = new Set<() => void>();
const pendingServerSnapshot = 0;
function subscribePending(l: () => void) {
  pendingListeners.add(l);
  return () => {
    pendingListeners.delete(l);
  };
}
function getPendingSnap() {
  return pendingNew;
}
function bumpPendingNew(n = 1) {
  if (!(n > 0)) return;
  pendingNew += n;
  pendingListeners.forEach((l) => l());
}
function clearPendingNew() {
  if (pendingNew === 0) return;
  pendingNew = 0;
  pendingListeners.forEach((l) => l());
}

// ---- Tab favicon badge (drikin 2026-08) ----
// Shows a red count badge in the browser tab's favicon whenever there is
// attention to draw: unread new posts/comments streamed in via SSE
// (pendingNew) OR unread chat messages / @mentions (favChatUnread). It lives
// NEXT to the on-page beagle logo NEW badge (FeedNewBadge) and the OS Web Push,
// so the tab itself also signals arrivals while the page is open. The favicon
// reverts to the plain beagle logo when both counters are clear.
let favChatUnread = 0;
// Unread notifications (replies / likes for me) — only on the app-icon badge.
let favNotifUnread = 0;

// ---- App icon badge (Badging API, drikin 2026-10-15) ----
// For the installed web app (Safari / Chrome "Add to Dock", iPhone home
// screen): the same attention count as the tab favicon plus unread
// notifications, shown on the Dock / home-screen icon. Browsers without the
// API (or a plain tab) simply ignore it.
function updateAppBadge(count: number) {
  const nav = navigator as Navigator & {
    setAppBadge?: (n?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  try {
    if (count > 0) void nav.setAppBadge?.(count)?.catch(() => {});
    else void nav.clearAppBadge?.()?.catch(() => {});
  } catch {
    /* unsupported */
  }
}

function refreshTabFavicon() {
  const total = getPendingSnap() + favChatUnread;
  updateAppBadge(total + favNotifUnread);
  const img = document.createElement("img");
  img.src = "/icon-192.png";
  img.onload = () => {
    const S = 64;
    const c = document.createElement("canvas");
    c.width = S;
    c.height = S;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(img, 0, 0, S, S);
    if (total > 0) {
      const label = total > 99 ? "99+" : String(total);
      const r = 19;
      const cx = S - r;
      const cy = r;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = "#e03131";
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.font = "bold 17px -apple-system, Segoe UI, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, cx, cy + 0.5);
    }
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"][data-bguru-favicon="1"]');
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      link.type = "image/png";
      link.sizes = "64x64";
      link.setAttribute("data-bguru-favicon", "1");
      document.head.appendChild(link);
    }
    try {
      link.href = c.toDataURL("image/png");
    } catch {
      /* canvas might be tainted only if the icon were cross-origin — it isn't */
    }
  };
}

function FeedNewBadge() {
  const pending = useSyncExternalStore(subscribePending, getPendingSnap, () => pendingServerSnapshot);
  if (pending <= 0) return null;
  const label = pending > 99 ? "99+" : String(pending);
  return (
    <span
      aria-label={`新着${pending}件`}
      style={{
        position: "absolute",
        top: -5,
        right: -7,
        minWidth: 16,
        height: 16,
        padding: "0 4px",
        background: "#fa5252",
        color: "#fff",
        borderRadius: 999,
        fontSize: "0.625rem",
        fontWeight: 700,
        lineHeight: "16px",
        textAlign: "center",
        boxShadow: "0 0 0 2px var(--bg-surface)",
        zIndex: 5,
      }}
    >
      {label}
    </span>
  );
}

/** 締切までの残り時間の表示文字列 */
function pollTimeLeft(endsAt: string): string {
  const diff = new Date(endsAt).getTime() - Date.now();
  if (!(diff > 0)) return "終了";
  const m = Math.floor(diff / 60000);
  if (m < 60) return `あと${m}分`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  const d = Math.floor(h / 24);
  if (d > 0) return `あと${d}日${h % 24}時間`;
  return mm > 0 ? `あと${h}時間${mm}分` : `あと${h}時間`;
}

/** 投稿アンケート（投票）カード。回答/変更・統計・お題編集を表示。
 *  - 締切前: クリックで投票（投票済みなら別選択肢へ変更＝同じ1票）
 *  - 締切後: 全員統計のみ（disabled）
 *  - poll.editable（投稿者 & 投稿後1時間以内）→ お題編集ボタン
 * compact は右SBウィジェット用（残り時間表示を省く）。 */
function PollCard({
  poll,
  onVote,
  onEdit,
  votersOf,
  compact = false,
}: {
  poll: PostPoll;
  onVote: (optionId: number) => void;
  onEdit?: () => void;
  /** 自分の投稿の投票: その投稿の id（「投票した人」を出す。見られるのは投稿者だけ）。 */
  votersOf?: number;
  compact?: boolean;
}) {
  const closed = poll.closed;
  const [votersOpen, setVotersOpen] = useState(false);
  // 「あと○分」を進める（前は、一覧の全カードが描き直されるついでに進んでいた）
  const [, setMinute] = useState(0);
  useEffect(() => {
    if (compact || closed) return;
    const t = window.setInterval(() => setMinute((n) => n + 1), 60_000);
    return () => window.clearInterval(t);
  }, [compact, closed]);
  return (
    <Box
      mt={10}
      style={{
        background: "var(--bg-subtle)",
        borderRadius: 12,
        padding: 12,
        border: "1px solid var(--border-light)",
      }}
    >
      <Group justify="space-between" align="center" mb={4} wrap="nowrap">
        {compact ? (
          <Text fw={700} size="sm" style={{ flex: 1, minWidth: 0 }}>
            {poll.question}
          </Text>
        ) : (
          <Text size="xs" fw={700} c="dimmed" style={{ flex: 1, minWidth: 0 }}>
            📊 投票（{poll.totalVotes}票）
          </Text>
        )}
        {onEdit && poll.editable && (
          <ActionIcon size="sm" variant="subtle" color="gray" onClick={(e) => { e.stopPropagation(); onEdit?.(); }} aria-label="回答を編集" title="回答を編集">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
            </svg>
          </ActionIcon>
        )}
      </Group>

      <Stack gap={6}>
        {poll.options.map((o) => {
          const isMine = poll.myVote === o.id;
          return (
            <UnstyledButton
              key={o.id}
              disabled={closed}
              onClick={(e) => { e.stopPropagation(); onVote(o.id); }}
              aria-label={closed ? "投票が終了しました" : isMine ? "投票済み" : "投票する"}
              style={{
                position: "relative",
                overflow: "hidden",
                width: "100%",
                padding: "8px 10px",
                borderRadius: 8,
                background: "var(--bg-surface)",
                border: isMine ? "2px solid #94d82d" : "1px solid var(--border-default)",
                textAlign: "left",
                cursor: closed ? "default" : "pointer",
                opacity: closed ? 0.75 : 1,
              }}
            >
              {poll.totalVotes > 0 && (
                <div
                  style={{
                    position: "absolute",
                    inset: 0,
                    width: `${o.pct}%`,
                    background: "rgba(74,222,128,0.18)",
                    pointerEvents: "none",
                  }}
                />
              )}
              <Group justify="space-between" wrap="nowrap" style={{ position: "relative" }}>
                <Text size="sm" fw={isMine ? 700 : 500} c="inherit">
                  {o.label}
                </Text>
                <Group gap={6} wrap="nowrap">
                  {isMine && !closed && (
                    <Badge size="xs" color="green" variant="light">
                      あなたの投票
                    </Badge>
                  )}
                  {poll.totalVotes > 0 && (
                    <Text size="xs" c="dimmed">
                      {o.votes}票 ({o.pct}%)
                    </Text>
                  )}
                </Group>
              </Group>
            </UnstyledButton>
          );
        })}
      </Stack>

      <Group justify="space-between" mt={8} wrap="nowrap">
        <Text size="xs" c="dimmed">
          {closed
            ? "締め切りました"
            : poll.totalVotes > 0
              ? `${poll.totalVotes}人が投票`
              : "まだ投票はありません"}
          {" · "}全{poll.totalVotes}票
          {votersOf != null && poll.totalVotes > 0 && (
            <>
              {" · "}
              <Text
                component="button"
                type="button"
                size="xs"
                c="green.7"
                fw={600}
                onClick={(e: React.MouseEvent) => { e.stopPropagation(); setVotersOpen(true); }}
                style={{ background: "none", border: "none", padding: 0, cursor: "pointer" }}
              >
                投票した人
              </Text>
            </>
          )}
        </Text>
        {compact ? (
          <PollCountdown endsAt={poll.endsAt} />
        ) : (
          <Text size="xs" c="dimmed">{closed ? "終了" : pollTimeLeft(poll.endsAt)}</Text>
        )}
      </Group>
      {votersOf == null && !compact && (
        // 誰が入れたかは作った人に見える（drikin 2026-10-24）。投票する側にも知らせる。
        <Text size="xs" c="dimmed" mt={2}>作った人には誰が入れたか見えます</Text>
      )}
      {votersOf != null && (
        <PollVotersModal postId={votersOf} question={poll.question} opened={votersOpen} onClose={() => setVotersOpen(false)} />
      )}
    </Box>
  );
}

type PollVoter = { user_id: string; name: string | null; avatar: string };

/** 自分の投票に誰が入れたか（選択肢ごと）。開くたびに読み直す。ほかの人には出さない（API も投稿者だけ）。 */
function PollVotersModal({ postId, question, opened, onClose }: { postId: number; question: string; opened: boolean; onClose: () => void }) {
  const [data, setData] = useState<{ id: number; label: string; voters: PollVoter[] }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!opened) return;
    let gone = false;
    setData(null);
    setError(null);
    fetch(`/api/poll/${postId}`, { cache: "no-store" })
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (gone) return;
        if (!r.ok) setError(typeof j.error === "string" ? j.error : "読み込めませんでした");
        else setData(Array.isArray(j.options) ? j.options : []);
      })
      .catch(() => { if (!gone) setError("読み込めませんでした"); });
    return () => { gone = true; };
  }, [opened, postId]);
  return (
    <Modal opened={opened} onClose={onClose} title={`投票した人 — ${question}`} centered size="md" onClick={(e) => e.stopPropagation()}>
      {error ? (
        <Text size="sm" c="red">{error}</Text>
      ) : !data ? (
        <Group justify="center" p="md"><Loader size="sm" /></Group>
      ) : (
        <Stack gap="md">
          {data.map((o) => (
            <Box key={o.id}>
              <Text size="sm" fw={700} mb={4}>{o.label}（{o.voters.length}票）</Text>
              {o.voters.length === 0 ? (
                <Text size="xs" c="dimmed">まだいません</Text>
              ) : (
                <Stack gap={4}>
                  {o.voters.map((v, i) => (
                    <Group key={`${v.user_id}-${i}`} gap={8} wrap="nowrap">
                      <Avatar src={v.avatar} size={22} radius="xl">{(v.name ?? "?").slice(0, 1)}</Avatar>
                      <Text size="sm">{v.name ?? "（名前なし）"}</Text>
                    </Group>
                  ))}
                </Stack>
              )}
            </Box>
          ))}
        </Stack>
      )}
    </Modal>
  );
}

function PostCard({
  post,
  auth,
  avatarSrc,
  isThreadRoot = false,
  showReplyButton = true,
  mentionMembers,
  searchQuery,
  onOpenThread,
  onOpenThreadReply,
  onReply,
  onWhisper,
  onEdit,
  onDelete,
  onPin,
  onPreview,
  onOpenProfile,
  onVotePoll,
  onEditPoll,
  onSetClub,
  onOpenClub,
  onToggleFavorite,
  onToggleBookmark,
  onQuoteToChat,
  onSendToNeta,
  reactionBar,
}: {
  post: FeedPost;
  auth: { email: string; isAdmin?: boolean };
  avatarSrc?: string | null;
  isThreadRoot?: boolean;
  showReplyButton?: boolean;
  mentionMembers?: MentionMember[];
  searchQuery?: string;
  onOpenThread: (id: number) => void;
  onOpenThreadReply: (id: number) => void;
  onReply: (id: number, name: string) => void;
  onWhisper?: (id: number, name: string) => void;
  onPin: (id: number) => void;
  onEdit: (post: FeedPost) => void;
  onDelete: (post: FeedPost) => void;
  onPreview: (src: string, group?: string[]) => void;
  onOpenProfile?: (email: string) => void;
  onVotePoll?: (post: FeedPost, optionId: number) => void;
  onEditPoll?: (post: FeedPost) => void;
  onSetClub?: (post: FeedPost, club: string | null) => void;
  onOpenClub?: (club: string) => void;
  /** お気に入りトグル（投稿者単位）。未ログイン/自分の投稿では渡さない。 */
  onToggleFavorite?: (post: FeedPost) => void;
  /** ブックマークトグル（投稿単位）。未ログインでは渡さない。自分の投稿にも使える。 */
  onToggleBookmark?: (post: FeedPost) => void;
  /** 「チャットに引用」。チャットを使えるとき（ログイン中）だけ渡す。 */
  onQuoteToChat?: (post: FeedPost) => void;
  /** 「ネタ帳に送る」(docs/neta-client-spec.md)。ログイン中だけ渡す。送れる URL がある投稿だけボタンを出す。 */
  onSendToNeta?: (post: FeedPost) => void;
  /** Reaction row, injected by the parent so the card stays presentational and
   *  the reaction state lives in one place (the feed), not per card. */
  reactionBar?: React.ReactNode;
}) {
  // 500 文字（JS の length）を超えたら畳む。位置の決まりは lib/timeline-display.ts が正本で、
  // アプリには API の display.fold_at として同じ数字が渡る（docs/timeline-spec.md）。
  const foldAt = foldPoint(post.text);
  const [expanded, setExpanded] = useState(false);
  const needsClamp = foldAt != null;
  const bodyRef = useRef<HTMLDivElement>(null);
  // リンクのカードの種類（Spotify=埋め込みだけ・YouTube=16:9 のサムネ・その他=カード）。lib/timeline-display.ts。
  const linkCard = linkCardOf(post.urlPreview);
  // Timeline video: click anywhere on the video area to start playback (not just
  // the native play button). Once started, native controls appear.
  const [videoPlayed, setVideoPlayed] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const startVideo = () => {
    const v = videoRef.current;
    if (!v) return;
    v.play().catch(() => {});
    setVideoPlayed(true);
  };

  // ---- Auto read/unread (self-contained per card) ----
  // ★ カード単位の購読。readStore 全体を購読すると、既読1件につき
  //   マウント済みの全カード（実測112枚、深く遡ると最大4,000枚）が
  //   再レンダリングされる。id ごとに分けて1枚だけ起こす。
  const readEnabled = useUnreadEnabled();
  const readDone = useIsRead(post.id);
  const setUnreadRef = useCallback((el: HTMLElement | null) => {
    observeUnreadCard(el);
  }, []);
  // Unread = the feature is ON and this browser has not yet marked the post
  // read. Own posts are never highlighted (you just wrote them).
  const isUnread =
    readEnabled &&
    post.id > 0 &&
    !post.isAuthor &&
    !readDone;

  // ---- 部活動ラベル（ルート投稿のみ表示） ----
  const clubName = clubLabel(post.club);
  // 未設定(CLUB_UNSET)=AI が分類できなかった疑似ラベル。実クラブと区別してグレー表示に。
  const isUnsetClub = post.club === CLUB_UNSET;
  // 手動付け替えは誰でも（2026-11-08 オーナー「誰でも切り替えられるように意図的に作っている」）。返信(post.parentId有り)は対象外。
  const canChangeClub = !post.parentId && onSetClub != null;
  // 札が無い投稿に「＋部活」を出すのは投稿者と admin だけ（他人の投稿に空の札を並べない）。札があれば誰でも押して変えられる。
  const showClubRow = !!clubName || (canChangeClub && (post.isAuthor || !!auth.isAdmin));

  return (
    <Card
      radius="md"
      withBorder
      p="md"
      shadow="sm"
      ref={setUnreadRef as unknown as React.Ref<HTMLDivElement>}
      data-unread-id={post.id}
      data-kbd-id={post.id}
      // Root posts (the "parent" cards) are also tagged so N/P can jump
      // between them while skipping inline replies. Replies carry a parentId,
      // so only roots match here.
      {...(!post.parentId ? { "data-kbd-parent": "1" } : {})}
      style={{
        cursor: isThreadRoot ? "default" : "pointer",
        position: "relative",
        // Unread highlight fades out smoothly the moment the card is marked read.
        backgroundColor: isUnread ? "var(--bg-unread)" : "transparent",
        transition: "background-color 0.6s ease",
      }}
      onClick={(e: React.MouseEvent) => {
        // Don't open when clicking buttons/links/images inside the card
        const t = e.target as HTMLElement;
        if (isThreadRoot) return;
        if (t.closest("button, a, input, textarea, img")) return;
        onOpenThreadReply(post.id);
      }}
    >
      {/* Card actions, top-right. drikin 2026-09-25: 「ボタンの位置は、このカードの
       * 右上で、仮に編集機能があったとしても、この編集ボタンの左側に並べるイメージ
       * の方がスペース的に効率が良いかもです」。
       *
       *  So the reaction trigger lives here, to the LEFT of 編集, and the group is
       *  no longer gated on ownership — reactions belong on every card, while
       *  pin/edit/delete stay owner-only. Absolutely positioned so the row costs
       *  no vertical space and the card does not shift when it appears. */}
      <Group
        gap={2}
        wrap="nowrap"
        style={{ flexShrink: 0, alignSelf: "flex-start" }}
      >      </Group>

      <Group gap="sm" mb={6} wrap="nowrap" align="flex-start">
        <UnstyledButton
          onClick={(e) => {
            e.stopPropagation();
            onOpenProfile?.(post.authorId);
          }}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            flex: "1 1 auto",
            minWidth: 0,
            textAlign: "left",
            color: "inherit",
          }}
          aria-label={`${post.authorName} のプロフィールを見る`}
        >
          <SafeAvatar
            src={post.isAuthor ? avatarSrc : post.authorAvatar || undefined}
            initial={(post.authorName || "?")}
          />
          <div style={{ minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
              <Text size="sm" fw={600} c="inherit" truncate>
                {post.authorName}
              </Text>
              {post.via === "agent" && (
                <Text
                  size="xs"
                  c="dimmed"
                  span
                  title="AI エージェント経由の投稿"
                  style={{ flexShrink: 0, lineHeight: 1 }}
                >
                  🤖
                </Text>
              )}
            </div>
            <Text size="xs" c="dimmed" truncate>
              {formatJSTPDT(post.createdAt)}
            </Text>
          </div>
        </UnstyledButton>
        {/* アクション帯は absolute ではなく header flex 内に置く —
            狭幅で名前と重なるのを防ぎ、名前側が truncate して譲る。 */}
        <Group gap={2} wrap="nowrap" style={{ flexShrink: 0, marginLeft: "auto" }}>
        {onToggleBookmark && (
          <ActionIcon
            variant={post.bookmarkedByMe ? "light" : "subtle"}
            color={post.bookmarkedByMe ? "blue" : "gray"}
            size="sm"
            aria-label={post.bookmarkedByMe ? "ブックマークから外す" : "ブックマークに保存"}
            data-cx="bm-toggle"
            data-bm-post={post.id}
            onClick={(e: React.MouseEvent) => {
              e.stopPropagation();
              onToggleBookmark(post);
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill={post.bookmarkedByMe ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
            </svg>
          </ActionIcon>
        )}
        {onQuoteToChat && post.id > 0 && (
          <ActionIcon
            variant="subtle"
            color="gray"
            size="sm"
            aria-label="チャットに引用"
            title="チャットに引用"
            data-cx="quote-to-chat"
            onClick={(e: React.MouseEvent) => {
              e.stopPropagation();
              onQuoteToChat(post);
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              <path d="M8 9h8" />
              <path d="M8 13h5" />
            </svg>
          </ActionIcon>
        )}
        {onSendToNeta && post.id > 0 && netaCandidates(post).length > 0 && (
          <ActionIcon
            variant="subtle"
            color="gray"
            size="sm"
            aria-label="ネタ帳に送る"
            title="ネタ帳に送る"
            data-cx="send-to-neta"
            onClick={(e: React.MouseEvent) => {
              e.stopPropagation();
              onSendToNeta(post);
            }}
          >
            {/* ノート（ネタ帳） */}
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
              <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
              <path d="M9 7h7" />
              <path d="M9 11h5" />
            </svg>
          </ActionIcon>
        )}
        {onToggleFavorite && !post.isAuthor && (
          <ActionIcon
            variant={post.favoriteByMe ? "light" : "subtle"}
            color={post.favoriteByMe ? "yellow" : "gray"}
            size="sm"
            aria-label={post.favoriteByMe ? `${post.authorName} をお気に入りから外す` : `${post.authorName} をお気に入りに追加`}
            data-cx="fav-toggle"
            data-fav-author={post.authorId}
            onClick={(e: React.MouseEvent) => {
              e.stopPropagation();
              onToggleFavorite(post);
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill={post.favoriteByMe ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
            </svg>
          </ActionIcon>
        )}
        {reactionBar}
        {/* ⚑ 通報（2026-12-28）。番組の自動投稿・送信中のものには出さない。 */}
        {!post.isAuthor && post.id > 0 && post.authorId && post.authorAvatar !== "/icon-192.png" && (
          <MoreButton size="sm" target={{ kind: "post", id: post.id, person: { userId: post.authorId, name: post.authorName || "会員" }, excerpt: post.text }} />
        )}
        {post.isAuthor && (
          <>
            {!post.parentId && (
              <ActionIcon
                variant={post.pinnedAt ? "light" : "subtle"}
                color={post.pinnedAt ? "green" : "gray"}
                size="sm"
                aria-label={post.pinnedAt ? "ピン解除" : "ピン"}
                onClick={() => onPin(post.id)}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill={post.pinnedAt ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 17v5" />
                  <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z" />
                </svg>
              </ActionIcon>
            )}
            <ActionIcon variant="subtle" color="gray" size="sm" aria-label="編集" onClick={() => onEdit(post)}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 20h9" />
                <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
              </svg>
            </ActionIcon>
            <ActionIcon variant="subtle" color="red" size="sm" aria-label="削除" onClick={() => onDelete(post)}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 6h18" />
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                <line x1="10" y1="11" x2="10" y2="17" />
                <line x1="14" y1="11" x2="14" y2="17" />
              </svg>
            </ActionIcon>
          </>
        )}
        </Group>
      </Group>

      {/* 部活動ラベル（ルート投稿のみ）。誰でもクリックで手動付け替え可。 */}
      {showClubRow && (
        <div style={{ margin: "2px 0 10px" }}>
          {canChangeClub ? (
            <Menu position="bottom-start" withinPortal shadow="md" width={230}>
              <Menu.Target>
                <UnstyledButton
                  onClick={(e) => e.stopPropagation()}
                  aria-label={clubName ? `部活：${clubName}（変更）` : "部活を付ける"}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 8,
                    minHeight: 32,
                    padding: "5px 12px",
                    borderRadius: 999,
                    border: `1px solid ${clubName && !isUnsetClub ? "#4ade80" : "#d0d7de"}`,
                    background: clubName && !isUnsetClub ? "#f0fdf4" : "transparent",
                    color: clubName && !isUnsetClub ? "#15803d" : "#6b7280",
                    fontSize: "0.7812rem",
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  {clubName ? clubName : "＋部活"}
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </UnstyledButton>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>部活動を選択</Menu.Label>
                {/* 27部活でドロップダウンが縦に長くなり、ビューポート外の
                    項目が「スクロールしても選べない」状態になるのを防ぐため、
                    部活リストを内部スクロールにする（ラベル・ラベルなしは固定）。 */}
                <div
                  style={{
                    maxHeight: "min(55vh, 400px)",
                    overflowY: "auto",
                    overscrollBehavior: "contain",
                  }}
                >
                  {activeClubDefs().map((c) => (
                    <Menu.Item
                      key={c.key}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSetClub?.(post, c.key);
                      }}
                      rightSection={
                        post.club === c.key ? <Text c="green">✓</Text> : undefined
                      }
                    >
                      {c.name}
                    </Menu.Item>
                  ))}
                </div>
                <Menu.Divider />
                <Menu.Item color="red" onClick={() => onSetClub?.(post, null)}>
                  ラベルなし
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          ) : (
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                minHeight: 28,
                padding: "5px 12px",
                borderRadius: 999,
                border: `1px solid ${isUnsetClub ? "#d0d7de" : "#4ade80"}`,
                background: isUnsetClub ? "transparent" : "#f0fdf4",
                color: isUnsetClub ? "#6b7280" : "#15803d",
                fontSize: "0.7812rem",
                fontWeight: 600,
              }}
            >
              {clubName}
            </span>
          )}
          {/* 部活タイムラインへ飛ぶリンク（ラベル隣・行を詰め込まない小さい単色アイコン） */}
          {onOpenClub && post.club && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenClub(post.club!);
              }}
              title={`「${clubName}」のタイムラインで見る`}
              aria-label={`「${clubName}」のタイムラインで見る`}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: 28,
                height: 28,
                borderRadius: 999,
                border: "1px solid #d0d7de",
                background: "transparent",
                color: "#6b7280",
                cursor: "pointer",
                marginLeft: 8,
                verticalAlign: "middle",
              }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z" />
              </svg>
            </button>
          )}
        </div>
      )}

      {post.text && (
        <div style={{ position: "relative" }} ref={bodyRef}>
          <div
            className="post-body"
            // 畳んでいる間は本文の下を透明にフェードさせる（マスク）。以前は白のグラデーションを
            // 重ねていたため、ダークモードと未読の背景色の上で白い帯が浮いていた。
            style={
              needsClamp && !expanded
                ? {
                    maskImage: "linear-gradient(to bottom, #000 calc(100% - 4em), transparent)",
                    WebkitMaskImage: "linear-gradient(to bottom, #000 calc(100% - 4em), transparent)",
                  }
                : undefined
            }
            dangerouslySetInnerHTML={{
              __html: highlightSearchTerm(
                mdToHtml(
                  highlightKnownMentions(
                    linkifyUserLinks(
                      expanded ? post.text : foldedText(post.text, foldAt)
                    ),
                    mentionMembers ?? []
                  )
                ),
                searchQuery ?? ""
              ),
            }}
          />
          {needsClamp && !expanded && (
            <div
              style={{
                position: "absolute",
                bottom: 0,
                left: 0,
                right: 0,
                height: "4em",
                display: "flex",
                alignItems: "flex-end",
                justifyContent: "center",
                paddingBottom: 4,
              }}
            >
              <Button
                variant="subtle"
                size="xs"
                onClick={(e: React.MouseEvent) => {
                  e.stopPropagation();
                  setExpanded(true);
                }}
              >
                続きを読む
              </Button>
            </div>
          )}
          {/* 一度開いた長文を畳み直す（以前は開いたら閉じられなかった）。畳んだあと、
              カードの頭が画面の上に消えていたら本文の頭まで戻す。 */}
          {needsClamp && expanded && (
            <Group justify="center" mt={4}>
              <Button
                variant="subtle"
                size="xs"
                onClick={(e: React.MouseEvent) => {
                  e.stopPropagation();
                  setExpanded(false);
                  requestAnimationFrame(() => {
                    const el = bodyRef.current;
                    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView({ block: "start" });
                  });
                }}
              >
                閉じる
              </Button>
            </Group>
          )}
        </div>
      )}

      {/* Images */}
      {post.images.length > 0 && (
        <Group
          gap="xs"
          mt="sm"
          className="w-full"
          // 列数は lib/timeline-display.ts の imageColumns（1 枚=1 列・2 枚=2 列・3 枚以上=3 列）。切り抜かない。
          style={{ display: "grid", gridTemplateColumns: imageColumns(post.images.length) === 1 ? "100%" : `repeat(${imageColumns(post.images.length)}, 1fr)` }}
        >
          {post.images.map((src, i) => (
            <Image
              key={i}
              // Resized, EXIF-free copies (lib/media-variants.ts): the card is at
              // most 360 px wide, so 640w covers 1x/2x phones and 1280w big 2x
              // screens. The lightbox (onPreview) still opens the 2048 px copy.
              data-cx="post-image"
              src={mediaSized(src, 640)}
              srcSet={mediaSrcSet(src)}
              sizes={post.images.length === 1 ? "(max-width: 420px) 100vw, 360px" : "(max-width: 600px) 50vw, 300px"}
              radius="md"
              // Off-screen media must not be fetched: the timeline renders 20+
              // images, and without lazy loading they saturate the browser's
              // 6-connections-per-host limit for 5-14s each, starving the chat
              // fetch that shares the same origin (measured: every image >3s,
              // median 5,455ms). Lazy cuts concurrent media to the 2-4 visible.
              loading="lazy"
              decoding="async"
              style={{
                cursor: "pointer",
                width: "100%",
                maxWidth: post.images.length === 1 ? IMAGE_SINGLE_MAX_WIDTH : "none",
                height: "auto",
                // 1 枚の縦長は高さ 480 で止め、枠の中に収める（切り抜かない・左寄せ）。アプリと同じ決まり。
                ...(post.images.length === 1
                  ? { maxHeight: IMAGE_SINGLE_MAX_HEIGHT, objectFit: "contain" as const, objectPosition: "left top" }
                  : {}),
                display: "block",
              }}
              onClick={() => onPreview(src, post.images)}
            />
          ))}
        </Group>
      )}

      {/* Audio attachment (at most one per post).
       * NOTE: unlike <video>, a controls-less <audio> is `display:none` in
       * Chrome and renders 0x0 no matter what height is set (measured), so the
       * video-style "click anywhere to play" overlay is impossible here — the
       * overlay would collapse and its ▶ button would be unclickable. Audio
       * therefore always shows the native controls. */}
      {post.audioUrl && (
        <Box mt="sm" style={{ width: "100%", maxWidth: 560 }}>
          <audio
            src={post.audioUrl}
            controls
            // Outside audio (the daily jukebox episode) goes through download counters:
            // fetch it only when someone presses play, not on every timeline view.
            preload={post.audioUrl.startsWith("/") ? "metadata" : "none"}
            onClick={(e) => e.stopPropagation()}
            style={{ width: "100%", display: "block", borderRadius: 12 }}
          />
        </Box>
      )}

      {/* Video attachment (at most one per post). Clicking anywhere on the video
       * area starts playback (not just the native play button); once playing the
       * native controls appear so the viewer can pause/seek/scrub. */}
      {post.videoUrl && (
        <Box mt="sm" style={{ position: "relative", width: "100%", maxWidth: 560 }}>
          <video
            ref={videoRef}
            src={post.videoUrl}
            playsInline
            preload="metadata"
            controls={videoPlayed}
            onClick={(e) => e.stopPropagation()}
            style={{
              width: "100%",
              display: "block",
              borderRadius: 12,
              background: "#000",
              maxHeight: 420,
            }}
          />
          {!videoPlayed && (
            <Box
              onClick={(e) => {
                e.stopPropagation();
                startVideo();
              }}
              role="button"
              aria-label="動画を再生"
              style={{
                position: "absolute",
                inset: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
                background: "rgba(0,0,0,0.22)",
                borderRadius: 12,
              }}
            >
              <Box
                style={{
                  width: 52,
                  height: 52,
                  borderRadius: "50%",
                  background: "rgba(0,0,0,0.7)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 20,
                  color: "#fff",
                }}
              >
                ▶
              </Box>
            </Box>
          )}
        </Box>
      )}

      {/* URL preview。
          ⚠️ Spotify 埋め込みがあるときはカードを出さない。埋め込みプレイヤーが
          ジャケット・曲名・アーティストを表示するため、カードの
          「Spotify – Web Player」タイトルと「Spotify」サイト名は重複する
          （drikin 指摘）。埋め込みが本体なので、そちらだけ見せる。 */}
      {post.urlPreview && linkCard && linkCard.kind !== "spotify" && (
        <Paper
          mt="sm"
          p="sm"
          radius="md"
          withBorder
          component="a"
          href={post.urlPreview.url}
          target="_blank"
          rel="noopener noreferrer"
          style={{ display: "block", textDecoration: "none" }}
        >
          {post.urlPreview.image && (
            <Box style={{ position: "relative" }}>
              <Image
                src={proxiedImage(post.urlPreview.image)}
                radius="md"
                mb="xs"
                // Off-screen previews must not be fetched. The timeline renders
                // 40+ url-preview images; without lazy loading all 40 fire at
                // once, and even through the /api/img proxy the server queues
                // them (measured TTFB climbing 945ms → 2,269ms across the
                // batch). Lazy cuts concurrent fetches to the 2-4 visible.
                loading="lazy"
                decoding="async"
                // 相手のサイトの og:image が 404 などで読めないときは、空の枠を出さずに画像の欄ごと隠す
                onError={(e) => {
                  const box = e.currentTarget.parentElement;
                  if (box) box.style.display = "none";
                }}
                style={{
                  width: "100%",
                  maxWidth: post.urlPreview.videoId ? 480 : "none",
                  aspectRatio: post.urlPreview.videoId ? "16/9" : undefined,
                  // YouTube は 16:9 に合わせる（cover）。それ以外は画像の形のまま、高さ 240 まで。
                  // 超える縦長は枠の中に収める（切り抜かない）。アプリと同じ決まり。
                  maxHeight: post.urlPreview.videoId ? undefined : LINK_CARD_IMAGE_MAX_HEIGHT,
                  objectFit: post.urlPreview.videoId ? "cover" : "contain",
                  display: "block",
                }}
              />
              {post.urlPreview.videoId && (
                <Box
                  style={{
                    position: "absolute",
                    inset: 0,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    pointerEvents: "none",
                  }}
                >
                  <Box
                    style={{
                      width: 52,
                      height: 52,
                      borderRadius: "50%",
                      background: "rgba(0,0,0,0.75)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: 22,
                      color: "var(--bg-surface)",
                    }}
                  >
                    ▶
                  </Box>
                </Box>
              )}
            </Box>
          )}
          <Text size="sm" fw={600} c="inherit">
            {post.urlPreview.title || post.urlPreview.url}
          </Text>
          {post.urlPreview.description && (
            <Text size="xs" c="dimmed" lineClamp={2}>
              {post.urlPreview.description}
            </Text>
          )}
          <Text size="xs" c="gray" mt={4}>
            {post.urlPreview.siteName || post.urlPreview.url}
          </Text>
        </Paper>
      )}
      {/* 📺 YouTube はチャットのみんなと同時に見られる（カードの <a> の外に置く。WATCH_ENABLED の人だけ）。 */}
      {post.urlPreview?.videoId && linkCard && linkCard.kind !== "spotify" && <WatchTogetherButton url={post.urlPreview.url} />}

      {/* Spotify 埋め込みプレイヤー。
          ⚠️ 上のリンクカード(<a>)の「外」に置く。iframe はインタラクティブな
          要素なので、<a> の中に入れるとクリックが奪われて再生できない
          （ネストした操作要素は不正で、ブラウザの挙動も不定になる）。
          loading="lazy" で画面外の埋め込みは読み込まない（フィードが重く
          なるのを防ぐ）。高さは Spotify oEmbed が返した値を使う
          （track=152 / album・playlist 等=352）。 */}
      {linkCard?.kind === "spotify" && (
        <Box mt="sm">
          <iframe
            src={linkCard.embed_url}
            width="100%"
            height={linkCard.embed_height}
            title="Spotify"
            /* ⚠️ Spotify では title を保存しない方針（urlpreview.ts 参照）なので、
               post.urlPreview.title を参照しても常に undefined になる。
               死んだフォールバックを書かず、固定のアクセシブル名にする。 */
            loading="lazy"
            allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
            style={{
              border: 0,
              borderRadius: 12,
              display: "block",
              maxWidth: 480,
            }}
          />
        </Box>
      )}

      {/* 投票（アンケート）: 投稿本文が質問。カード内では本文(質問)を繰り返さず回答のみ表示。 */}
      {post.poll && (
        <PollCard
          poll={post.poll}
          onVote={(oid) => onVotePoll && onVotePoll(post, oid)}
          onEdit={onEditPoll ? () => onEditPoll && onEditPoll(post) : undefined}
          votersOf={post.isAuthor && post.id > 0 ? post.id : undefined}
        />
      )}

      {/* Bottom action: 返信 only. Reactions moved to the card's top-right
       * (drikin 2026-09-25) — see the action group above. */}
      {showReplyButton && onReply && (
        <Group mt="sm" gap="xs">
          <Button
            size="xs"
            variant="subtle"
            color="blue"
            leftSection={<span style={{ fontSize: "0.8125rem" }}>💬</span>}
            onClick={() => onReply(post.id, post.authorName ?? "")}
          >
            返信{post.replyCount ? ` (${post.replyCount})` : ""}
          </Button>
        </Group>
      )}
    </Card>
  );
}

/** Shared tappable summary card for a post in the right-sidebar panels (pins &
 *  hot topics). Renders the common chrome — avatar + name header, 2-line text
 *  clamp — and a feature-specific bottom row passed as `children`. Clicking the
 *  card scrolls the timeline to that post (via `onOpen`). Keeps the pins & hot
 *  lists visually identical without duplicating the card markup. */
/** PostCard for the timeline, memoised. `reactionBar` is a fresh element on every
 *  render, but it is a pure function of (renderReactionBar, post.id), so it counts
 *  as unchanged while `reactionBarSource` (= renderReactionBar) is the same. Every
 *  other prop is compared by identity — Home passes stable handlers
 *  (useStableHandler) and the feed keeps unchanged posts as the same objects. */
type PostCardProps = React.ComponentProps<typeof PostCard>;
const FeedPostCard = memo(
  function FeedPostCard(allProps: PostCardProps & { reactionBarSource?: unknown; catalogVersion?: string }) {
    const { reactionBarSource, catalogVersion, ...props } = allProps;
    void reactionBarSource; // only used by the comparator below
    void catalogVersion; // 部活の名前は props の外（club-catalog）にあるので、届いたら描き直すための印
    return <PostCard {...props} />;
  },
  (prev, next) => {
    const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
    for (const k of keys) {
      if (k === "reactionBar") continue;
      if ((prev as Record<string, unknown>)[k] !== (next as Record<string, unknown>)[k]) return false;
    }
    // Without a source to compare, fall back to the element itself (always new → re-render).
    return next.reactionBarSource !== undefined ? true : prev.reactionBar === next.reactionBar;
  }
);

function SidebarPostCard({
  post,
  onOpen,
  loading,
  children,
}: {
  post: FeedPost;
  onOpen: (id: number) => void;
  loading?: boolean;
  children?: React.ReactNode;
}) {
  const previewImg = post.images?.[0];
  return (
    <Box
      onClick={() => onOpen(post.id)}
      role="button"
      tabIndex={0}
      aria-label="タイムラインでこの投稿を表示"
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(post.id);
        }
      }}
      style={{
        cursor: "pointer",
        border: "1px solid var(--border-default)",
        borderRadius: 8,
        padding: "8px 8px 8px 10px",
        background: "var(--bg-surface)",
        position: "relative",
        transition: "border-color .15s, box-shadow .15s, background .15s",
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.borderColor = "var(--border-green)";
        e.currentTarget.style.boxShadow = "0 1px 4px rgba(0,0,0,0.1)";
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.borderColor = "var(--border-default)";
        e.currentTarget.style.boxShadow = "none";
      }}
    >
      <Group gap="xs" align="center" wrap="nowrap" mb={4}>
        <SafeAvatar src={post.authorAvatar} initial={post.authorName ?? ""} size="xs" />
        <Text size="xs" fw={600} c="inherit" truncate style={{ flex: 1 }}>
          {post.authorName}
        </Text>
      </Group>

      {post.text ? (
        <Text size="xs" c="dimmed" lineClamp={2} mb={previewImg ? 6 : 2}>
          {post.text}
        </Text>
      ) : null}

      {children}

      {loading && (
        <Box
          aria-hidden
          data-loading-overlay="true"
          style={{
            position: "absolute",
            inset: 0,
            borderRadius: 8,
            background: "rgba(233,245,234,0.92)",
            border: "1px solid var(--border-green)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            zIndex: 5,
            cursor: "progress",
          }}
        >
          <Loader size="md" color="green" />
          <Text size="xs" c="green.8" fw={700}>
            読み込み中…
          </Text>
        </Box>
      )}
    </Box>
  );
}

/** Compact summary of a pinned post, shown in the right-sidebar panel. Clicking
 *  the card scrolls the timeline to that post (in context); the ✕ button unpins
 *  it. No link preview (user: link previews unnecessary in the sidebar). */
function PinnedCard({
  post,
  onOpen,
  onUnpin,
  canUnpin = false,
  loading,
}: {
  post: FeedPost;
  onOpen: (id: number) => void;
  onUnpin: (id: number) => void;
  canUnpin?: boolean;
  loading?: boolean;
}) {
  const replyCount = post.replyCount ?? post.replies?.length ?? 0;
  const previewImg = post.images?.[0];
  return (
    <SidebarPostCard post={post} onOpen={onOpen} loading={loading}>
      {previewImg && (
        <Image
          src={mediaSized(previewImg, 640)}
          alt=""
          radius={6}
          // Sidebar cards sit below the fold on most viewports; without lazy
          // they add to the initial burst of image fetches.
          loading="lazy"
          decoding="async"
          style={{
            width: "100%",
            height: 140,
            objectFit: "cover",
            display: "block",
            marginBottom: 6,
          }}
        />
      )}
      <Group
        align="center"
        justify="space-between"
        gap="xs"
        wrap="nowrap"
        style={{ minHeight: 20 }}
      >
        {/* Comment count — its own line, bottom-left */}
        <Group gap={4} align="center" wrap="nowrap" style={{ flexShrink: 0 }}>
          <svg
            width="11"
            height="11"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
          </svg>
          <Text size="xs" c="dimmed" style={{ fontVariantNumeric: "tabular-nums" }}>
            {replyCount}
          </Text>
        </Group>

        <Group gap="xs" align="center" wrap="nowrap" style={{ flexShrink: 0 }}>
          {post.pinnedAt && <PinCountdown pinnedAt={post.pinnedAt} />}
          {canUnpin && (
            <ActionIcon
              variant="subtle"
              color="gray"
              size="sm"
              aria-label="ピン解除"
              onClick={(e) => {
                e.stopPropagation();
                onUnpin(post.id);
              }}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            </ActionIcon>
          )}
        </Group>
      </Group>
    </SidebarPostCard>
  );
}

/** Compact summary of a hot topic (most-commented root post in the last 7 days),
 *  shown in the right-sidebar "ホットトピック" panel. Clicking scrolls the timeline
 *  to it. Displays the 7-day comment count (whispers included). */
function HotTopicCard({
  post,
  onOpen,
  loading,
}: {
  post: FeedPost;
  onOpen: (id: number) => void;
  loading?: boolean;
}) {
  const previewImg = post.images?.[0];
  const recent = post.recentComments ?? post.replyCount ?? 0;
  return (
    <SidebarPostCard post={post} onOpen={onOpen} loading={loading}>
      {previewImg && (
        <Image
          src={mediaSized(previewImg, 640)}
          alt=""
          radius={6}
          // Sidebar cards sit below the fold on most viewports; without lazy
          // they add to the initial burst of image fetches.
          loading="lazy"
          decoding="async"
          style={{
            width: "100%",
            height: 140,
            objectFit: "cover",
            display: "block",
            marginBottom: 6,
          }}
        />
      )}
      {/* Comment count — its own line, bottom-left (never overlaps the image) */}
      <Group gap={4} align="center" wrap="nowrap" style={{ flexShrink: 0 }}>
        <svg
          width="11"
          height="11"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
        </svg>
        <Text size="xs" c="dimmed" style={{ fontVariantNumeric: "tabular-nums" }}>
          {recent}
        </Text>
      </Group>
    </SidebarPostCard>
  );
}

/** Collapsible replies: when a post has 4+ comments (REPLY_FOLD_THRESHOLD), show the
 *  parent + latest 3 (REPLY_VISIBLE_TAIL) with the older ones collapsed behind a
 *  "N件のコメントを表示" toggle. The numbers live in lib/timeline-display.ts (replyFold).
 *  Comments are in chronological ascending order (oldest first, newest at bottom).
 *  So we collapse the OLDER middle section (after parent, before the latest 3).
 *  Smooth expand/collapse animation using Mantine's Collapse + CSS transitions. */

function CollapsibleReplies({
  parentId,
  replies,
  auth,
  avatarSrc,
  mentionMembers,
  searchQuery,
  onOpenThread,
  onOpenThreadReply,
  onReply,
  onWhisper,
  onEdit,
  onDelete,
  onPin,
  onPreview,
  onOpenProfile,
  renderReactionBar,
}: {
  parentId: number;
  replies: FeedPost[];
  auth: { email: string; isAdmin?: boolean };
  avatarSrc?: string | null;
  mentionMembers?: MentionMember[];
  searchQuery?: string;
  onOpenThread: (id: number) => void;
  onOpenThreadReply: (id: number) => void;
  onReply: (id: number, name: string) => void;
  onWhisper?: (id: number, name: string) => void;
  onEdit: (post: FeedPost) => void;
  onDelete: (post: FeedPost) => void;
  onPin: (id: number) => void;
  onPreview: (src: string, group?: string[]) => void;
  onOpenProfile?: (email: string) => void;
  renderReactionBar?: (postId: number, compact?: boolean) => React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);

  const fold = replyFold(replies.length);
  if (fold.hidden === 0) {
    // No collapsing needed — render all replies directly
    return (
      <>
        {replies.map((rep) => (
          <ReplyBubble
            key={`rep-${rep.id}`}
            rep={rep}
            auth={auth}
            mentionMembers={mentionMembers}
            searchQuery={searchQuery}
            avatarSrc={avatarSrc}
            onOpenThread={onOpenThread}
            onOpenThreadReply={onOpenThreadReply}
            onEdit={onEdit}
            onDelete={onDelete}
            onPreview={onPreview}
            onOpenProfile={onOpenProfile}
            renderReactionBar={renderReactionBar}
          />
        ))}
      </>
    );
  }

  const hiddenCount = fold.hidden;
  const hiddenReplies = replies.slice(0, hiddenCount); // older middle section
  const visibleReplies = replies.slice(hiddenCount);   // latest 3

  return (
    <>
      {/* Toggle button — sits right after parent, before collapsed section */}
      <UnstyledButton
        data-kbd-toggle
        data-fold={parentId}
        onClick={() => setExpanded((v) => !v)}
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          padding: "6px 12px",
          borderRadius: 8,
          background: expanded ? "var(--bg-expanded)" : "var(--bg-subtle)",
          border: "1px solid var(--border-green-soft)",
          transition: "background 0.2s ease, border-color 0.2s ease",
          cursor: "pointer",
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.background = "var(--bg-hover)";
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = expanded ? "var(--bg-expanded)" : "var(--bg-subtle)";
        }}
      >
        {expanded ? (
          <>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none"
              stroke="var(--text-green-soft)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
              style={{ transition: "transform 0.3s ease" }}>
              <path d="M18 15l-6-6-6 6" />
            </svg>
            <Text size="xs" c="green.7" style={{ fontWeight: 500 }}>
              閉じる
            </Text>
          </>
        ) : (
          <>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none"
              stroke="var(--text-green-soft)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
              style={{ transition: "transform 0.3s ease" }}>
              <path d="M6 9l6 6 6-6" />
            </svg>
            <Text size="xs" c="green.7" style={{ fontWeight: 500 }}>
              {hiddenCount}件のコメントを表示
            </Text>
          </>
        )}
      </UnstyledButton>
      {/* Collapsed older replies — expands between toggle and latest 3 */}
      <Collapse
        data-fold={parentId}
        data-open={expanded}
        expanded={expanded}
        transitionDuration={400}
        animateOpacity
      >
        <Stack gap={6}>
          {hiddenReplies.map((rep) => (
            <ReplyBubble
              key={`rep-${rep.id}`}
              rep={rep}
              auth={auth}
              mentionMembers={mentionMembers}
              searchQuery={searchQuery}
              avatarSrc={avatarSrc}
              onOpenThread={onOpenThread}
              onOpenThreadReply={onOpenThreadReply}
              onEdit={onEdit}
              onDelete={onDelete}
              onPreview={onPreview}
              onOpenProfile={onOpenProfile}
              renderReactionBar={renderReactionBar}
            />
          ))}
        </Stack>
      </Collapse>
      {/* Latest 3 replies always visible at bottom (newest at very bottom) */}
      {visibleReplies.map((rep) => (
        <ReplyBubble
          key={`rep-${rep.id}`}
          rep={rep}
          auth={auth}
          mentionMembers={mentionMembers}
          searchQuery={searchQuery}
          avatarSrc={avatarSrc}
          onOpenThread={onOpenThread}
          onOpenThreadReply={onOpenThreadReply}
          onEdit={onEdit}
          onDelete={onDelete}
          onPreview={onPreview}
          onOpenProfile={onOpenProfile}
          renderReactionBar={renderReactionBar}
        />
      ))}
    </>
  );
}

/** A single reply bubble with the shared green-tinted left border style. */
function ReplyBubble({
  rep,
  auth,
  avatarSrc,
  mentionMembers,
  searchQuery,
  onOpenThread,
  onOpenThreadReply,
  onEdit,
  onDelete,
  onPreview,
  onOpenProfile,
  renderReactionBar,
}: {
  rep: FeedPost;
  auth: { email: string; isAdmin?: boolean };
  avatarSrc?: string | null;
  mentionMembers?: MentionMember[];
  searchQuery?: string;
  onOpenThread: (id: number) => void;
  onOpenThreadReply: (id: number) => void;
  onEdit: (post: FeedPost) => void;
  onDelete: (post: FeedPost) => void;
  onPreview: (src: string, group?: string[]) => void;
  onOpenProfile?: (email: string) => void;
  renderReactionBar?: (postId: number, compact?: boolean) => React.ReactNode;
}) {
  return (
    <Box
      style={{
        // ★ 返信の緑の左バーは廃止（drikin 2026-09-28「リプライの横の緑の
        //   バーは不要では？」）。ml=6 + バー2px + paddingLeft 8px = 16px を
        //   本文に回す。返信であることはインデントとアバターで十分伝わる。
        borderRadius: 8,
      }}
    >
      <PostCard
        post={rep}
        auth={auth}
        mentionMembers={mentionMembers}
        searchQuery={searchQuery}
        avatarSrc={avatarSrc}
        isThreadRoot={false}
        showReplyButton={false}
        reactionBar={renderReactionBar?.(rep.id, true)}
        onOpenThread={onOpenThread}
        onOpenThreadReply={() => {}}
        onReply={() => {}}
        onEdit={onEdit}
        onDelete={onDelete}
        onPin={() => {}}
        onPreview={onPreview}
        onOpenProfile={onOpenProfile}
      />
    </Box>
  );
}

/** Banner crop editor: pan the image (drag) + zoom (wheel / buttons) inside a
 *  fixed 3:1 frame, then apply → crops to the banner region and renders a
 *  resized JPEG (1600px wide) ready for upload. */
const BANNER_ASPECT = 3; // width:height of the banner display area
const BANNER_OUT_W = 1600;

function BannerCropper({
  src,
  onApply,
  onCancel,
  uploading,
  aspect = BANNER_ASPECT,
  outW = BANNER_OUT_W,
  round = false,
}: {
  src: string;
  onApply: (blob: Blob) => void;
  onCancel: () => void;
  uploading: boolean;
  /** 幅:高さ（アイコンは 1）。 */
  aspect?: number;
  /** 書き出す幅（px）。 */
  outW?: number;
  /** 丸く見せる（アイコン）。書き出しは正方形のまま。 */
  round?: boolean;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [cw, setCw] = useState(0);
  const [img, setImg] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ px: number; py: number; pan: { x: number; y: number } } | null>(null);

  const ch = Math.round(cw / aspect);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setCw(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const im = new window.Image();
    im.onload = () => setImg({ w: im.naturalWidth, h: im.naturalHeight });
    im.src = src;
  }, [src]);

  // base cover scale (image must cover the frame), multiplied by user zoom.
  const base = img && cw ? Math.max(cw / img.w, ch / img.h) : 0;
  const s = base * zoom;
  const dispW = img ? img.w * s : 0;
  const dispH = img ? img.h * s : 0;
  const minX = Math.min(0, cw - dispW);
  const minY = Math.min(0, ch - dispH);
  const ox = Math.min(0, Math.max(minX, pan.x));
  const oy = Math.min(0, Math.max(minY, pan.y));

  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    setZoom((z) => Math.min(6, Math.max(1, Number((z - e.deltaY * 0.001).toFixed(2)))));
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (!(e.target as HTMLElement).setPointerCapture) return;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { px: e.clientX, py: e.clientY, pan: { x: ox, y: oy } };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    setPan({
      x: dragRef.current.pan.x + (e.clientX - dragRef.current.px),
      y: dragRef.current.pan.y + (e.clientY - dragRef.current.py),
    });
  };
  const endDrag = () => {
    dragRef.current = null;
  };

  const apply = () => {
    const el = imgRef.current;
    if (!img || !cw || !el) return;
    const outH = Math.round(outW / aspect);
    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    // Visible region in intrinsic image coords (container origin maps to -ox,-oy).
    const sx = -ox / s;
    const sy = -oy / s;
    const sw = cw / s;
    const sh = ch / s;
    ctx.drawImage(el, sx, sy, sw, sh, 0, 0, outW, outH);
    canvas.toBlob(
      (b) => {
        if (b) onApply(b);
      },
      "image/jpeg",
      0.85
    );
  };

  return (
    <div>
      <Box
        ref={wrapRef}
        style={{
          width: round ? "min(100%, 320px)" : "100%",
          margin: round ? "0 auto" : undefined,
          aspectRatio: `${aspect}/1`,
          overflow: "hidden",
          position: "relative",
          cursor: "grab",
          touchAction: "none",
          background: "#e8ecef",
          borderRadius: round ? "50%" : 8,
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerLeave={endDrag}
        onWheel={onWheel}
      >
        {img ? (
          <img
            ref={imgRef}
            src={src}
            alt=""
            draggable={false}
            style={{
              position: "absolute",
              left: ox,
              top: oy,
              width: dispW,
              height: dispH,
              maxWidth: "none",
              userSelect: "none",
            }}
          />
        ) : (
          <Text size="sm" c="dimmed" style={{ padding: 12 }}>
            読み込み中…
          </Text>
        )}
      </Box>
      <Group justify="space-between" mt="xs">
        <Group gap="xs">
          <Button size="xs" variant="light" color="gray" onClick={() => setZoom((z) => Math.min(6, z + 0.25))}>
            拡大
          </Button>
          <Button size="xs" variant="light" color="gray" onClick={() => setZoom((z) => Math.max(1, z - 0.25))}>
            縮小
          </Button>
          <Text size="xs" c="dimmed">
            ドラッグで位置調整・ホイールでズーム
          </Text>
        </Group>
        <Group gap="xs">
          <Button size="xs" variant="subtle" color="gray" onClick={onCancel} disabled={uploading}>
            キャンセル
          </Button>
          <Button size="xs" color="green" onClick={apply} loading={uploading} disabled={uploading}>
            この範囲で設定
          </Button>
        </Group>
      </Group>
    </div>
  );
}

/** X-style profile timeline view: profile header card + the user's post cards. */
function ProfileView({
  renderReactionBar,
  profile,
  posts,
  loading,
  hasMore,
  isOwn,
  auth,
  avatarSrc,
  mentionMembers,
  searchQuery,
  onClose,
  onLoadMore,
  onEdit,
  onOpenThread,
  onOpenThreadReply,
  onReply,
  onWhisper,
  onEditPost,
  onDelete,
  onPin,
  onPreview,
  onOpenProfile,
  onVotePoll,
  onEditPoll,
  onSetClub,
  onOpenClub,
  onToggleFavorite,
  onToggleBookmark,
  onQuoteToChat,
  onSendToNeta,
  onToggleMute,
  onUnblock,
}: {
  profile: ProfileData | null;
  posts: FeedPost[];
  loading: boolean;
  hasMore: boolean;
  isOwn: boolean;
  /** 人のミュート (2026-11-25): ほかの人のプロフィールだけ。 */
  onToggleMute?: () => void;
  /** ⃠ ブロックを外す（かけるのは確認の窓から）。 */
  onUnblock?: () => void;
  auth: { email: string; isAdmin?: boolean };
  avatarSrc?: string | null;
  mentionMembers?: MentionMember[];
  searchQuery?: string;
  onClose: () => void;
  onLoadMore: () => void;
  onEdit: () => void;
  onOpenThread: (id: number) => void;
  onOpenThreadReply: (id: number) => void;
  onReply: (id: number, name: string) => void;
  onWhisper?: (id: number, name: string) => void;
  onEditPost: (post: FeedPost) => void;
  onDelete: (post: FeedPost) => void;
  onPin: (id: number) => void;
  onPreview: (src: string, group?: string[]) => void;
  onOpenProfile?: (email: string) => void;
  onVotePoll?: (post: FeedPost, optionId: number) => void;
  onEditPoll?: (post: FeedPost) => void;
  onSetClub?: (post: FeedPost, club: string | null) => void;
  onOpenClub?: (club: string) => void;
  onToggleFavorite?: (post: FeedPost) => void;
  onToggleBookmark?: (post: FeedPost) => void;
  onQuoteToChat?: (post: FeedPost) => void;
  /** 「ネタ帳に送る」(docs/neta-client-spec.md)。ログイン中だけ渡す。送れる URL がある投稿だけボタンを出す。 */
  onSendToNeta?: (post: FeedPost) => void;
  renderReactionBar?: (postId: number, compact?: boolean) => React.ReactNode;
}) {
  return (
    <Stack gap="md">
      <Button
        variant="subtle"
        size="xs"
        onClick={onClose}
        leftSection={<span style={{ fontSize: "0.75rem" }}>←</span>}
        mb="xs"
        color="gray"
      >
        タイムラインに戻る
      </Button>

      {/* Profile header card (X-style) */}
      <Paper radius="md" withBorder p={0} style={{ overflow: "hidden" }}>
        <Box
          style={{
            height: 140,
            background: profile?.headerImage
              ? `url(${proxiedImage(profile.headerImage)}) center / cover`
              : "linear-gradient(135deg, #e2f4e2, #cfe8cf)",
          }}
        />
        <Box px="md" style={{ marginTop: -30, position: "relative" }}>
          <SafeAvatar
            src={profile?.avatar || undefined}
            initial={profile?.name || "?"}
            size="lg"
          />
          {isOwn && (
            <Button
              size="xs"
              variant="light"
              color="green"
              style={{ position: "absolute", right: 12, top: 6 }}
              onClick={onEdit}
            >
              プロフィールを編集
            </Button>
          )}
          {!isOwn && onToggleMute && typeof profile?.muted === "boolean" && (
            <Button
              size="xs"
              variant={profile.muted ? "filled" : "light"}
              color="gray"
              style={{ position: "absolute", right: 12, top: 6 }}
              onClick={onToggleMute}
              title={profile.muted ? "タイムラインに戻す" : "この人の投稿・返信をタイムラインに出さず、知らせも止めます（相手には伝わりません）"}
            >
              {profile.muted ? "🔇 ミュート中（外す）" : "🔇 ミュート"}
            </Button>
          )}
        </Box>
        {!isOwn && profile?.userId && typeof profile.blocked === "boolean" && (
          <Group gap={6} justify="flex-end" px={12} mt={6}>
            <Button
              size="xs"
              variant={profile.blocked ? "filled" : "light"}
              color="red"
              onClick={() => (profile.blocked ? onUnblock?.() : askBlock({ userId: profile.userId!, name: profile.name }))}
              title="タイムライン・チャット・DM から隠します"
              data-cx="profile-block"
            >
              {profile.blocked ? "⃠ ブロック中（外す）" : "⃠ ブロック…"}
            </Button>
            <Button size="xs" variant="subtle" color="red" onClick={() => openReport({ kind: "user", person: { userId: profile.userId!, name: profile.name } })} data-cx="profile-report">
              ⚑ 通報…
            </Button>
          </Group>
        )}
        {!isOwn && profile?.blocked ? (
          <Text size="xs" c="dimmed" px="md" mt={6}>
            ブロック中: この人の投稿・チャット・DM は出ず、知らせも来ません。
          </Text>
        ) : !isOwn && profile?.muted ? (
          <Text size="xs" c="dimmed" px="md" mt={6}>
            ミュート中: この人の投稿・返信はタイムラインと検索に出ず、知らせも来ません。ここでは見られます。
          </Text>
        ) : null}
        <Box px="md" pb="md" style={{ marginTop: 8 }}>
          <Text fw={700} size="lg">
            {profile?.name || "?"}
          </Text>
          {profile?.bio ? (
            <div
              className="post-body"
              dangerouslySetInnerHTML={{ __html: mdToHtml(profile.bio) }}
              style={{ marginTop: 8 }}
            />
          ) : null}
          {profile && profile.postCount > 0 ? (
            <Text size="sm" c="dimmed" mt={6}>
              {profile.postCount}件の投稿
            </Text>
          ) : null}
          {profile && profile.links && profile.links.length > 0 ? (
            <Group gap="md" mt={8} wrap="wrap">
              {profile.links.map((l, i) => (
                <a
                  key={i}
                  href={l.href}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => {
                    // Never let a same-origin / hash reference link navigate the
                    // current page (especially back into this SPA's #/user URL,
                    // which would reload → "Page cannot be loaded"). Cross-origin
                    // links still open in a new tab.
                    try {
                      const target = new URL(l.href, window.location.origin);
                      if (target.origin === window.location.origin) e.preventDefault();
                    } catch {
                      e.preventDefault();
                    }
                  }}
                  style={{
                    fontSize: "0.8125rem",
                    color: "var(--text-green)",
                    textDecoration: "none",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                    <path d="M15 3h6v6" />
                    <path d="M10 14 21 3" />
                  </svg>
                  {l.label || l.href}
                </a>
              ))}
            </Group>
          ) : null}
        </Box>
      </Paper>

      {/* The user's post cards (profile timeline) */}
      {loading && posts.length === 0 ? (
        <Text c="dimmed">読み込み中…</Text>
      ) : posts.length === 0 ? (
        <Text c="dimmed">まだ投稿がありません。</Text>
      ) : (
        <>
          {groupFeed(posts).map((g) => {
            const post = g.posts[0];
            return (
              <Box
                key={`${g.dateKey}|${g.authorId}|${post.id}`}
                data-post-id={post.id}
                style={{
                  // ★ 緑の左バーは廃止（drikin 2026-09-28「リプライの横の緑の
                  //   バーは不要では？その分横幅増やしたい」）。バー3px +
                  //   paddingLeft 12px = 15px を丸ごと本文に回す。
                  //   グループの区切りは下の marginTop だけで足りる。
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <PostCard
                  post={post}
                  auth={auth}
                  mentionMembers={mentionMembers}
                  searchQuery={searchQuery}
                  avatarSrc={avatarSrc}
                  isThreadRoot={false}
                  reactionBar={renderReactionBar?.(post.id)}
                  showReplyButton={!post.parentId}
                  onOpenThread={onOpenThread}
                  onOpenThreadReply={onOpenThreadReply}
                  onReply={onReply}
                  onWhisper={onWhisper}
                  onEdit={onEditPost}
                  onDelete={onDelete}
                  onPin={onPin}
                  onPreview={onPreview}
                  onOpenProfile={onOpenProfile}
                  onVotePoll={onVotePoll}
                  onEditPoll={onEditPoll}
                  onSetClub={onSetClub}
                  onOpenClub={onOpenClub}
                  onToggleFavorite={onToggleFavorite}
                  onToggleBookmark={onToggleBookmark}
                  onQuoteToChat={onQuoteToChat}
                  onSendToNeta={onSendToNeta}
                />
                <CollapsibleReplies
                  parentId={post.id}
                  replies={post.replies ?? []}
                  auth={auth}
                  avatarSrc={avatarSrc}
                  mentionMembers={mentionMembers}
                  searchQuery={searchQuery}
                  onOpenThread={onOpenThread}
                  onOpenThreadReply={onOpenThreadReply}
                  onReply={onReply}
                  onWhisper={onWhisper}
                  onEdit={onEditPost}
                  renderReactionBar={renderReactionBar}
                  onDelete={onDelete}
                  onPin={onPin}
                  onPreview={onPreview}
                  onOpenProfile={onOpenProfile}
                />
              </Box>
            );
          })}
          {hasMore ? (
            <Button
              variant="subtle"
              color="gray"
              size="xs"
              fullWidth
              onClick={onLoadMore}
              rightSection={<span style={{ fontSize: "0.75rem" }}>↓</span>}
            >
              {loading ? "読み込み中…" : "過去の投稿を読み込む"}
            </Button>
          ) : posts.length ? (
            <Text size="sm" c="dimmed" ta="center" mt="md">
              これより古い投稿はありません
            </Text>
          ) : null}
        </>
      )}
    </Stack>
  );
}
function BarkIcon({ size = 14, color = "currentColor" }: { size?: number; color?: string }) {
  return (
    <svg
      viewBox="0 0 1194 742"
      width={size}
      height={Math.round(size * (742 / 1194))}
      fill={color}
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      style={{ display: "block" }}
    >
      <g transform="translate(0,742) scale(0.1,-0.1)">
        <path d="M11232 7399 c-66 -21 -133 -73 -307 -239 -117 -112 -518 -485 -715 -664 -190 -174 -276 -256 -251 -241 10 6 12 4 7 -4 -5 -7 -10 -10 -13 -7 -8 8 -79 -56 -75 -67 1 -5 -2 -6 -8 -2 -14 8 -67 -79 -85 -139 -23 -77 -13 -206 16 -206 6 0 7 -4 4 -10 -3 -5 10 -35 30 -65 60 -95 193 -142 327 -115 97 19 80 7 413 295 76 66 177 154 225 195 47 41 133 116 189 165 113 99 252 219 376 325 274 234 303 267 326 379 55 267 -196 487 -459 400z" />
        <path d="M4520 7183 c-286 -22 -720 -117 -975 -214 -194 -74 -220 -86 -460 -214 -268 -143 -665 -483 -820 -703 -22 -31 -62 -86 -88 -121 -148 -199 -281 -488 -378 -820 -29 -97 -39 -116 -171 -315 -78 -116 -141 -216 -141 -223 0 -7 -4 -10 -8 -7 -6 4 -22 -28 -24 -48 0 -3 -4 -10 -9 -15 -5 -5 -6 -2 -1 6 6 10 4 12 -4 7 -7 -5 -10 -14 -7 -22 3 -7 0 -16 -6 -20 -7 -5 -8 -2 -3 7 20 34 -18 -13 -79 -100 -36 -51 -63 -98 -59 -105 3 -6 2 -8 -2 -3 -11 9 -46 -43 -38 -56 3 -6 1 -7 -4 -4 -6 4 -35 -28 -64 -71 -63 -90 -293 -396 -376 -499 -32 -39 -80 -99 -108 -134 -27 -34 -75 -92 -105 -129 -324 -395 -379 -471 -460 -635 -315 -633 -30 -1360 680 -1738 58 -31 110 -57 115 -58 6 -1 34 -13 63 -26 404 -178 1030 -186 1462 -18 977 381 1340 1263 1029 2498 -92 368 -294 944 -450 1284 -68 148 -21 225 119 197 70 -14 318 -283 442 -479 35 -55 70 -106 79 -112 8 -7 11 -13 7 -13 -5 0 -3 -6 3 -14 43 -52 229 -464 306 -677 38 -106 45 -130 75 -244 81 -310 109 -495 117 -760 23 -795 -267 -1377 -859 -1718 -26 -15 -49 -35 -53 -46 -8 -25 12 -74 27 -65 6 4 8 3 4 -4 -7 -12 140 -150 233 -218 384 -279 881 -478 1309 -524 240 -26 317 22 434 271 98 209 373 717 452 836 282 423 536 627 982 787 205 73 512 133 1219 236 777 114 1008 196 1118 397 54 101 74 273 36 319 -6 8 -9 14 -5 14 11 0 -35 83 -70 126 -47 58 -149 108 -301 149 -70 18 -204 53 -298 78 -822 217 -995 292 -1070 462 -91 204 22 354 425 562 199 103 765 391 895 455 503 249 711 510 732 920 16 296 -96 592 -302 806 l-55 56 16 54 c95 327 -155 633 -517 632 -215 -1 -358 -69 -559 -266 -157 -154 -191 -173 -592 -339 -64 -27 -114 -53 -111 -58 3 -6 1 -7 -5 -3 -6 4 -82 -21 -169 -55 -369 -144 -315 -139 -399 -36 -454 556 -1257 841 -2174 770z m1200 -1183 c251 -85 433 -499 291 -661 -7 -8 -30 -42 -53 -77 -47 -74 -142 -154 -210 -179 -27 -10 -48 -21 -48 -25 0 -4 -7 -4 -17 -1 -10 4 -14 2 -10 -4 4 -6 -3 -8 -20 -5 -16 3 -24 1 -20 -5 8 -12 -110 -7 -189 8 -216 41 -379 234 -392 462 -2 48 -9 87 -14 87 -5 0 -2 7 7 16 9 10 14 26 11 36 -2 11 -2 17 1 14 3 -3 16 19 29 50 102 252 372 372 634 284z m-683 -432 c-3 -8 -6 -5 -6 6 -1 11 2 17 5 13 3 -3 4 -12 1 -19z" />
        <path d="M11035 4669 c-1184 -17 -1073 -13 -1138 -38 -261 -101 -288 -460 -45 -592 l63 -34 590 4 c1011 6 1179 12 1245 42 320 149 200 648 -150 627 -14 -1 -268 -5 -565 -9z" />
        <path d="M9750 3406 c-158 -46 -235 -147 -235 -311 0 -168 24 -202 296 -410 113 -86 301 -234 643 -505 475 -377 521 -401 689 -357 343 90 382 467 72 685 -29 20 -99 71 -155 112 -55 41 -129 95 -164 120 -35 25 -126 92 -203 150 -77 58 -160 119 -184 136 -24 17 -141 103 -260 191 -272 201 -353 232 -499 189z" />
      </g>
    </svg>
  );
}

// Self-contained inline "insert between cards" comment box. Owns its own
// text/image/upload/posting state so TYPING HERE does NOT re-render the whole
// timeline. This is the same isolation that was already applied to the main
// composer (ComposerPaper) but was still missing for the inline reply box — the
// reply text used to live at the page root, so every keystroke re-rendered all
// ~500 cards (the "text input feels slow" report). Mirror of ComposerPaper.
function InlineReplyBox({
  postId,
  authorLabel,
  uploadImages,
  uploadVideo,
  uploadAudio,
  onSubmit,
  onCancel,
  onPreview,
}: {
  postId: number;
  authorLabel: string;
  uploadImages: (
    files: FileList | null,
    current: string[],
    setter: (fn: (prev: string[]) => string[]) => void,
    setUp: (v: boolean) => void,
    setErr: (v: string) => void
  ) => Promise<void>;
  uploadVideo: (
    files: FileList | null,
    setUrl: (v: string) => void,
    setUp: (v: boolean) => void,
    setErr: (v: string) => void,
    clearPrev?: () => void
  ) => Promise<void>;
  uploadAudio: (
    files: FileList | null,
    setUrl: (v: string) => void,
    setUp: (v: boolean) => void,
    setErr: (v: string) => void,
    clearPrev?: () => void
  ) => Promise<void>;
  onSubmit: (
    id: number,
    text: string,
    images: string[],
    whisper: boolean,
    videoUrl?: string | null,
    audioUrl?: string | null
  ) => Promise<void>;
  onCancel: () => void;
  onPreview: (src: string, group?: string[]) => void;
}) {
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [posting, setPosting] = useState<"comment" | "whisper" | false>(false);
  const [error, setError] = useState<string | null>(null);
  // At most one video attachment.
  const [video, setVideo] = useState<string | null>(null);
  const [videoUploading, setVideoUploading] = useState(false);
  // At most one audio attachment.
  const [audio, setAudio] = useState<string | null>(null);
  const [audioUploading, setAudioUploading] = useState(false);

  const canSend =
    (text.trim() !== "" || images.length > 0 || !!video || !!audio) && posting === false;

  const onPick = (files: FileList | null) =>
    uploadImages(files, images, setImages, setUploading, (s) => setError(s));
  // Copy-paste image attachment: route clipboard images through the same
  // upload flow as the 📷 picker (respecting the 5-image cap in uploadImages).
  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = imagesFromPaste(e);
    if (files) {
      e.preventDefault();
      onPick(files);
    }
  };
  const removeImage = (i: number) => setImages((prev) => prev.filter((_, idx) => idx !== i));
  const onPickVideo = (files: FileList | null) =>
    uploadVideo(files, setVideo, setVideoUploading, (s) => setError(s));
  const removeVideo = () => setVideo(null);
  const onPickAudio = (files: FileList | null) =>
    uploadAudio(files, setAudio, setAudioUploading, (s) => setError(s));
  const removeAudio = () => setAudio(null);

  const enterSends = useEnterSends();
  const handleSubmit = async (whisper: boolean) => {
    if (!canSend) return;
    const t = text;
    const imgs = images;
    const v = video;
    const a = audio;
    setPosting(whisper ? "whisper" : "comment");
    setError(null);
    try {
      await onSubmit(postId, t, imgs, whisper, v, a);
    } catch (err: any) {
      setError(err?.message || "コメントに失敗しました");
    } finally {
      setPosting(false);
    }
  };

  return (
    <Stack
      gap={6}
      p="xs"
      style={{ background: "var(--bg-subtle)", borderRadius: 8, border: "1px solid var(--border-green-soft)" }}
    >
      <Text size="xs" c="dimmed">
        この位置にコメントします
      </Text>
      <MentionTextarea
        value={text}
        autoFocus
        onChange={setText}
        onPaste={handlePaste}
        onDropImages={onPick}
        placeholder={`${authorLabel} の投稿にコメント…${enterSends ? `（${SEND_HINT}）` : ""}`}
        minRows={2}
        autosize
        maxRows={5}
        // Enter（物理キーボード）で吠える。うなるは下の「うなる」ボタン（docs/composer-keys.md）。
        onSend={() => void handleSubmit(false)}
      />
      {error && (
        <Text size="xs" c="red">
          {error}
        </Text>
      )}
      {/* Comment image attachments (same as main post) */}
      {images.length > 0 && (
        <Group gap="xs" mb={4}>
          {images.map((src, i) => (
            <Box key={i} style={{ position: "relative" }}>
              <Image
                src={mediaSized(src, 320)}
                width={56}
                height={56}
                fit="contain"
                radius="md"
                loading="lazy"
                decoding="async"
                style={{ cursor: "pointer" }}
                onClick={() => onPreview(src, images)}
              />
              <ActionIcon
                size="sm"
                variant="filled"
                color="red"
                radius="xl"
                style={{ position: "absolute", top: -6, right: -6 }}
                onClick={() => removeImage(i)}
              >
                ×
              </ActionIcon>
            </Box>
          ))}
        </Group>
      )}
      {/* Comment audio attachment (at most one; shown inline) */}
      {audio && (
        <Box mb={4} style={{ position: "relative", width: "100%", maxWidth: 320 }}>
          <audio
            src={audio}
            controls
            preload="metadata"
            style={{ width: "100%", display: "block", borderRadius: 8 }}
          />
          <ActionIcon
            size="sm"
            variant="filled"
            color="red"
            radius="xl"
            style={{ position: "absolute", top: -6, right: -6 }}
            onClick={removeAudio}
          >
            ×
          </ActionIcon>
        </Box>
      )}
      {/* Comment video attachment (at most one; shown inline) */}
      {video && (
        <Box mb={4} style={{ position: "relative", width: "100%", maxWidth: 320 }}>
          <video
            src={video}
            controls
            playsInline
            preload="metadata"
            style={{ width: "100%", display: "block", borderRadius: 8, background: "#000" }}
          />
          <ActionIcon
            size="sm"
            variant="filled"
            color="red"
            radius="xl"
            style={{ position: "absolute", top: -6, right: -6 }}
            onClick={removeVideo}
          >
            ×
          </ActionIcon>
        </Box>
      )}
      <Group gap="xs" mb={4}>
        <label style={{ cursor: "pointer", display: "inline-block" }}>
          <input
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              onPick(e.target.files);
              e.target.value = "";
            }}
          />
          <Button
            size="xs"
            variant="light"
            color="gray"
            component="span"
            loading={uploading}
            disabled={images.length >= 5}
          >
            📷 {images.length}/5
          </Button>
        </label>
        <label style={{ cursor: "pointer", display: "inline-block" }}>
          <input
            type="file"
            accept="video/mp4,video/webm,video/quicktime"
            hidden
            onChange={(e) => {
              onPickVideo(e.target.files);
              e.target.value = "";
            }}
          />
          <Button
            size="xs"
            variant="light"
            color="gray"
            component="span"
            loading={videoUploading}
            disabled={!!video}
          >
            🎬 動画
          </Button>
        </label>
        <label style={{ cursor: "pointer", display: "inline-block" }}>
          <input
            type="file"
            accept="audio/*"
            hidden
            onChange={(e) => {
              onPickAudio(e.target.files);
              e.target.value = "";
            }}
          />
          <Button
            size="xs"
            variant="light"
            color="gray"
            component="span"
            loading={audioUploading}
            disabled={!!audio}
          >
            🎵 音声
          </Button>
        </label>
      </Group>
      <Group justify="space-between" align="center" gap="xs">
        <Button size="xs" variant="subtle" color="gray" onClick={onCancel}>
          キャンセル
        </Button>
        <Group gap="xs">
          <Button
            size="xs"
            color="blue"
            variant="light"
            loading={posting === "whisper"}
            disabled={!canSend}
            onClick={() => handleSubmit(true)}
          >
            うなる
          </Button>
          <Button
            size="xs"
            loading={posting === "comment"}
            disabled={!canSend}
            onClick={() => handleSubmit(false)}
          >
            吠える
          </Button>
        </Group>
      </Group>
    </Stack>
  );
}

// 検索窓を self-contained(無 hooks 問題なし): ローカルstate で入力中はページ再レンダリングさせない。
const SearchBox = memo(function SearchBox({
  value,
  onCommit,
  onClear,
  placeholder = "タイムラインを検索",
}: {
  value: string;
  onCommit: (q: string) => void;
  onClear: () => void;
  placeholder?: string;
}) {
  const [text, setText] = useState(value);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastCommittedRef = useRef(value);
  // 外部からの変更（トレンドtap・ナビ切替で parent が setSearchQuery した場合）を表示に反映
  useEffect(() => {
    if (value !== lastCommittedRef.current) {
      lastCommittedRef.current = value;
      setText(value);
    }
  }, [value]);
  const handleChange = (v: string) => {
    setText(v);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      lastCommittedRef.current = v.trim();
      onCommit(v.trim());
    }, 300);
  };
  const handleClear = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    lastCommittedRef.current = "";
    setText("");
    onClear();
  };
  return (
    <TextInput
      placeholder={placeholder}
      value={text}
      onChange={(e) => handleChange(e.currentTarget.value)}
      size="sm"
      leftSection={
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="11" cy="11" r="8" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
        </svg>
      }
      rightSection={
        text ? (
          <ActionIcon size="sm" variant="subtle" color="gray" onClick={handleClear} aria-label="検索をクリア">
            ×
          </ActionIcon>
        ) : null
      }
      aria-label="タイムラインを検索"
    />
  );
});

const TimelineFeed = memo(function TimelineFeed({
  groups,
  auth,
  avatarSrc,
  mentionMembers,
  searchQuery,
  inlineReplyFor,
  renderReactionBar,
  uploadImages,
  uploadVideo,
  uploadAudio,
  onToggleInlineReply,
  onInlineReplySubmit,
  onOpenThread,
  onOpenThreadReply,
  onReply,
  onWhisper,
  onEdit,
  onDelete,
  onPin,
  onPreview,
  onOpenProfile,
  onVotePoll,
  onEditPoll,
  onSetClub,
  onOpenClub,
  onToggleFavorite,
  onToggleBookmark,
  onQuoteToChat,
  onSendToNeta,
  skipFirstDate,
  catalogVersion,
}: {
  /** 部活の名前の並び。変わったらカードの部活名を描き直すため */
  catalogVersion?: string;
  groups: FeedGroup[];
  auth: { email: string; isAdmin?: boolean };
  avatarSrc?: string | null;
  mentionMembers?: MentionMember[];
  searchQuery?: string;
  inlineReplyFor: number | null;
  uploadImages: (
    files: FileList | null,
    current: string[],
    setter: (fn: (prev: string[]) => string[]) => void,
    setUp: (v: boolean) => void,
    setErr: (v: string) => void
  ) => Promise<void>;
  uploadVideo: (
    files: FileList | null,
    setUrl: (v: string) => void,
    setUp: (v: boolean) => void,
    setErr: (v: string) => void,
    clearPrev?: () => void
  ) => Promise<void>;
  uploadAudio: (
    files: FileList | null,
    setUrl: (v: string) => void,
    setUp: (v: boolean) => void,
    setErr: (v: string) => void,
    clearPrev?: () => void
  ) => Promise<void>;
  onToggleInlineReply: (id: number) => void;
  onInlineReplySubmit: (
    id: number,
    text: string,
    images: string[],
    whisper: boolean,
    videoUrl?: string | null,
    audioUrl?: string | null
  ) => Promise<void>;
  onOpenThread: (id: number) => void;
  onOpenThreadReply: (id: number) => void;
  onReply: (id: number) => void;
  onWhisper?: (id: number, name: string) => void;
  onEdit: (p: FeedPost) => void;
  onDelete: (p: FeedPost) => void;
  onPin: (id: number) => void;
  onPreview: (src: string, group?: string[]) => void;
  onOpenProfile?: (email: string) => void;
  onVotePoll?: (post: FeedPost, optionId: number) => void;
  onEditPoll?: (post: FeedPost) => void;
  onSetClub?: (post: FeedPost, club: string | null) => void;
  onOpenClub?: (club: string) => void;
  onToggleFavorite?: (post: FeedPost) => void;
  onToggleBookmark?: (post: FeedPost) => void;
  onQuoteToChat?: (post: FeedPost) => void;
  /** 「ネタ帳に送る」(docs/neta-client-spec.md)。ログイン中だけ渡す。送れる URL がある投稿だけボタンを出す。 */
  onSendToNeta?: (post: FeedPost) => void;
  skipFirstDate?: boolean;
  renderReactionBar?: (postId: number, compact?: boolean) => React.ReactNode;
}) {
  // When the parent renders the topmost date separator itself (above the
  // "+" composer), skip the first in-feed separator to avoid duplication.
  let lastDate = skipFirstDate && groups.length > 0 ? groups[0].dateKey : "";
  const rendered: React.ReactNode[] = [];

  for (const g of groups) {
    // ---- Day separator ----
    if (g.dateKey !== lastDate) {
      lastDate = g.dateKey;
      const isToday = g.dateKey === jstDateKey(new Date().toISOString());
      rendered.push(
        <Group key={`sep-${g.dateKey}`} align="center" mt="md" mb={4}>
          <Divider style={{ flex: 1 }} />
          <Badge
            size="lg"
            variant={isToday ? "filled" : "light"}
            color={isToday ? "green" : "gray"}
            radius="xl"
            style={{ textTransform: "none", fontWeight: 600 }}
          >
            {jstDateLabel(g.dateKey)}
            {isToday ? "（今日）" : ""}
          </Badge>
          <Divider style={{ flex: 1 }} />
        </Group>
      );
    }

    // MUST be unique per ROOT post: two groups by the same author on the same
    // day would otherwise collide on the React key (`dateKey|authorId`),
    // which makes React mis-reconcile siblings when a comment floats a group
    // to the top — leaving a stale copy of the ORIGINAL card group and its
    // still-open comment box behind (the "original group + posting screen
    // remain" bug). Appending the root post id makes every key unique.
    const gkey = `${g.dateKey}|${g.authorId}|${g.posts[0].id}`;

    // Minimal grouping: no header/frame. A subtle green left-accent bar plus
    // tight inner spacing visually "chains" this author's consecutive posts
    // together, while a larger gap below separates them from the next author.
    // Between cards, a "+" button inserts an inline comment at that position.
    const firstOfGroup = rendered.length > 0;
    rendered.push(
      <Box
        key={gkey}
        data-post-id={g.posts[0].id}
        style={{
          // ★ 緑の左バーは廃止（drikin 2026-09-28）。15px を本文に回す。
          display: "flex",
          flexDirection: "column",
          gap: 8,
          marginTop: firstOfGroup ? 20 : 0,
          // Off-screen groups skip layout/paint until they come near the
          // viewport (a page holds 50+ groups with images and reply chains).
          // "auto" remembers each group's real height once it has been shown,
          // so scrolling back up does not jump.
          contentVisibility: "auto",
          containIntrinsicSize: "auto 420px",
        }}
      >
        {g.posts.map((post, i) => (
          <Fragment key={post.id}>
            {/* The author's own card. 💬 返信 opens the thread with the reply box;
             * "ささやく" still offers a quiet, in-place reply that does NOT bump the group to the top. */}
            <FeedPostCard
              post={post}
              auth={auth}
              mentionMembers={mentionMembers}
              searchQuery={searchQuery}
              avatarSrc={avatarSrc}
              isThreadRoot={false}
              // 💬 返信ボタンはカードではなく、最後のコメントの次に置く（下の「💬 返信」）。
              showReplyButton={false}
              reactionBar={renderReactionBar?.(post.id)}
              reactionBarSource={renderReactionBar}
              catalogVersion={catalogVersion}
              onOpenThread={onOpenThread}
              onOpenThreadReply={onOpenThreadReply}
              onReply={onReply}
              onWhisper={onWhisper}
              onEdit={onEdit}
              onDelete={onDelete}
              onPin={onPin}
              onPreview={onPreview}
              onOpenProfile={onOpenProfile}
              onVotePoll={onVotePoll}
              onEditPoll={onEditPoll}
              onSetClub={onSetClub}
              onOpenClub={onOpenClub}
              onToggleFavorite={onToggleFavorite}
              onToggleBookmark={onToggleBookmark}
              onQuoteToChat={onQuoteToChat}
              onSendToNeta={onSendToNeta}
            />
            {/* Interleaved comments = replies to this card, rendered right after
             * it so the position (between which cards) is preserved.
             * When 5+ replies, older middle ones are collapsed with a smooth
             * expand/collapse animation; the latest 3 stay visible at bottom. */}
            <CollapsibleReplies
              parentId={post.id}
              replies={post.replies ?? []}
              auth={auth}
              avatarSrc={avatarSrc}
              mentionMembers={mentionMembers}
              searchQuery={searchQuery}
              onOpenThread={onOpenThread}
              onOpenThreadReply={onOpenThreadReply}
              onReply={onReply}
              onWhisper={onWhisper}
              onEdit={onEdit}
              onDelete={onDelete}
              onPin={onPin}
              renderReactionBar={renderReactionBar}
              onPreview={onPreview}
              onOpenProfile={onOpenProfile}
            />
            {/* 💬 返信で開く、カードのすぐ下の返信欄（ささやくも選べる）。以前はカードの間のビーグルのアイコンで開いていたが、
             * 2026-11-08 オーナー「返信ボタンがついたから、カードの次にあるビーグルアイコンもいらない」で返信ボタンに一本化。 */}
            {/* 💬 返信: 最後のコメントの次に置き、押すとその場所に返信欄が開く（2026-11-08 オーナー「一番最後のコメントの次にある
             * 返信ボタンを押す感じ」）。返信欄を開いている間は隠す。 */}
            {!post.parentId && inlineReplyFor !== post.id && (
              <Group gap="xs" px={4} data-cx="feed-reply-button">
                <Button
                  size="xs"
                  variant="subtle"
                  color="blue"
                  leftSection={<span style={{ fontSize: "0.8125rem" }}>💬</span>}
                  onClick={() => onToggleInlineReply(post.id)}
                >
                  返信{post.replyCount ? ` (${post.replyCount})` : ""}
                </Button>
              </Group>
            )}
            {inlineReplyFor === post.id && (
              <InlineReplyBox
                postId={post.id}
                authorLabel={g.authorName}
                uploadImages={uploadImages}
                uploadVideo={uploadVideo}
                uploadAudio={uploadAudio}
                onSubmit={onInlineReplySubmit}
                onCancel={() => onToggleInlineReply(post.id)}
                onPreview={onPreview}
              />
            )}
          </Fragment>
        ))}
      </Box>
    );
  }

  if (rendered.length === 0) {
    return (
      <Paper p="xl" radius="md" withBorder>
        <Text ta="center" c="dimmed">
          まだ投稿がありません
        </Text>
      </Paper>
    );
  }
  return <>{rendered}</>;
});

// Optimistic feed mutation helpers (appendReplyLocal / parentInFeed /
// replaceReplyInFeed / removeReplyTemp) now live in @/lib/feed (pure + tested).

/**
 * Detect whether a draft contains meaningful Markdown structure (headings,
 * lists, blockquotes, code fences, bold, links). Used to auto-show a rendered
 * Markdown preview in the composer. A modest score threshold avoids false
 * positives on plain prose that merely contains a single `*` or a link.
 */
function detectMarkdown(raw: string): boolean {
  const text = raw ?? "";
  if (!text.trim()) return false;
  let score = 0;
  for (const line of text.split("\n")) {
    const l = line.trim();
    if (/^(#{1,6})\s+\S/.test(l)) score += 2; // heading
    else if (/^```/.test(l)) score += 2; // code fence
    else if (/^(\s*[-*+]\s+\S|\s*\d+\.\s+\S)/.test(l)) score += 1; // list item
    else if (/^>\s?/.test(l)) score += 1; // blockquote
    else if (/^(:?-{3,}|\*{3,}|_{3,})\s*$/.test(l)) score += 1; // horizontal rule
    else if (/\*\*[^*\n]+\*\*/.test(line)) score += 1; // bold
    else if (/\[[^\]\n]+\]\([^\s)]+\)/.test(line)) score += 1; // link
  }
  return score >= 2;
}

// Composer rendered when the top "+" is expanded. Owns its text/image/upload/
// posting state locally so that typing (or attaching images) does NOT re-render
// the entire page (which contains the full timeline feed) on every keystroke.
function ComposerPaper({
  auth,
  avatarSrc,
  displayName,
  mentionMembers,
  uploadImages,
  uploadVideo,
  uploadAudio,
  onPublish,
  onClose,
  onPreviewImage,
  onReplyTo,
  defaultClub,
}: {
  auth: { name?: string | null; email: string };
  avatarSrc?: string | null;
  displayName: string;
  mentionMembers?: MentionMember[];
  uploadImages: (
    files: FileList | null,
    current: string[],
    setter: (fn: (prev: string[]) => string[]) => void,
    setUp: (v: boolean) => void,
    setErr: (v: string) => void
  ) => Promise<void>;
  uploadVideo: (
    files: FileList | null,
    setUrl: (v: string) => void,
    setUp: (v: boolean) => void,
    setErr: (v: string) => void,
    clearPrev?: () => void
  ) => Promise<void>;
  uploadAudio: (
    files: FileList | null,
    setUrl: (v: string) => void,
    setUp: (v: boolean) => void,
    setErr: (v: string) => void,
    clearPrev?: () => void
  ) => Promise<void>;
  onPublish: (
    text: string,
    images: string[],
    videoUrl?: string | null,
    poll?: { question: string; options: string[]; durationHours: number } | null,
    audioUrl?: string | null,
    /** 手で選んだ部活（null = 自動で分類（AI））。docs/timeline-spec.md §10.2 */
    club?: string | null
  ) => Promise<void>;
  onClose: () => void;
  onPreviewImage: (src: string, group?: string[]) => void;
  /** 重複警告から「元の投稿に返信する」を選んだとき。投稿先を切り替える。 */
  onReplyTo?: (postId: number, authorName: string) => void;
  /** 部活で絞った一覧から開いたとき、その部活を初めから選んでおく（「自動で分類（AI）」にも戻せる）。 */
  defaultClub?: string | null;
}) {
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [video, setVideo] = useState<string | null>(null);
  const [videoUploading, setVideoUploading] = useState(false);
  const [audio, setAudio] = useState<string | null>(null);
  const [audioUploading, setAudioUploading] = useState(false);
  // アンケート（投票）ビルダー: pollDraft が非 null のときビルダーを表示
  const [pollDraft, setPollDraft] = useState<{
    options: string[];
    durationHours: number;
  } | null>(null);
  // 部活: null = 「自動で分類（AI）」（投稿後に AI が付ける）。選ぶと club_manual で自動分類しない（アプリと同じ・§10.2）。
  const validDefaultClub = defaultClub && activeClubDefs().some((c) => c.key === defaultClub) ? defaultClub : null;
  const [club, setClub] = useState<string | null>(validDefaultClub);
  // 開いたまま一覧の部活を切り替えたら、選択もそれに合わせる（描画中に前の値と比べる React の流儀。effect で
  // setState すると描画が二度走る）。手で選び直した分は、その後に一覧を切り替えたときだけ上書きする。
  const [prevDefaultClub, setPrevDefaultClub] = useState<string | null>(validDefaultClub);
  if (prevDefaultClub !== validDefaultClub) {
    setPrevDefaultClub(validDefaultClub);
    setClub(validDefaultClub);
  }
  const [proofreading, setProofreading] = useState(false);
  const AI_PROOFREAD_MIN = 500; // "AI校正" button enables >500 chars
  // 重複投稿の警告（drikin 2026-09-25）。投稿をブロックはせず、同じ話題が
  // 既にあれば「元の投稿に返信する」導線を出す。
  const [duplicates, setDuplicates] = useState<DuplicateCandidate[]>([]);
  const [dupDismissed, setDupDismissed] = useState(false);
  const dupCheckedRef = useRef<string>("");
  const [previewHidden, setPreviewHidden] = useState(false);
  const isMarkdown = detectMarkdown(text); // auto-show rendered preview when markdown detected
  const showPreview = isMarkdown && !previewHidden && text.trim().length > 0;
  const charCount = text.trim().length; // matches the AI校正 enable condition (>500)

  // 重複チェック（drikin 2026-09-25）。入力が落ち着いてから1回だけ問い合わせる。
  // 打鍵ごとに投げると無駄が多いので、本文が変わってから 700ms 待つ。
  // 同じ本文では再問い合わせしない（dupCheckedRef）。
  //
  // ★ 2段階で問い合わせる。速い層（動画ID/URL/本文一致/あいまい類似）は
  //   DB 内で完結するので即座に返る。AI による「同じニュース」判定は外部
  //   サイトの取得（実測 9.4秒）と LLM 呼び出しが入るため遅い。1本の
  //   リクエストで両方やると警告が出るまで最大10秒待たされるので、速い層を
  //   先に描画してから AI の結果を足す。
  useEffect(() => {
    const body = text.trim();
    // 短すぎる本文は判定材料にならない（「お疲れ様です」等で誤警告しない）。
    if (body.length < 4 || dupDismissed) {
      // 空のときは setState しない。打つたびに更新を予約すると、続けて打った 50 字目で React が #185 で止める（perf/typing.mjs）。
      if (duplicates.length > 0) setDuplicates([]);
      dupCheckedRef.current = ""; // 問い合わせ中の答えは捨てる。同じ本文を入れ直したら、もう一度聞く
      return;
    }
    if (dupCheckedRef.current === body) return;
    const timer = setTimeout(async () => {
      dupCheckedRef.current = body;
      const ask = async (phase: "fast" | "ai") => {
        const r = await fetch("/api/posts/duplicates", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: body, phase }),
        });
        if (!r.ok) return [];
        const d = await r.json().catch(() => ({}));
        return Array.isArray(d?.duplicates) ? d.duplicates : [];
      };
      try {
        // 速い層。ここで警告が出る。
        const fast = await ask("fast");
        // 本文が変わっていたら破棄する（古い結果で上書きしない）。
        if (dupCheckedRef.current !== body) return;
        setDuplicates(fast);
        // 速い層で確実な重複が見つかっているなら AI 層は不要。
        if (fast.length > 0) return;
        // AI 層。遅いので後から足す。
        const ai = await ask("ai");
        if (dupCheckedRef.current !== body) return;
        if (ai.length > 0) setDuplicates(ai);
      } catch {
        // 重複チェックの失敗で投稿を止めない。黙って諦める。
      }
    }, 700);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- duplicates は消すかどうかを見るだけ（変わっても問い合わせ直さない）
  }, [text, dupDismissed]);
  const fileRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLInputElement>(null);
  const audioRef = useRef<HTMLInputElement>(null);
  // Markdown auto-preview is DEBOUNCED: re-rendering the whole doc through
  // marked+sanitize on every keystroke heavy-handedly chokes on long text
  // (freezes / OS-kills the tab on mobile). Render only after ~250ms of idle,
  // which keeps long-input typing smooth while still auto-showing the preview.
  const [previewHtml, setPreviewHtml] = useState<string>("");
  const mentionMembersRef = useRef(mentionMembers);
  mentionMembersRef.current = mentionMembers;
  useEffect(() => {
    const want = isMarkdown && !previewHidden && text.trim().length > 0;
    if (!want) {
      if (previewHtml) setPreviewHtml(""); // 空のときは setState しない（上の重複チェックと同じ理由）
      return;
    }
    const t = setTimeout(() => {
      setPreviewHtml(
        mdToHtml(highlightKnownMentions(linkifyUserLinks(text), mentionMembersRef.current ?? []))
      );
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- previewHtml は消すかどうかを見るだけ
  }, [text, isMarkdown, previewHidden]);

  const onPick = (files: FileList | null) =>
    uploadImages(files, images, setImages, setUploading, (s) => setError(s));
  // Copy-paste image attachment: route clipboard images through the same
  // upload flow as the 📷 picker (respecting the 5-image cap in uploadImages).
  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = imagesFromPaste(e);
    if (files) {
      e.preventDefault();
      onPick(files);
    }
  };
  const removeImage = (i: number) => setImages((prev) => prev.filter((_, idx) => idx !== i));
  const onPickVideo = (files: FileList | null) =>
    uploadVideo(files, setVideo, setVideoUploading, (s) => setError(s));
  const removeVideo = () => setVideo(null);
  const onPickAudio = (files: FileList | null) =>
    uploadAudio(files, setAudio, setAudioUploading, (s) => setError(s));
  const removeAudio = () => setAudio(null);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    // 質問は投稿の本文で代替。本文が空なら投票は付けない。
    const poll =
      pollDraft &&
      text.trim().length > 0 &&
      pollDraft.options.filter((o) => o.trim().length > 0).length >= 3
        ? {
            question: text.trim(),
            options: pollDraft.options.map((o) => o.trim()).filter((o) => o.length > 0),
            durationHours: pollDraft.durationHours,
          }
        : null;
    if (
      (!text.trim() && images.length === 0 && !video && !audio) || // 本文/画像/動画/音声なし
      (pollDraft && !text.trim()) || // 投票付きで本文（質問）が空
      posting
    )
      return;
    // 投票付きは回答 3 つ以上・質問（本文）は 200 字まで（アプリと同じ。Enter でもボタンでも案内を出す）
    if (pollDraft && pollDraft.options.filter((o) => o.trim()).length < POLL_MIN_OPTIONS) {
      setError(`回答を${POLL_MIN_OPTIONS}つ以上入れてください`);
      return;
    }
    if (pollDraft && text.trim().length > POLL_QUESTION_MAX) {
      setError(`投票の質問（本文）は${POLL_QUESTION_MAX}字までです`);
      return;
    }
    const t = text;
    const imgs = images;
    const v = video;
    const a = audio;
    const c = club;
    const pd = pollDraft;
    setPosting(true);
    setError(null);
    setText("");
    setImages([]);
    setVideo(null);
    setAudio(null);
    setPollDraft(null);
    setClub(validDefaultClub);
    try {
      await onPublish(t, imgs, v, poll, a, c);
    } catch (err: any) {
      // 失敗したら入力を元に戻す（本文・画像・動画・音声・投票・部活）。打ち直さなくてよいように。
      setText(t);
      setImages(imgs);
      setVideo(v);
      setAudio(a);
      setPollDraft(pd);
      setClub(c);
      setError(err.message);
    } finally {
      setPosting(false);
    }
  };

  // AI校正 — send the draft to /api/posts/proofread and replace the input with
  // the corrected markdown. Enabled when the text exceeds AI_PROOFREAD_MIN chars.
  const handleProofread = async () => {
    if (text.trim().length <= AI_PROOFREAD_MIN || proofreading) return;
    setError(null);
    setProofreading(true);
    try {
      const r = await fetch("/api/posts/proofread", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bodyMd: text }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d?.error || "AI校正に失敗しました");
      setText(d?.markdown ?? "");
    } catch (err: any) {
      setError(err?.message || "AI校正に失敗しました");
    } finally {
      setProofreading(false);
    }
  };

  // Enter（物理キーボード）/ ⌘Enter で吠える。画面キーボードでは改行（docs/composer-keys.md）。
  const enterSends = useEnterSends();

  return (
    <Paper p="md" radius="md" withBorder shadow="sm">
      <Group align="flex-start" gap="sm" mb="xs">
        <Avatar src={avatarSrc} alt={displayName} radius="xl" size="md" color="green">
          {displayName.charAt(0).toUpperCase()}
        </Avatar>
        <Text fw={600} size="sm" c="inherit" style={{ flex: 1 }}>
          {auth.name || auth.email.split("@")[0]}
        </Text>
        <ActionIcon
          variant="subtle"
          color="gray"
          radius="xl"
          size="sm"
          aria-label="投稿フォームを閉じる"
          title="閉じる"
          onClick={onClose}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </ActionIcon>
      </Group>
      <form onSubmit={handleSubmit}>
        <MentionTextarea
          placeholder={pollDraft ? "投票の質問" : "今なにしてる？ (画像・動画投稿もできます)"}
          autosize
          minRows={2}
          autoFocus
          value={text}
          onChange={setText}
          onSend={() => void handleSubmit()}
          onPaste={handlePaste}
          onDropImages={onPick}
          mb="xs"
        />
        <Group justify="flex-end" gap={6} mb="sm">
          <Text size="xs" c={charCount >= AI_PROOFREAD_MIN ? "indigo" : "dimmed"} style={{ fontWeight: charCount >= AI_PROOFREAD_MIN ? 600 : undefined }}>
            {charCount}文字
          </Text>
          {charCount > 0 && charCount < AI_PROOFREAD_MIN && (
            <Text size="xs" c="dimmed">
              あと{AI_PROOFREAD_MIN - charCount}文字でAI校正が使えます
            </Text>
          )}
          {charCount >= AI_PROOFREAD_MIN && (
            <Text size="xs" c="indigo" style={{ fontWeight: 600 }}>
              AI校正が使えます
            </Text>
          )}
        </Group>
        {/* 重複投稿の警告（drikin 2026-09-25）。プレビューより上に出す —
         *  投稿する直前に目に入る位置でないと意味がない。 */}
        {!dupDismissed && duplicates.length > 0 && (
          <DuplicateWarning
            duplicates={duplicates}
            onReplyTo={(postId, authorName) => {
              // 投稿先をその投稿への返信に切り替える。本文はそのまま活かす。
              onReplyTo?.(postId, authorName);
              setDuplicates([]);
              setDupDismissed(true);
            }}
            onDismiss={() => {
              setDupDismissed(true);
              setDuplicates([]);
            }}
          />
        )}
        {showPreview && previewHtml && (
          <Box mb="sm" style={{ borderRadius: 8, background: "var(--bg-light, rgba(127,127,127,0.06))", padding: "0.6em 0.9em" }}>
            <Group justify="space-between" mb={4}>
              <Text size="xs" c="dimmed" style={{ fontWeight: 600 }}>
                👁 プレビュー
              </Text>
              <ActionIcon
                size="xs"
                variant="subtle"
                color="gray"
                aria-label="プレビューを隠す"
                title="プレビューを隠す"
                onClick={() => setPreviewHidden(true)}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </ActionIcon>
            </Group>
            <div
              className="post-body"
              dangerouslySetInnerHTML={{
                __html: previewHtml,
              }}
            />
          </Box>
        )}
        {images.length > 0 && (
          <Group gap="xs" mb="sm">
            {images.map((src, i) => (
              <Box key={i} style={{ position: "relative" }}>
                <Image
                  src={src}
                  width={72}
                  height={72}
                  fit="contain"
                  radius="md"
                  loading="lazy"
                  decoding="async"
                  style={{ cursor: "pointer" }}
                  onClick={() => onPreviewImage(src, images)}
                />
                <ActionIcon
                  size="sm"
                  variant="filled"
                  color="red"
                  radius="xl"
                  style={{ position: "absolute", top: -6, right: -6 }}
                  onClick={() => removeImage(i)}
                >
                  ×
                </ActionIcon>
              </Box>
            ))}
          </Group>
        )}
        {audio && (
          <Box mb="sm" style={{ position: "relative", width: "100%", maxWidth: 360 }}>
            <audio
              src={audio}
              controls
              preload="metadata"
              style={{ width: "100%", display: "block", borderRadius: 8 }}
            />
            <ActionIcon
              size="sm"
              variant="filled"
              color="red"
              radius="xl"
              style={{ position: "absolute", top: -6, right: -6 }}
              onClick={removeAudio}
            >
              ×
            </ActionIcon>
          </Box>
        )}
        {video && (
          <Box mb="sm" style={{ position: "relative", width: "100%", maxWidth: 360 }}>
            <video
              src={video}
              controls
              playsInline
              preload="metadata"
              style={{ width: "100%", display: "block", borderRadius: 8, background: "#000" }}
            />
            <ActionIcon
              size="sm"
              variant="filled"
              color="red"
              radius="xl"
              style={{ position: "absolute", top: -6, right: -6 }}
              onClick={removeVideo}
            >
              ×
            </ActionIcon>
          </Box>
        )}
        {pollDraft && (
          <Box
            mt="sm"
            p="sm"
            style={{
              background: "var(--bg-subtle)",
              borderRadius: 12,
              border: "1px solid var(--border-light)",
            }}
          >
            {/* スマホ幅では締切の列を次の行へ回す（「アンケート」「締切」を縦に割らない） */}
            <Group justify="space-between" mb={4} wrap="wrap" gap={4}>
              <Text size="sm" fw={700} style={{ whiteSpace: "nowrap" }}>アンケート</Text>
              <Group gap={4} wrap="nowrap" align="center" ml="auto">
                <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>締切</Text>
                {POLL_DURATIONS.map((h) => (
                  <Button
                    key={h}
                    size="compact-xs"
                    variant={pollDraft.durationHours === h ? "filled" : "subtle"}
                    color="green"
                    onClick={() => setPollDraft((p) => (p ? { ...p, durationHours: h } : p))}
                  >
                    {h}時間
                  </Button>
                ))}
                <ActionIcon size="sm" variant="subtle" color="gray" onClick={() => setPollDraft(null)} aria-label="アンケートをやめる" title="アンケートをやめる">
                  ✕
                </ActionIcon>
              </Group>
            </Group>
            <Text size="xs" c="dimmed" mb={6}>
              質問は投稿の本文になります。本文に投票の質問を書いてね。
            </Text>
            {text.trim().length > POLL_QUESTION_MAX && (
              <Text size="xs" c="red" mb={6} data-cx="poll-question-too-long">
                投票の質問（本文）は{POLL_QUESTION_MAX}字までです（いま{text.trim().length}字）
              </Text>
            )}
            <Stack gap={4}>
              {pollDraft.options.map((opt, i) => (
                <Group key={i} gap={6} wrap="nowrap">
                  <TextInput
                    size="xs"
                    flex={1}
                    placeholder={`回答 ${i + 1}`}
                    maxLength={POLL_LABEL_MAX}
                    value={opt}
                    onChange={(e) => {
                      const v = e.currentTarget.value; // 関数型更新の中で e.currentTarget を読まない（null クラッシュ防止）
                      setPollDraft((p) => {
                        if (!p) return p;
                        const o = [...p.options];
                        o[i] = v;
                        return { ...p, options: o };
                      });
                    }}
                    aria-label={`回答 ${i + 1}`}
                  />
                  <ActionIcon
                    size="sm"
                    variant="subtle"
                    color="gray"
                    disabled={pollDraft.options.length <= POLL_MIN_OPTIONS}
                    onClick={() =>
                      setPollDraft((p) =>
                        p ? { ...p, options: p.options.filter((_, idx) => idx !== i) } : p
                      )
                    }
                    aria-label={`回答 ${i + 1} を削除`}
                  >
                    ✕
                  </ActionIcon>
                </Group>
              ))}
            </Stack>
            <Button
              size="compact-xs"
              variant="subtle"
              color="green"
              mt={6}
              disabled={pollDraft.options.length >= POLL_MAX_OPTIONS}
              onClick={() => setPollDraft((p) => (p ? { ...p, options: [...p.options, ""] } : p))}
            >
              ＋ 回答を追加（{pollDraft.options.length}/{POLL_MAX_OPTIONS}）
            </Button>
            <Text size="xs" c="dimmed" mt={6}>
              投票は1人1回・締切まで回答を変更できます。
            </Text>
          </Box>
        )}
        {/* 部活（新しい投稿だけ・返信には出さない）。既定は「自動で分類（AI）」。アプリの ComposeSheet と同じ（§10.2）。 */}
        <Group gap={6} mt={8} mb={6} wrap="nowrap" style={{ minWidth: 0 }}>
          <Menu position="bottom-start" withinPortal shadow="md" width={240}>
            <Menu.Target>
              <Button
                size="compact-sm"
                variant={club ? "light" : "subtle"}
                color={club ? "green" : "gray"}
                aria-label="部活動を選択"
                data-cx="composer-club"
                style={{ maxWidth: "100%" }}
                rightSection={
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                }
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                  部活：{(club && clubLabel(club)) || "自動で分類（AI）"}
                </span>
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item onClick={() => setClub(null)} rightSection={club == null ? <Text c="green">✓</Text> : undefined}>
                自動で分類（AI）
              </Menu.Item>
              <Menu.Divider />
              <Menu.Label>部活動を選択</Menu.Label>
              {/* 部活は 30 前後あるので一覧の中でスクロール（PC でも画面の下まで伸ばさない） */}
              <div style={{ maxHeight: "min(40vh, 300px)", overflowY: "auto", overscrollBehavior: "contain" }} data-cx="composer-club-list">
                {activeClubDefs().map((c) => (
                  <Menu.Item key={c.key} onClick={() => setClub(c.key)} rightSection={club === c.key ? <Text c="green">✓</Text> : undefined}>
                    {c.name}
                  </Menu.Item>
                ))}
              </div>
            </Menu.Dropdown>
          </Menu>
        </Group>
        <Group justify="space-between">
          <Group gap="xs">
            <Button
              size="xs"
              variant="light"
              color="gray"
              loading={uploading}
              disabled={images.length >= 5}
              onClick={() => fileRef.current?.click()}
            >
              📷 {images.length}/5
            </Button>
            <Button
              size="xs"
              variant="light"
              color="gray"
              loading={videoUploading}
              disabled={!!video}
              onClick={() => videoRef.current?.click()}
            >
              🎬 動画
            </Button>
            <Button
              size="xs"
              variant="light"
              color="gray"
              loading={audioUploading}
              disabled={!!audio}
              onClick={() => audioRef.current?.click()}
            >
              🎵 音声
            </Button>
            <Button
              size="xs"
              variant={pollDraft ? "light" : "subtle"}
              color={pollDraft ? "green" : "gray"}
              onClick={() => {
                setPollDraft((prev) =>
                  prev
                    ? null
                    : { options: Array(POLL_MIN_OPTIONS).fill(""), durationHours: 24 }
                );
              }}
              aria-pressed={!!pollDraft}
            >
              {pollDraft ? "投票を外す" : "投票を追加"}
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                onPick(e.target.files);
                e.target.value = "";
              }}
            />
            <input
              ref={videoRef}
              type="file"
              accept="video/mp4,video/webm,video/quicktime"
              hidden
              onChange={(e) => {
                onPickVideo(e.target.files);
                e.target.value = "";
              }}
            />
            <input
              ref={audioRef}
              type="file"
              accept="audio/*"
              hidden
              onChange={(e) => {
                onPickAudio(e.target.files);
                e.target.value = "";
              }}
            />
            {enterSends && (
              <Text size="xs" c="dimmed">
                Enter で吠える・⇧Enter 改行
              </Text>
            )}
          </Group>
          <Group gap="xs">
            <Button
              size="xs"
              variant="light"
              color="indigo"
              loading={proofreading}
              disabled={text.trim().length <= AI_PROOFREAD_MIN || posting || uploading || videoUploading}
              onClick={handleProofread}
              title={
                text.trim().length > AI_PROOFREAD_MIN
                  ? "AIが本文をMarkdownで校正します"
                  : `AI校正は${AI_PROOFREAD_MIN}文字以上で利用できます`
              }
              leftSection={
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
                </svg>
              }
            >
              AI校正
            </Button>
            <Button
              type="submit"
              size="sm"
              color="green"
              loading={posting}
              disabled={
                (!text.trim() && images.length === 0 && !video && !audio) || // 内容なし
                // 投票付きは本文（質問）が要り、200 字まで。回答が 3 つ未満のときは押せて「回答を3つ以上入れてください」を出す
                (pollDraft && (!text.trim() || text.trim().length > POLL_QUESTION_MAX)) ||
                uploading ||
                videoUploading ||
                audioUploading
              }
            >
              吠える
            </Button>
          </Group>
        </Group>
      </form>
      {error && (
        <Text size="sm" mt="sm" c="red">
          {error}
        </Text>
      )}
    </Paper>
  );
}

/**
 * iOS-only custom "pull to refresh" for the timeline.
 *
 * On Android Chrome the browser's native pull-to-refresh already reloads the
 * page, so we leave it alone here. On iOS (Safari browser AND standalone PWA)
 * the native gesture is either missing (standalone) or flaky, so we implement
 * our own: pulling down while the window is at the top reveals a pill
 * indicator, and releasing past the threshold calls onRefresh() (a feed
 * reload). We preventDefault only while actively pulling so our gesture
 * replaces Safari's rubber-band/bounce instead of doubling up with it, and we
 * never interfere with vertical scrolling once scrollY > 0.
 */
function PullToRefresh({
  onRefresh,
  active = true,
}: {
  onRefresh: () => void | Promise<void>;
  active?: boolean;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const barRef = useRef<HTMLDivElement | null>(null);
  const startY = useRef<number | null>(null);
  // ★ 横方向の開始位置。横スクロールする帯の上で引っ張りを誤発動させないため、
  //   `|dy| > |dx|` の判定に使う（リュー 2026-09-26 のバグ）。
  const startX = useRef<number>(0);
  const pulling = useRef(false);
  const pullPx = useRef(0);
  const refreshingRef = useRef(false);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  const MAX = 110;
  const THRESH = 64;

  const applyPull = (px: number) => {
    pullPx.current = px;
    const el = barRef.current;
    if (!el) return;
    if (px <= 0) {
      el.style.transform = "translateY(-70px)";
      el.style.opacity = "0";
      return;
    }
    el.style.transform = `translateY(${-70 + Math.min(px, MAX)}px)`;
    el.style.opacity = String(Math.min(1, px / 44));
  };

  const finishRefresh = () => {
    refreshingRef.current = false;
    setRefreshing(false);
    applyPull(0);
  };

  useEffect(() => {
    // ★ iPad の Safari は UA で `Macintosh` を名乗る（iPadOS 13 以降）。
    //   `/iPad|iPhone|iPod/` だけでは iPad を検出できず、この機能が
    //   丸ごと動かなかった（のぶさん 2026-09-25「iPadだとPull-to-Refreshしても
    //   更新されない」）。実測: iPad Safari の UA は
    //   `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ... Safari/605.1.15`
    //   で、`isIOS` が false になっていた。
    //
    //   正しい判定は「Mac を名乗るがタッチ対応」= iPad。
    //   `maxTouchPoints > 1` がその目印（実機の Mac は 0、iPad は 5）。
    //   ★ ヘッドレスの検証では maxTouchPoints が 1 になることがあるので、
    //     `> 1` ではなく `> 0` で見る（実機 Mac は 0 なので誤検出しない）。
    const ua = navigator.userAgent as string;
    const isIPadOS = /Macintosh/.test(ua) && navigator.maxTouchPoints > 0;
    const isIOS =
      (/iPad|iPhone|iPod/.test(ua) || isIPadOS) && !(window as any).MSStream;
    if (!active || !isIOS) return;

    // ★ iOS の Chrome（CriOS）はネイティブの引っ張り更新を持っているので、
    //   カスタム実装を無効化してブラウザに任せる（drikin 2026-09-27
    //   「iOSのChromeならネイティブ対応できるはず」）。
    //
    //   理由: ネイティブはブラウザ最適化されたコードで動くので、JS で touch
    //   イベントを処理するより軽い。自前実装はバグの温床でもある（実際に
    //   部活バーの横スクロールを殺すバグを出した）。
    //
    //   ★ Safari は残す。iOS Safari の standalone PWA（ホーム画面追加）では
    //     Apple がネイティブの引っ張り更新を**明示的に無効化**しているため、
    //     カスタムが無いと引っ張り更新が使えなくなる。
    //     Chrome は standalone にならない（常に通常タブ）のでネイティブが効く。
    //
    //   UA の見分け方: iOS Chrome は `CriOS/` を含む。
    //     例: Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)
    //         AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/119.0.6045.109
    //         Mobile/15E148 Safari/604.1
    //   Edge も同様に `EdgiOS/` を含む（Chromium ベースなのでネイティブあり）。
    const isIOSChrome = /CriOS|EdgiOS|FxiOS/.test(ua);
    if (isIOSChrome) return;

    // ★ 横スクロールする要素（部活バー）の上では引っ張りを発動させない。
    //   ここで preventDefault すると**横スクロールが死ぬ**（リュー 2026-09-26）。
    //   タッチ対象から親に遡り、横に溢れていて overflow-x が auto/scroll の
    //   要素があれば「横スクロールの領分」と判断する。
    const inHScrollable = (t: EventTarget | null) => {
      let el = t as HTMLElement | null;
      while (el && el !== document.body) {
        if (el.scrollWidth > el.clientWidth + 4) {
          const ox = getComputedStyle(el).overflowX;
          if (ox === "auto" || ox === "scroll") return true;
        }
        el = el.parentElement;
      }
      return false;
    };

    const onTouchStart = (e: TouchEvent) => {
      // ★ 引っ張り開始時に「上端にいるか」を判定する。`window.scrollY > 0` だけ
      //   だと、standalone（ホーム画面に追加した PWA）で**リロード後にスクロール
      //   位置が復元された状態**では常に > 0 になり、ジェスチャーが一切効かない
      //   （のぶさん 2026-09-26「ベーグルをホーム画面に保存するとwebアプリ扱いに
      //   なるらしく、その場合だとPull-to-Refreshされない様です」）。
      //
      //   1px の丸め誤差でも死ぬので、許容を 2px 持たせる。
      if (refreshingRef.current || window.scrollY > 2) {
        startY.current = null;
        return;
      }
      // ★ 横スクロールする帯の上では引っ張りを始めない。開始点で弾いておくと、
      //   以降の touchmove で preventDefault が掛からない（リュー 2026-09-26）。
      if (inHScrollable(e.target)) {
        startY.current = null;
        return;
      }
      startY.current = e.touches[0].clientY;
      startX.current = e.touches[0].clientX;
      pulling.current = false;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (startY.current === null) return;
      if (window.scrollY > 2) {
        startY.current = null;
        pulling.current = false;
        applyPull(0);
        return;
      }
      // ★ 横スクロールする帯の上では引っ張りを中断する（リュー 2026-09-26）。
      if (inHScrollable(e.target)) {
        startY.current = null;
        pulling.current = false;
        applyPull(0);
        return;
      }
      const dy = e.touches[0].clientY - startY.current;
      const dx = e.touches[0].clientX - startX.current;
      // ★ 横方向が主なら引っ張りではない。`dy > 0` だけで preventDefault すると、
      //   **横ドラッグでも指はわずかに下に動く**ため条件が成立し、部活バーの
      //   ネイティブ横スクロールが殺される（リュー 2026-09-26 のバグの本体）。
      if (Math.abs(dy) <= Math.abs(dx)) {
        pulling.current = false;
        applyPull(0);
        return;
      }
      if (dy > 0 && !refreshingRef.current) {
        pulling.current = true;
        if (e.cancelable) e.preventDefault();
        applyPull(dy);
      } else {
        pulling.current = false;
        applyPull(0);
      }
    };
    const onTouchEnd = () => {
      const p = pulling.current;
      startY.current = null;
      pulling.current = false;
      if (p && pullPx.current >= THRESH && !refreshingRef.current) {
        refreshingRef.current = true;
        setRefreshing(true);
        applyPull(MAX); // pin the pill visible while loading
        Promise.resolve(onRefreshRef.current()).finally(finishRefresh);
      } else {
        applyPull(0);
      }
    };

    // ★ リスナーは window と document の両方に張る。
    //   iOS の standalone（ホーム画面に追加した PWA）では、タッチイベントが
    //   window まで上がらず document で止まることがある。window だけに張ると
    //   **standalone でだけジェスチャーが死ぬ**（のぶさん 2026-09-26 の続報）。
    //
    //   ★ 同じイベントが両方をバブリングで通るので、**二重処理を明示的に防ぐ**。
    //     処理済みイベントを WeakSet で覚える（イベントは使い捨てなので
    //     WeakSet ならリークしない）。
    const seen = new WeakSet<Event>();
    const once = <T extends Event>(fn: (e: T) => void) => (e: T) => {
      if (seen.has(e)) return;
      seen.add(e);
      fn(e);
    };
    const ts = once(onTouchStart);
    const tm = once(onTouchMove);
    const te = once(onTouchEnd);

    const targets: (Window | Document)[] = [window, document];
    for (const t of targets) {
      t.addEventListener("touchstart", ts as EventListener, { passive: true });
      t.addEventListener("touchmove", tm as EventListener, { passive: false });
      t.addEventListener("touchend", te as EventListener);
    }
    return () => {
      for (const t of targets) {
        t.removeEventListener("touchstart", ts as EventListener);
        t.removeEventListener("touchmove", tm as EventListener);
        t.removeEventListener("touchend", te as EventListener);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  return (
    <div
      ref={barRef}
      aria-hidden="true"
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        display: "flex",
        justifyContent: "center",
        pointerEvents: "none",
        zIndex: 9999,
        transform: "translateY(-70px)",
        opacity: 0,
        transition: "opacity 0.15s ease",
      }}
    >
      <Paper
        radius="xl"
        p="xs"
        withBorder
        shadow="lg"
        style={{
          background: "var(--bg-surface)",
          display: "flex",
          alignItems: "center",
          gap: 8,
          paddingLeft: 14,
          paddingRight: 14,
        }}
      >
        <Loader size="xs" color="green" />
        <Text size="xs" fw={600}>
          {refreshing ? "更新中…" : "引っ張って更新"}
        </Text>
      </Paper>
    </div>
  );
}

// 中央の枠（タイムライン・チャットを出す枠）を使う画面。ここ以外ではチャットは描かれない。
const CENTER_NAVS = ["feed", "gallery", "news", "episodes"];

export default function Home() {
  const [auth, setAuth] = useState<null | {
    userId: string;
    email: string;
    isAdmin?: boolean;
    name?: string | null;
    avatar?: string | null;
  }>(null);
  // Mirror of `auth` for effects that must NOT re-run when the auth object
  // identity changes (e.g. the SSE stream: `setAuth` is called with a fresh
  // object literal on every profile save, which would otherwise tear down and
  // recreate the EventSource and re-fire every panel reload).
  const authRef = useRef<null | { userId: string; email: string; isAdmin?: boolean; name?: string | null; avatar?: string | null }>(null);
  authRef.current = auth;
  // 🍻 オフ会: 「話す人・始めた人が自分か」（終了ボタン・後勝ちで替わられたか）を決めるのに使う。
  useEffect(() => setOffkaiUserId(auth?.userId ?? null), [auth?.userId]);
  const [checking, setChecking] = useState(true);
  // The sign-in check could not get an answer (network down, timed out, 5xx after retries) — not "signed out".
  const [authFailed, setAuthFailed] = useState(false);
  // チャットの上に機能を重ねる新しい形（docs/chat-overlay-spec.md、CHAT_OVERLAY_ENABLED）。false = 今までの段。
  const [chatOverlay, setChatOverlay] = useState(false);

  const [email, setEmail] = useState("");
  // Sign-in is two steps: mail a code + link (/api/auth/request), then the code
  // here or the link in the mail (/api/auth/verify).
  const [loginStep, setLoginStep] = useState<"email" | "code">("email");
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // ---- Dark mode toggle ----
  const { colorScheme, toggleColorScheme } = useMantineColorScheme();
  const isDark = colorScheme === "dark";
  // ---- 文字サイズ（小・中・大・特大）----
  // iOS の PWA（standalone）ではブラウザの文字サイズ設定が効かないため、
  // アプリ内で選べるようにする。html の data-font-size を切り替えると
  // globals.css の html[data-font-size] が font-size を変え、rem ベースの
  // 全体が追従する。SSR 時は "md" で描画し、マウント後に保存値を適用する
  // （localStorage は SSR で読めないため。ハイドレーション不一致を避ける）。
  const [fontSize, setFontSize] = useState<FontSize>("md");
  useEffect(() => {
    const stored = readStoredFontSize();
    setFontSize(stored);
    applyFontSize(stored);
  }, []);
  const changeFontSize = (size: FontSize) => {
    setFontSize(size);
    applyFontSize(size);
    try {
      localStorage.setItem(BGURU_FONT_SIZE_KEY, size);
    } catch {}
  };
  // ---- Auto unread highlight on/off (persisted, default ON) ----
  // ★ readStore 全体ではなく ON/OFF だけを読む。既読が付くたびに全体の値が替わるので、続きの投稿を小分けに
  //   描いている途中で既読が付くと、React がずれとみなして一息に描き直してしまう（2026-12-25）。
  const autoUnreadOn = useUnreadEnabled();

  const [activeNav, setActiveNav] = useState("feed");
  const [navOpened, setNavOpened] = useState(false);
  const [asideOpened, setAsideOpened] = useState(false);
  // Mirror of `navOpened` for the edge-swipe listener. The listener is
  // registered once (empty dep array) so it cannot close over fresh state;
  // reading a ref keeps it correct without re-registering on every toggle.
  const navOpenedRef = useRef(false);
  navOpenedRef.current = navOpened;
  const asideOpenedRef = useRef(false);
  asideOpenedRef.current = asideOpened;
  // Header auto-hide on scroll (drikin 2026-09-27: 「スクロール時にトップの
  // ヘッダーが隠せて、よりスマートになります」). Hidden while scrolling down,
  // shown again the moment the user scrolls up or reaches the top.
  const [headerHidden, setHeaderHidden] = useState(false);
  // ★ The header must come back the moment a drawer opens, even if the page is
  //   scrolled down. The drawer starts at 56px (below the header's slot), so if
  //   the header stays hidden there is a 56px dead strip at the top of the
  //   drawer with nothing in it — and no visible way to close it
  //   (drikin 2026-09-27: 「スクロールした後のサイドバーの表示が変」).
  //   The scroll handler already refuses to HIDE while a drawer is open, but it
  //   cannot un-hide one that was already hidden before the drawer opened.
  useEffect(() => {
    if (navOpened || asideOpened) setHeaderHidden(false);
  }, [navOpened, asideOpened]);

  // ---- Timeline search ----
  const [searchQuery, setSearchQuery] = useState("");
  const [searchActive, setSearchActive] = useState(false);
  const searchQueryRef = useRef("");
  searchQueryRef.current = searchQuery;

  // ---- Admin-managed external-link menu (sidebar bookmarks) ----
  const [menuLinks, setMenuLinks] = useState<MenuLinkItem[]>([]);
  const [linkModal, setLinkModal] = useState<{
    open: boolean;
    editingId: number | null;
    label: string;
    icon: string;
    href: string;
  }>({ open: false, editingId: null, label: "", icon: "🔗", href: "" });
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [linkSaving, setLinkSaving] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  const isAdminAuth = !!auth?.isAdmin;
  const loadMenuLinks = useCallback(() => {
    // cache: "no-store" — the GET list is re-read right after add/edit/delete,
    // so the sidebar must always reflect the latest state (never a stale copy).
    fetch("/api/menu-links", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (d && Array.isArray(d.links)) setMenuLinks(d.links);
      })
      .catch(() => {});
  }, []);
  const openAddLink = () =>
    setLinkModal({ open: true, editingId: null, label: "", icon: "🔗", href: "" });
  const openEditLink = (lk: MenuLinkItem) =>
    setLinkModal({
      open: true,
      editingId: lk.id,
      label: lk.label,
      icon: lk.icon,
      href: lk.href,
    });
  const saveLink = async () => {
    setLinkSaving(true);
    setLinkError(null);
    try {
      if (!linkModal.label.trim() || !linkModal.href.trim()) {
        setLinkError("ラベルとURLは必須です");
        return;
      }
      const path = linkModal.editingId
        ? `/api/menu-links/${linkModal.editingId}`
        : "/api/menu-links";
      const method = linkModal.editingId ? "PATCH" : "POST";
      const res = await fetch(path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: linkModal.label,
          icon: linkModal.icon,
          href: linkModal.href,
        }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "保存に失敗しました");
      await loadMenuLinks();
      setLinkModal((m) => ({ ...m, open: false }));
    } catch (e: any) {
      setLinkError(e.message || "保存に失敗しました");
    } finally {
      setLinkSaving(false);
    }
  };
  const removeLink = async (id: number) => {
    const res = await fetch(`/api/menu-links/${id}`, { method: "DELETE" });
    const d = await res.json();
    if (!res.ok) {
      setLinkError(d.error || "削除に失敗しました");
      return;
    }
    setConfirmDeleteId(null);
    await loadMenuLinks();
  };

  // ---- Feed state ----
  const [feedPosts, setFeedPosts] = useState<FeedPost[]>([]);
  const [feedLoading, setFeedLoading] = useState(true);
  // The last feed load failed (network, 5xx): say so instead of "no posts yet" (2026-12-07 review).
  const [feedError, setFeedError] = useState(false);
  const [feedLoadingMore, setFeedLoadingMore] = useState(false);
  // 続きが届いて、まだ画面に出ていない間だけ true（小分けに描くので少し間がある）。出たら読み込み中と一緒に外れる。
  const feedDrawingRef = useRef(false);
  useEffect(() => {
    if (!feedLoadingMore) feedDrawingRef.current = false;
  }, [feedLoadingMore]);
  const [feedHasMore, setFeedHasMore] = useState(true);
  // Active pins, shown in the right sidebar summary panel (FIFO order).
  const [pinnedPosts, setPinnedPosts] = useState<FeedPost[]>([]);
  const [pinnedLoading, setPinnedLoading] = useState(false);
  // Hot topics: top active root posts in the last 7 days (right sidebar).
  const [hotPosts, setHotPosts] = useState<FeedPost[]>([]);
  const [hotLoading, setHotLoading] = useState(false);
  // Trend keywords (right sidebar): AI search keywords from last 24h, 6h refresh.
  const [trendKeywords, setTrendKeywords] = useState<
    { keyword: string; rank: number; hits: number }[]
  >([]);
  // Post currently being jumped-to from a right-sidebar card (feeds the card's
  // loading indicator while it pages back to fetch the post).
  const [scrollingPostId, setScrollingPostId] = useState<number | null>(null);
  // Post auto-scroll/highlight ref removed (2026-08-17): posting never
  // auto-scrolls the timeline per user request.
  const feedCursorRef = useRef<string | null>(null);
  // loadFeed の連番。絞り込みを素早く切り替えると（通知ジャンプで activeNav の
  // effect と selectClub が同時に読む等）応答の順序が入れ替わり、古い条件の一覧が
  // 後勝ちで上書きする。最新の読み込み以外の応答は捨てる。
  const feedSeqRef = useRef(0);
  const feedAbortRef = useRef<AbortController | null>(null); // the newest first-page request (a newer one aborts it)
  const feedSentinelRef = useRef<HTMLDivElement | null>(null);
  // Composer collapsed to a small "+" by default (clean timeline); opens into the full form on click.
  const [composerOpen, setComposerOpen] = useState(false);

  // ---- Dori News state ----
  const [dnArticles, setDnArticles] = useState<DrinewsArticle[]>([]);
  const [dnLoading, setDnLoading] = useState(false);
  const [dnIsDrikin, setDnIsDrikin] = useState(false);
  const [dnSelected, setDnSelected] = useState<DrinewsArticle | null>(null);
  const [dnComments, setDnComments] = useState<DrinewsComment[]>([]);
  const [dnEditing, setDnEditing] = useState<DrinewsArticle | null>(null); // article being authored
  const [dnEditorTitle, setDnEditorTitle] = useState("");
  const [dnEditorMd, setDnEditorMd] = useState("");
  const [dnSaving, setDnSaving] = useState(false);
  const [dnCommentText, setDnCommentText] = useState("");
  const [dnPostingComment, setDnPostingComment] = useState(false);
  const [dnError, setDnError] = useState<string | null>(null);
  const [dnProofreading, setDnProofreading] = useState(false);
  const [dnEditorHeaderImage, setDnEditorHeaderImage] = useState<string | null>(null);
  const [dnUploadingHeader, setDnUploadingHeader] = useState(false);

  // ---- Feed edit/delete state ----
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  // Lightbox navigation + zoom: `previewImages` is the group the current image
  // belongs to (so left/right & swipe move within it); `previewScale`/`previewPan`
  // drive pinch-zoom & pan.
  const [previewImages, setPreviewImages] = useState<string[]>([]);
  const [previewScale, setPreviewScale] = useState(1);
  const [previewPan, setPreviewPan] = useState({ x: 0, y: 0 });
  // How far the picture has been pulled down (swipe down closes it, like the apps'
  // photo viewers; drikin 2026-10-30). 0 while not pulling.
  const [previewDrag, setPreviewDrag] = useState(0);
  // Pinch / pan / swipe gesture bookkeeping for the lightbox.
  const lbPointers = useRef(new Map<number, { x: number; y: number }>());
  const lbGesture = useRef({
    startDist: 0,
    startScale: 1,
    startX: 0,
    startY: 0,
    startT: 0,
    startPan: { x: 0, y: 0 },
    mode: "none" as "none" | "pinch" | "pan" | "tap" | "dismiss",
  });
  // Open the full-screen lightbox, remembering the surrounding image group so
  // keyboard arrows / swipes can switch between images.
  const openPreview = useCallback((src: string, group?: string[]) => {
    setPreviewImages(group && group.length ? group : [src]);
    setPreviewScale(1);
    setPreviewPan({ x: 0, y: 0 });
    setPreviewDrag(0);
    setPreviewImage(src);
  }, []);
  const navigatePreview = useCallback(
    (delta: number) => {
      const cur = previewImage;
      if (!cur) return;
      const group = previewImages.length ? previewImages : [cur];
      const idx = group.indexOf(cur);
      if (idx === -1) return;
      const next = group[(idx + delta + group.length) % group.length];
      setPreviewScale(1);
      setPreviewPan({ x: 0, y: 0 });
      setPreviewImage(next);
    },
    [previewImage, previewImages]
  );
  const [editingPost, setEditingPost] = useState<FeedPost | null>(null);
  const [editText, setEditText] = useState("");
  // 物理キーボード（Enter で送信）なら true — 入力欄のヒントの出し分け（docs/composer-keys.md）。
  const enterSends = useEnterSends();
  const [editImages, setEditImages] = useState<string[]>([]);
  // At most one audio attachment on the edit modal (mirrors the composer).
  const [editAudio, setEditAudio] = useState<string | null>(null);
  const [editAudioUploading, setEditAudioUploading] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<FeedPost | null>(null);
  // 「ネタ帳に送る」の確認の画面
  const [netaPost, setNetaPost] = useState<FeedPost | null>(null);
  const [netaUrls, setNetaUrls] = useState<string[]>([]);
  const [netaUrl, setNetaUrl] = useState("");
  const [netaTitle, setNetaTitle] = useState("");
  const [netaDesc, setNetaDesc] = useState("");
  const [netaSending, setNetaSending] = useState(false);
  const [netaError, setNetaError] = useState<string | null>(null);
  const [netaDone, setNetaDone] = useState(false);
  // URL から題名と一言を補完する（空いている欄だけ。ドリキン 2026-11-16「オリジナルのネタ帳の補完を復活」）。
  const netaAuto = useNetaUrlInfo(netaUrl, { setTitle: setNetaTitle, setDescription: setNetaDesc }, { enabled: !!netaPost && !netaDone });
  const [netaSentSite, setNetaSentSite] = useState("https://bsm.backspace.fm/neta");
  const [savingEdit, setSavingEdit] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // ---- Profile timeline view ----
  // `profileUserId` holds the opaque public user id (never an email). Legacy
  // `#/user/<email>` links still resolve because the server's
  // `resolveEmailSegment` accepts either segment.
  const [profileUserId, setProfileUserId] = useState<string | null>(null);
  const [profileData, setProfileData] = useState<ProfileData | null>(null);
  const [profilePosts, setProfilePosts] = useState<FeedPost[]>([]);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileHasMore, setProfileHasMore] = useState(false);
  const [profileBefore, setProfileBefore] = useState<string | null>(null);
  const profileUserIdRef = useRef<string | null>(null);
  profileUserIdRef.current = profileUserId;
  const [profileLoad] = useState(createLatestOnly); // 離れた後や次の人を開いた後の返事を捨てる
  // ---- Profile edit modal ----
  const [editingProfile, setEditingProfile] = useState(false);
  const [profileForm, setProfileForm] = useState({ displayName: "", bio: "", headerImage: "" });
  const [profileLinks, setProfileLinks] = useState<{ label: string; href: string }[]>([]);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileUploading, setProfileUploading] = useState(false);
  const profileHeaderRef = useRef<HTMLInputElement>(null);
  // 自分で上げるアイコン（/api/profile/avatar）。null = まだ聞いていない
  const profileAvatarRef = useRef<HTMLInputElement>(null);
  const [avatarCustom, setAvatarCustom] = useState<boolean | null>(null);
  const [avatarCrop, setAvatarCrop] = useState<{ url: string } | null>(null);
  const [avatarUploading, setAvatarUploading] = useState(false);
  // Header-image banner crop editor (drag-to-pan + zoom, then crop+resize)
  const [cropModalOpen, setCropModalOpen] = useState(false);
  const [cropSource, setCropSource] = useState<{ url: string; file: File } | null>(null);

  // ---- Reply / thread state ----
  const [replyText, setReplyText] = useState("");
  const replyTextRef = useRef(replyText);
  replyTextRef.current = replyText;
  const sendingRepliesRef = useRef(new Set<number>()); // 送信中の仮の返信の id
  const [replying, setReplying] = useState<'comment' | 'whisper' | false>(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [threadPost, setThreadPost] = useState<FeedPost | null>(null);
  const [threadReplies, setThreadReplies] = useState<FeedPost[]>([]);
  const [threadLoading, setThreadLoading] = useState(false);
  // 🔕 この投稿の続きを知らせるか（投稿者と返信した人だけ。サーバの返事が来るまで null）。
  const [threadNotify, setThreadNotify] = useState<{ postId: number; n: ThreadNotify } | null>(null);
  // 遅い通信で、閉じた後や次の投稿を開いた後に届いた返事が画面を変えないようにする
  // （戻ったのに投稿がひとりでに開き直していた、2026-12-25）。閉じるときは必ず leaveThread を通す。
  const [threadLoad] = useState(createLatestOnly);
  const leaveThread = useCallback(() => {
    threadLoad.cancel();
    setThreadPost(null);
    setThreadReplies([]);
    setThreadLoading(false);
  }, [threadLoad]);
  const [threadReplyBoxOpen, setThreadReplyBoxOpen] = useState(false);
  // Whisper mode for the thread reply box (is_whisper => no timeline bump).
  const [threadWhisper, setThreadWhisper] = useState(false);

  // X-style keyboard navigation: the post currently under keyboard focus.
  const [kbdCursorId, setKbdCursorId] = useState<number | null>(null);
  // Hold the latest action handlers so the singleton keydown listener never
  // reads a stale closure (these plain fns are recreated every render).
  const kbdRef = useRef<{
    openThread: (id: number) => void;
    openThreadReply: (id: number) => void;
    closeThread: () => void;
    openComposer: () => void;
    hasThread: boolean;
  } | null>(null);
  // Inline "insert between cards" reply state (timeline group comments).
  // NOTE: the inline box's TEXT/IMAGE/UPLOAD state lives inside InlineReplyBox
  // (self-contained, like ComposerPaper) so typing there no longer re-renders
  // the whole page. Only the open/guard state lives at the page root.
  const [inlineReplyFor, setInlineReplyFor] = useState<number | null>(null);
  const [inlineReplying, setInlineReplying] = useState<'comment' | 'whisper' | false>(false);

  // Image attachments for replies (thread just the thread box; the inline box
  // owns its own images locally).
  const [threadReplyImages, setThreadReplyImages] = useState<string[]>([]);
  const [threadUploading, setThreadUploading] = useState(false);
  // At most one video attachment on the thread reply box.
  const [threadReplyVideo, setThreadReplyVideo] = useState<string | null>(null);
  const [threadVideoUploading, setThreadVideoUploading] = useState(false);
  // At most one audio attachment on the thread reply box.
  const [threadReplyAudio, setThreadReplyAudio] = useState<string | null>(null);
  const [threadAudioUploading, setThreadAudioUploading] = useState(false);

  // ---- Mobile keyboard detection ----
  // When the virtual keyboard opens on mobile, visualViewport shrinks.
  // We switch modals from centered to top-aligned so the input stays visible.
  const [kbOpen, setKbOpen] = useState(false);
  // 新しいデザインのスマホの下のタブは、キーボードが出ている間だけ隠す（globals.css の html[data-kb]）。
  // 入力欄のフォーカスで決めると、Android の戻るでキーボードだけ閉じたときにタブが戻らない。
  useEffect(() => {
    if (kbOpen) document.documentElement.dataset.kb = "1";
    else delete document.documentElement.dataset.kb;
  }, [kbOpen]);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const check = () => {
      // Keyboard is shown when the visual viewport is meaningfully shorter
      // than the layout viewport.
      const delta = window.innerHeight - vv.height;
      setKbOpen(delta > 120);
    };
    check();
    vv.addEventListener("resize", check);
    window.addEventListener("resize", check);
    return () => {
      vv.removeEventListener("resize", check);
      window.removeEventListener("resize", check);
    };
  }, []);

  const editFileRef = useRef<HTMLInputElement>(null);
  const editAudioRef = useRef<HTMLInputElement>(null);

  // ---- Notifications state ----
  const [notifications, setNotifications] = useState<any[]>([]);
  // ---- Web Push (自動新着通知) state ----
  const [pushSupported, setPushSupported] = useState(false);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [notifUnread, setNotifUnread] = useState(0);

  const displayName = auth?.name || auth?.email?.split("@")[0] || "";
  // @メンションの見た目に使う「会員だと分かった人」。全員の一覧は取らない（2026-12-07 オーナー決定
  // 「全員の一覧を最初から出さない（補完は可）」）: 本文に出てきた @名前 を描くときに覚え（noteMentions）、
  // まとめて ?names= で聞いた答えと、補完で探した人と、自分（?ids=）。lib/member-search-client.ts
  const mentionMembers: MentionMember[] = useKnownMembers();
  useEffect(() => {
    if (auth?.userId) void rememberMyself(auth.userId);
  }, [auth?.userId]);
  const avatarSrc = auth?.avatar || undefined;

  // Only the newest check may write its result (the code-entry poll starts one every 3 s; a slow old one must
  // not overwrite a newer answer). 再読み込み shows only while the server has never answered on this page, so a
  // blip during the code-entry poll or a later visibility check never replaces the screen (2026-12-20 review).
  const authSeqRef = useRef(0);
  const authAnsweredRef = useRef(false);
  const checkAuth = useCallback(() => {
    const seq = ++authSeqRef.current;
    // A network error or a 5xx (a deploy's few seconds of 502) is not "signed out": try again a few times before
    // showing the guest page to a member (2026-12-07 review). `authenticated: false` (200) is the real answer.
    // Each attempt has a time limit: a request that never answers used to keep the whole page on 「読み込み中…」
    // (2026-12-20). After the retries, a member sees 再読み込み instead of the guest page (authFailed).
    const attempt = () => {
      const ac = typeof AbortController !== "undefined" ? new AbortController() : null;
      return withTimeout(earlyOrFetch("/api/auth/me", ac ? { signal: ac.signal } : undefined), AUTH_ATTEMPT_TIMEOUT_MS, () => ac?.abort());
    };
    fetchWithRetry(attempt, [500, 1500, 3000])
      .then((r) => withTimeout(r.json(), AUTH_ATTEMPT_TIMEOUT_MS))
      .then((d) => {
        if (seq !== authSeqRef.current) return;
        authAnsweredRef.current = true;
        setAuthFailed(false);
        if (d.authenticated) {
          setAuth({
            userId: d.userId ?? undefined,
            email: d.email,
            isAdmin: !!d.isAdmin,
            name: d.name,
            avatar: d.avatar,
          });
          setChatOverlay(d.chatOverlay === true);
        }
      })
      .catch((e) => {
        console.warn("[auth] check failed:", (e as Error)?.message);
        if (!authAnsweredRef.current && seq === authSeqRef.current) setAuthFailed(true);
      })
      .finally(() => {
        if (seq === authSeqRef.current) setChecking(false);
      });
  }, []);

  // Holds the latest openThread so the mount-time hashchange listener never
  // captures a stale closure (openThread is a plain fn recreated every render).
  const openThreadRef = useRef<(postId: number) => void>(() => {});
  const openProfileRef = useRef<(userId: string) => void>(() => {});
  // ☗ 将棋の「盤で再生」リンク（#/shogi/<id>）: チャットを開いて盤を出す。
  const openShogiRef = useRef<(gameId: number) => void>(() => {});

  useEffect(() => {
    checkAuth();
    // Support browser back button: when the #/post hash is removed (via the
    // back button or history.back()), close the thread view.
    const onPop = () => {
      const h = window.location.hash || "";
      if (h.startsWith("#/user/")) {
        openProfileRef.current(decodeURIComponent(h.slice("#/user/".length)));
        return;
      }
      if (!h.startsWith("#/post/")) {
        leaveThread();
        setThreadReplyBoxOpen(false);
        setProfileUserId(null);
        setProfileData(null);
        setProfilePosts([]);
        setProfileBefore(null);
      }
    };
    // A hash-only change on an already-open tab (e.g. a Web Push notification
    // click that navigates the existing window/browser tab to #/post/<id>)
    // fires `hashchange`, NOT `popstate`. Without this, tapping a push while
    // B-guru is already open leaves the app on the top feed instead of jumping
    // to the post. `history.pushState` (used by openThread) does NOT fire
    // hashchange, so this never loops.
    const onHash = () => {
      const h = window.location.hash || "";
      if (h.startsWith("#/shogi/")) {
        const gid = Number(h.slice("#/shogi/".length));
        if (gid > 0) openShogiRef.current(gid);
        return;
      }
      if (h.startsWith("#/user/")) {
        const id = decodeURIComponent(h.slice("#/user/".length));
        if (id) openProfileRef.current(id);
        return;
      }
      if (h.startsWith("#/post/")) {
        const pid = Number(h.slice("#/post/".length));
        if (pid && pid > 0) openThreadRef.current(pid);
      } else {
        leaveThread();
        setThreadReplyBoxOpen(false);
        setProfileUserId(null);
        setProfileData(null);
        setProfilePosts([]);
        setProfileBefore(null);
      }
    };
    window.addEventListener("popstate", onPop);
    window.addEventListener("hashchange", onHash);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("hashchange", onHash);
    };
  }, [checkAuth, leaveThread]);

  useEffect(() => {
    if (!auth) {
      setFeedLoading(false);
      return;
    }
    // 部活フィルタを URL ?club= から復元（リロードしても同じフィルターのタイムラインが開く）
    const clubParam = new URLSearchParams(window.location.search).get("club");
    if (clubParam) {
      clubFilterRef.current = clubParam; // loadFeed() が同一 effect 内で読むので ref も即時設定
      setClubFilter(clubParam);
    }
    loadFeed();
    loadPinned();
    loadHot();
    loadTrends();
    loadClubCounts();
    loadClubLeaders();
    loadClubCatalog();
    loadNotifications();
    loadMenuLinks();
    // お気に入り一覧（viewer 個人状態）。ログイン済みなら必ず 1 往復。
    earlyOrFetch("/api/favorites", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { userIds: [] }))
      .then((d) => setFavoriteIdsBoth(new Set(d.userIds ?? [])))
      .catch(() => {});
    // ブックマーク一覧（viewer 個人状態）。
    earlyOrFetch("/api/bookmarks", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { postIds: [] }))
      .then((d) => setBookmarkIdsBoth(new Set((d.postIds ?? []).map(Number))))
      .catch(() => {});
    // Deep-link from the drinews email CTA: /?drinews=<id>
    const params = new URLSearchParams(window.location.search);
    const deepId = Number(params.get("drinews"));
    if (deepId && deepId > 0) {
      const t = window.setTimeout(() => {
        setActiveNav("drinews");
        openDrinews(deepId);
      }, 300);
      return () => window.clearTimeout(t);
    }
    // Deep-link from a post permalink: #/post/<id>
    // openThread pushes #/post/<id> so the URL can be shared/bookmarked,
    // but on a fresh page load nothing restores the thread view. Re-open it.
    const postHash = window.location.hash || "";
    if (postHash.startsWith("#/post/")) {
      const pid = Number(postHash.slice("#/post/".length));
      if (pid && pid > 0) {
        const t = window.setTimeout(() => openThread(pid), 300);
        return () => window.clearTimeout(t);
      }
    }
    // ☗ 将棋: #/shogi/<id>（ビーグルの終局投稿の「盤で再生」）
    const shogiHash = window.location.hash || "";
    if (shogiHash.startsWith("#/shogi/")) {
      const gid = Number(shogiHash.slice("#/shogi/".length));
      if (gid > 0) {
        const t = window.setTimeout(() => openShogiRef.current(gid), 300);
        return () => window.clearTimeout(t);
      }
    }
    // Deep-link from a profile permalink: #/user/<userId> (or legacy email)
    const profileHash = window.location.hash || "";
    if (profileHash.startsWith("#/user/")) {
      const id = decodeURIComponent(profileHash.slice("#/user/".length));
      if (id) {
        const t = window.setTimeout(() => openProfileRef.current(id), 300);
        return () => window.clearTimeout(t);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth]);

  // ---- Web Push: register SW (once) and reflect current subscription state ----
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
    setPushSupported(true);
    let disposed = false;
    (async () => {
      try {
        await navigator.serviceWorker.register("/sw.js", { scope: "/" });
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        if (!disposed) setPushEnabled(!!sub);
      } catch (e) {
        console.error("SW/Push init:", e);
      }
    })();
    return () => {
      disposed = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 全端末ログアウトなどでサーバの登録が消えていても、同じ人が入り直したら通知を元に戻す（画面は「オン」のまま
  // 届かない、を防ぐ）。このブラウザの登録が別の人のものなら、引き継がずに解除する（共用の PC）。
  const pushUserId = auth?.userId;
  useEffect(() => {
    if (!pushSupported || !pushUserId) return;
    void (async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      if (!sub) return;
      const owner = localStorage.getItem(PUSH_OWNER_KEY);
      if (owner && owner !== pushUserId) {
        await sub.unsubscribe();
        setPushEnabled(false);
        return;
      }
      await savePushSub(sub);
      localStorage.setItem(PUSH_OWNER_KEY, pushUserId);
    })().catch((e) => console.error("push resync:", e));
  }, [pushSupported, pushUserId]);

  // Toggle 自動新着通知 (Web Push) on/off. Requests permission when enabling.
  const onTogglePush = useCallback(
    async (enabled: boolean) => {
      if (!pushSupported || typeof window === "undefined") return;
      setPushBusy(true);
      try {
        if (enabled) {
          const perm = await Notification.requestPermission();
          if (perm !== "granted") {
            setPushEnabled(false);
            return;
          }
          const reg = await navigator.serviceWorker.ready;
          const r = await fetch("/api/push/vapid-public-key", { cache: "no-store" });
          if (!r.ok) throw new Error("vapid key 取得失敗");
          const data = await r.json();
          let sub = await reg.pushManager.getSubscription();
          if (!sub) {
            sub = await reg.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: urlBase64ToUint8Array(data.publicKey),
            });
          }
          await savePushSub(sub);
          if (pushUserId) localStorage.setItem(PUSH_OWNER_KEY, pushUserId);
          setPushEnabled(true);
        } else {
          const reg = await navigator.serviceWorker.ready;
          const sub = await reg.pushManager.getSubscription();
          if (sub) {
            const endpoint = sub.endpoint;
            try {
              await sub.unsubscribe();
            } catch {}
            await fetch("/api/push/subscribe", {
              method: "DELETE",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ endpoint }),
            }).catch(() => {});
          }
          setPushEnabled(false);
        }
      } catch (e) {
        console.error("push toggle:", e);
      } finally {
        setPushBusy(false);
      }
    },
    [pushSupported, pushUserId]
  );

  // Fetch the currently active pins (within 24h, oldest-pinned first) for the
  // right-sidebar summary panel. Refreshed on login, on SSE "pin" events and
  // after a pin toggle.
  const loadPinned = useCallback(() => {
    if (!auth) {
      setPinnedPosts([]);
      return;
    }
    setPinnedLoading(true);
    fetch("/api/posts?pinned=1")
      .then((r) => r.json())
      .then((d) => setPinnedPosts(d.posts ?? []))
      .catch(() => setPinnedPosts([]))
      .finally(() => setPinnedLoading(false));
  }, [auth]);

  // Fetch the top hot topics (most-commented root posts in the last 7 days) for
  // the right-sidebar panel. Refreshed on login, on SSE "post" events (a new
  // comment bumps the ranking), after a pin toggle does nothing here).
  const loadHot = useCallback(() => {
    if (!SHOW_RIGHT_EXTRAS) return; // 右のホットトピックを隠している間は取りに行かない
    if (!auth) {
      setHotPosts([]);
      return;
    }
    setHotLoading(true);
    fetch("/api/posts?hot=1&limit=5")
      .then((r) => r.json())
      .then((d) => setHotPosts(d.posts ?? []))
      .catch(() => setHotPosts([]))
      .finally(() => setHotLoading(false));
  }, [auth]);

  const loadTrends = useCallback(() => {
    if (!SHOW_RIGHT_EXTRAS) return; // 右のトレンドを隠している間は取りに行かない
    if (!auth) {
      setTrendKeywords([]);
      return;
    }
    fetch("/api/trends", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && Array.isArray(d.keywords)) setTrendKeywords(d.keywords);
      })
      .catch(() => {});
  }, [auth]);

  const [onlineMembers, setOnlineMembers] = useState<OnlineMember[]>([]);
  // 右のオンライン: アクティブ（タブを前に出している）人と、それ以外（離席中・状態不明。既定は畳む）
  const onlineActive = useMemo(() => onlineMembers.filter((m) => m.visible === true), [onlineMembers]);
  const onlineOthers = useMemo(() => onlineMembers.filter((m) => m.visible !== true), [onlineMembers]);
  /** The posts SSE stream is open (set by the stream effect). */
  const sseOpenRef = useRef(false);
  // Keyed on "signed in or not", not the auth object: auth is re-fetched now and
  // then (same member, new object), which re-ran the mount effect below and
  // fetched the list again each time.
  const signedIn = !!auth;
  const loadOnline = useCallback(() => {
    if (!signedIn) {
      setOnlineMembers([]);
      return;
    }
    fetch("/api/presence")
      .then((r) => r.json())
      .then((d) => setOnlineMembers(d.members ?? []))
      .catch(() => setOnlineMembers([]));
  }, [signedIn]);

  // ---- 投票ウィジェット（右SB） ----
  const [pollWidget, setPollWidget] = useState<
    { postId: number; authorName: string | null; authorAvatar: string | null; poll: PostPoll }[]
  >([]);
  const loadPollWidget = useCallback(() => {
    if (!auth) {
      setPollWidget([]);
      return;
    }
    fetch("/api/poll/feed", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => setPollWidget(Array.isArray(d.items) ? d.items : []))
      .catch(() => setPollWidget([]));
  }, [auth]);
  useEffect(() => {
    loadPollWidget();
  }, [loadPollWidget]);

  // Stable handles to the panel loaders for the SSE effect. The loaders are
  // useCallback([auth]) — their identity changes when auth resolves — so listing
  // them in the SSE effect's deps tore down and recreated the EventSource on
  // every auth change, and each reconnect re-fired onopen (9 panel reloads).
  // Reading them through a ref keeps the EventSource alive for the whole page
  // lifetime, exactly like the existing activeNavRef/threadPostRef pattern.
  const loadersRef = useRef<{
    loadPinned: () => void;
    loadHot: () => void;
    loadTrends: () => void;
    loadClubCounts: () => void;
    loadClubLeaders: () => void;
    loadClubCatalog: () => void;
    loadOnline: () => void;
    loadPollWidget: () => void;
    loadChat: (open?: boolean) => void;
    silentRefreshFeed: () => void;
  } | null>(null);

  // ---- Realtime chat (single global room) — bottom-right bubble widget ----
  // Opens a mini chat window where online members chat live over SSE. This
  // replaces the old "wave" (👋) feature: the bubble sits where the wave
  // animation used to float, and clicking an online member opens the chat.
  const [chatView, setChatView] = useState(false);
  // 新しいデザイン（案 B）と「チャットを横に並べる」（広い画面だけ・中央がチャットのときは出さない）。
  const [uiB, setUiB] = useUiB();
  const [chatSidePref, setChatSidePref] = useChatSidePref();
  const chatSideWide = useChatSideWide();
  // ログインの確認が済んでから（それまではチャットの中身が描かれず、スクロールの追従などが空振りする）。
  const chatSideOn = uiB && chatSideWide && chatSidePref && !chatView && !!auth && !checking;
  // チャットがどこに見えているか（中央・右の列・なし）。置き場所が変わると中身が作り直されるので、
  // スクロールの追従などはこれで掛け直す。
  const chatPlace: "main" | "side" | null = chatView ? "main" : chatSideOn ? "side" : null;
  const chatVisibleRef = useRef(false);
  useEffect(() => {
    chatVisibleRef.current = chatPlace !== null;
  }, [chatPlace]);
  useEffect(() => {
    if (chatSideOn) document.documentElement.dataset.chatSide = "1";
    else delete document.documentElement.dataset.chatSide;
  }, [chatSideOn]);
  // ✉️ DM を上のタブに並べるか（rbtnn さん 2026-11-08）
  const dmEnabled = useDmEnabled();
  // Mac アプリの中の Web 版タイムライン（試験的、ドリキン 2026-10-31）: チャットはアプリのものを使う。
  //   上部の「チャット」は出さず、チャットを開く操作（将棋・在線の人・ボイスの知らせ等）はアプリに頼む。
  const [macApp, setMacApp] = useState(false);
  useEffect(() => setMacApp(inMacApp()), []);
  // 🏠 部室・☗・🎮・🍻・📺 をチャットの中から出して、左のメニュー・スマホの「一覧」のページに（アプリと同じ形。
  // 2026-12-20 オーナー「同じにする方向で進めてほしい」）。新しいデザインだけ。Mac アプリの中はアプリのタブを使う。
  const featureTabs = uiB && !macApp;
  const featureTabsRef = useRef(featureTabs);
  featureTabsRef.current = featureTabs;
  // ---- お気に入り (Instagram-style favorite authors) ----
  //   viewer 個人の状態。Set<authorId(user_id)>。SSE ブロードキャスト対象外
  //   （他ユーザーに影響しない）なので取得は初回 + トグル後のサーバー同期のみ。
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(new Set());
  const favoriteIdsRef = useRef<Set<string>>(new Set());
  const setFavoriteIdsBoth = useCallback((next: Set<string>) => {
    favoriteIdsRef.current = next;
    setFavoriteIds(next);
  }, []);
  // お気に入りタブ表示中かどうか。chatView と同じ「上位ビュー」階層ではなく、
  //   タイムラインのフィルタ変種（club filter と同列）として実装する。
  const [favView, setFavView] = useState(false);
  const favViewRef = useRef(false);
  favViewRef.current = favView;
  // Undo 用: トーストの「取り消す」から呼ぶ（直前の状態に戻す）。
  const favUndoRef = useRef<(() => void) | null>(null);
  // 現在表示中のお気に入りトースト id（単一化のため）。
  const favToastIdRef = useRef<string | null>(null);
  // ---- ブックマーク (🔖 Instagram-style saved posts) ----
  //   viewer 個人の状態。Set<postId>。☆お気に入り（人追跡）とは別概念。
  const [bookmarkIds, setBookmarkIds] = useState<Set<number>>(new Set());
  const bookmarkIdsRef = useRef<Set<number>>(new Set());
  const setBookmarkIdsBoth = useCallback((next: Set<number>) => {
    bookmarkIdsRef.current = next;
    setBookmarkIds(next);
  }, []);
  // ブックマークタブ表示中かどうか（favView と同列のフィルタ変種）。
  const [bmView, setBmView] = useState(false);
  const bmViewRef = useRef(false);
  bmViewRef.current = bmView;
  const bmUndoRef = useRef<(() => void) | null>(null);
  const bmToastIdRef = useRef<string | null>(null);
  const bmInFlightRef = useRef<Set<number>>(new Set());
  const [chatMessages, setChatMessages] = useState<ChatRow[]>([]);
  const [chatUnread, setChatUnread] = useState(0);
  const [chatCatchup, setChatCatchup] = useState<CatchupOffer | null>(null);
  // True while the first chat fetch of a given open is in flight. Without this
  // the view rendered "まだメッセージはありません" during the wait, so a slow
  // fetch (media-saturated connection) looked like an empty/broken chat.
  const [chatLoading, setChatLoading] = useState(false);
  // Mirror of chatMessages so loadChat (useCallback with [] deps) can decide
  // whether a spinner is warranted without being re-created on every message.
  const chatMessagesRef = useRef<ChatRow[]>([]);
  chatMessagesRef.current = chatMessages;
  // Tab-favicon badge: mirror chatUnread into the module var and refresh the
  // favicon whenever it changes (unread chat / @mentions). New-post arrivals
  // (pendingNew) are covered by the separate subscription effect below.
  useEffect(() => {
    favChatUnread = chatUnread;
    refreshTabFavicon();
  }, [chatUnread]);
  useEffect(() => {
    favNotifUnread = notifUnread;
    refreshTabFavicon();
  }, [notifUnread]);
  useEffect(() => {
    const unsub = subscribePending(() => refreshTabFavicon());
    refreshTabFavicon(); // initial paint (clears any stale badge)
    return unsub;
  }, []);
  // The chat draft lives in a ref, not in Home's state: typing re-rendered all of
  // Home (the whole timeline included) on every keystroke. ChatDraftInput owns
  // the textarea's state; Home writes through setChatText (mention, quote, emoji,
  // restore after a failed send) and reads chatDraftRef.current. The draft also
  // survives closing/reopening the chat (the input unmounts, the ref stays).
  const chatDraftRef = useRef("");
  const chatDraftSinkRef = useRef<((v: string) => void) | null>(null);
  /** Only flips on empty ↔ non-empty (the send button), not on every keystroke. */
  const [chatHasText, setChatHasText] = useState(false);
  const setChatText = useCallback((next: string | ((cur: string) => string)) => {
    const v = typeof next === "function" ? next(chatDraftRef.current) : next;
    chatDraftRef.current = v;
    chatDraftSinkRef.current?.(v);
    setChatHasText(v.trim() !== "");
  }, []);
  // Target member for a mention-pre-filled chat open (clicking an online row).
  const [chatMention, setChatMention] = useState<string | null>(null);
  // Slack-like emoji picker for the chat composer.
  const [chatEmojiOpen, setChatEmojiOpen] = useState(false);
  // Author self-edit (typo fix): the message id being edited + the draft text.
  const [chatEditingId, setChatEditingId] = useState<number | null>(null);
  const [chatEditText, setChatEditText] = useState("");
  const chatEditInputRef = useRef<HTMLTextAreaElement | null>(null);
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null);
  // ↩️ 返信先（入力欄の上に「〇〇さんへの返信」の帯）。送ったら消える（2026-11-12 フィードバック「どのコメントへの返信なのかわかりやすく」）。
  const [chatReplyTarget, setChatReplyTarget] = useState<{ id: number; authorName: string | null; excerpt: string } | null>(null);
  const chatReplyTargetRef = useRef(chatReplyTarget);
  chatReplyTargetRef.current = chatReplyTarget;
  // Photos attached in the composer (already resized; `preview` is an object URL).
  const [chatPhotos, setChatPhotos] = useState<{ id: string; blob: Blob; preview: string }[]>([]);
  const chatPhotosRef = useRef(chatPhotos);
  chatPhotosRef.current = chatPhotos;
  // Photos still being resized (they count toward the 4-photo cap).
  const [chatPhotoBusy, setChatPhotoBusy] = useState(0);
  const chatPhotoBusyRef = useRef(0);
  const [chatPhotoError, setChatPhotoError] = useState<string | null>(null);
  // 🎬 The composer's video (one a message): uploaded when picked, as in the timeline.
  const [chatVideo, setChatVideo] = useState<string | null>(null);
  const chatVideoRef = useRef(chatVideo);
  chatVideoRef.current = chatVideo;
  const [chatVideoBusy, setChatVideoBusy] = useState(false);
  const chatVideoUploadRef = useRef<AbortController | null>(null);
  const [chatDragOver, setChatDragOver] = useState(false);
  const chatFileRef = useRef<HTMLInputElement | null>(null);
  // Photos of optimistic sends, by clientId: the resized blobs (for a retry),
  // the bubble's object-URL previews, and the server urls once uploaded.
  const chatPhotoJobsRef = useRef(new Map<string, { blobs: Blob[]; previews: string[]; urls?: string[] }>());
  const chatViewportRef = useRef<HTMLDivElement | null>(null);
  const chatViewRef = useRef(false); // ref so the SSE handler stays stable
  const chatListRef = useRef<HTMLDivElement>(null);
  // Beagle "bark" when the current user is @mentioned while the chat window is
  // closed: bumps `barkKey` to remount the center-screen bark overlay, and
  // remembers who barked for the caption. `myNameRef` holds this user's own
  // display names so the SSE handler can detect mentions without re-creating
  // the EventSource (refs never retrigger the effect).
  const [barkKey, setBarkKey] = useState(0);
  const [barkFrom, setBarkFrom] = useState("");
  const myNameRef = useRef<Set<string>>(new Set());

  // Keep `myNameRef` in sync with the current user's name(s) — from the member
  // list (authoritative) plus the session's name/email as fallbacks.
  useEffect(() => {
    const s = new Set<string>();
    const me = mentionMembers.find((m) => !!auth?.userId && m.userId === auth.userId);
    if (me?.name) s.add(normWs(me.name));
    if (auth?.name) s.add(normWs(auth.name));
    if (auth?.email) s.add(normWs(auth.email.split("@")[0]));
    myNameRef.current = s;
  }, [auth, mentionMembers]);

  // Bark sound: preload the /bark.mp3 buffer on mount and resume the (lazily
  // created) AudioContext on the first user gesture. Browsers refuse audio
  // that starts outside a user gesture, so we resume on pointer/key input —
  // once the user has interacted, the bark SE can play.
  useEffect(() => {
    prefetchBarkBytes(); // bytes only — no AudioContext until a gesture
    const resume = () => {
      ensureBarkCtx();
      loadBarkBuf();
    };
    window.addEventListener("pointerdown", resume, { once: true });
    window.addEventListener("keydown", resume, { once: true });
    window.addEventListener("touchstart", resume, { once: true });
    return () => {
      window.removeEventListener("pointerdown", resume);
      window.removeEventListener("keydown", resume);
      window.removeEventListener("touchstart", resume);
    };
  }, []);

  // Play the bark sound effect every time a bark animation starts.
  useEffect(() => {
    if (barkKey > 0) playBark();
  }, [barkKey]);

  // Load history + unread count. When `open`, also mark everything read and
  // clear the badge (bubble was just tapped). Uses functional setState + a ref
  // so it can be listed in the SSE effect deps without recreating the
  // EventSource (see the SSE "Effect dependency" pitfall).
  const loadChat = useCallback(async (open?: boolean) => {
    // Only show the spinner when we have nothing to display yet; a background
    // refresh of an already-populated list must not flash a loading state.
    setChatLoading((prev) => prev || chatMessagesRef.current.length === 0);
    try {
      const r = await fetch("/api/chat", { cache: "no-store" });
      if (!r.ok) return;
      const d = await r.json();
      // 送信中・送信失敗の行（id<0）は一覧の再取得で消さない（再送できるように残す）。
      //   確定済みと重なった pending は、POST 応答 / SSE の reconcileChat が片付ける。
      setChatMessages((prev) => [...(d.messages ?? []), ...prev.filter((m) => m.id < 0)]);
      if (open) {
        // 🐶 未読が多いまま開いたら「まとめ」を出せるようにする（既読にする前の位置から。読み込み直しでは消さない）。
        const offer = catchupOffer(d);
        if (offer) setChatCatchup(offer);
        setChatUnread(0);
        fetch("/api/chat/read", { method: "POST" }).then((r) => r.text()).catch(() => {}); // 応答を読み切る（読まないと接続が開いたままに見える）
      } else {
        setChatUnread(d.unreadCount ?? 0);
      }
    } catch {
      /* ignore */
    } finally {
      setChatLoading(false);
    }
  }, []);

  // 右の列にチャットを出したら、最新を読み込んで既読にする（中央で開くときの loadChat(true) と同じ）。
  // 横の列は入れっぱなしの設定なので、裏に回ったタブでは既読にしない（他の端末の知らせを消さない）。
  // 表に戻ったら読み込み直して既読にする。
  useEffect(() => {
    if (!chatSideOn) return;
    if (document.visibilityState === "visible") loadChat(true);
    const onVis = () => {
      if (document.visibilityState === "visible") loadChat(true);
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [chatSideOn, loadChat]);

  // 🐶 まとめの帯は、チャットを離れたら消す（戻ったときは既読なのに「読んでいない発言が 25 件」と出ていた。離れ方はいくつもある）。
  useEffect(() => {
    if (!chatView && !chatSideOn) setChatCatchup(null);
  }, [chatView, chatSideOn]);

  // Open the chat window (fresh history + mark read).
  const openChat = useCallback(() => {
    setActiveNav((n) => (CENTER_NAVS.includes(n) ? n : "feed")); // チャットは中央の枠にだけ出る（ネタ帳などからはタイムラインへ）
    chatViewRef.current = true;
    setChatView(true);
    loadChat(true);
  }, [loadChat]);
  useEffect(() => {
    openShogiRef.current = (gameId: number) => {
      // ハッシュは残さない（#/post/ などの判定に紛れないように）。
      try {
        history.replaceState(history.state, "", window.location.pathname + window.location.search);
      } catch {
        /* ignore */
      }
      if (askMacApp({ type: "openChat", shogiGameId: gameId })) return; // Mac アプリの中: アプリの ☗ で開く
      if (!featureTabsRef.current) openChat(); // 機能がページのときは ☗ のページへ（useFeatureNav が移す）
      openShogiGame(gameId);
    };
  }, [openChat]);

  // Open the chat pre-filled with a mention to `name` and focus the composer.
  // Used when the user clicks an online member: open + @mention + focus.
  const openChatMention = useCallback(
    (name: string) => {
      const token = mentionToken(name);
      if (askMacApp({ type: "openChat", mention: token })) return; // Mac アプリの中: アプリのチャットの入力欄へ
      setChatText(token);
      setChatMention(name);
      setActiveNav((n) => (CENTER_NAVS.includes(n) ? n : "feed")); // チャットは中央の枠にだけ出る（ネタ帳などからはタイムラインへ）
      chatViewRef.current = true;
      setChatView(true);
      // Mobile: the online list lives in the right sidebar (overlay drawer), so
      // close it so the chat tab + composer are visible for the mention.
      setAsideOpened(false);
      loadChat(true);
    },
    [loadChat]
  );

  // Close the chat window (messages kept so reopening is instant).
  const closeChat = useCallback(() => {
    chatViewRef.current = false;
    setChatView(false);
    setChatMention(null);
  }, []);

  // Switch the top view to タイムライン (used whenever a navigation action
  // lands on the feed — e.g. clicking a 部活/ロゴ/タイムライン menu — so the
  // user isn't left staring at チャット while a timeline action runs).
  const showTimeline = useCallback(() => {
    closeGroup();
    closeDm(); // ✉️ 中央の DM を開いていたら閉じる（タイムラインへ移る導線）
    chatViewRef.current = false;
    setChatView(false);
    setChatMention(null);
    // 部活選択等でタイムライン系ビューへ飛ぶときはお気に入りフィルタを解除
    //   （プロフィール/検索/部活ナビの導線は通常タイムラインを意図する）。
    if (favViewRef.current) {
      favViewRef.current = false;
      setFavView(false);
    }
    if (bmViewRef.current) {
      bmViewRef.current = false;
      setBmView(false);
    }
  }, []);

  // Send a chat message — optimistic. The bubble appears the instant Enter is
  // pressed (pending, slightly faded) and the composer clears at once; the
  // stored message from the POST response or the SSE create event (whichever
  // lands first) replaces it in place by clientId. drikin 2026-10-15: 「送信時の
  // レスポンスが悪い」— the old flow waited a full round-trip before showing
  // anything and blocked the composer meanwhile.
  // Add picked / pasted / dropped images to the composer: resize each in the
  // browser (≤1280 px JPEG, EXIF stripped) and keep at most CHAT_MAX_PHOTOS.
  const addChatPhotos = useCallback(async (list: FileList | File[] | null | undefined) => {
    const files = imageFiles(list);
    if (files.length === 0) return;
    setChatPhotoError(null);
    const take = photoSlots(chatPhotosRef.current.length + chatPhotoBusyRef.current, files.length);
    if (take < files.length) setChatPhotoError(`写真は${CHAT_MAX_PHOTOS}枚までです`);
    if (take === 0) return;
    chatPhotoBusyRef.current += take;
    setChatPhotoBusy(chatPhotoBusyRef.current);
    const ready: { id: string; blob: Blob; preview: string }[] = [];
    let failed = 0;
    for (const f of files.slice(0, take)) {
      try {
        const blob = await prepareChatPhoto(f);
        ready.push({ id: newChatClientId(), blob, preview: URL.createObjectURL(blob) });
      } catch {
        failed += 1;
      }
    }
    chatPhotoBusyRef.current -= take;
    setChatPhotoBusy(chatPhotoBusyRef.current);
    if (failed) setChatPhotoError("読み込めない画像がありました");
    if (ready.length) setChatPhotos((prev) => [...prev, ...ready]);
    requestAnimationFrame(() => chatInputRef.current?.focus());
  }, []);

  // 🎬 Attach a picked / dropped video (same formats and size as the timeline's).
  const addChatVideo = useCallback(async (list: FileList | File[] | null | undefined) => {
    const files = videoFiles(list);
    if (files.length === 0) return;
    if (files.length > 1 || chatVideoRef.current || chatVideoUploadRef.current) {
      setChatPhotoError("動画は1本までです");
      if (chatVideoRef.current || chatVideoUploadRef.current) return;
    } else if (imageFiles(list).length === 0) setChatPhotoError(null); // with photos: keep what addChatPhotos said
    const bad = checkChatVideo(files[0]);
    if (bad) {
      setChatPhotoError(bad);
      return;
    }
    const ac = new AbortController();
    chatVideoUploadRef.current = ac;
    setChatVideoBusy(true);
    try {
      const url = await uploadChatVideo(files[0], ac.signal);
      // One put back meanwhile (a refused send) stays.
      if (!ac.signal.aborted) setChatVideo((cur) => cur ?? url);
    } catch (e) {
      if (!ac.signal.aborted) setChatPhotoError((e as Error).message || "動画を送れませんでした");
    } finally {
      if (chatVideoUploadRef.current === ac) {
        chatVideoUploadRef.current = null;
        setChatVideoBusy(false);
      }
    }
  }, []);

  const removeChatVideo = useCallback(() => {
    chatVideoUploadRef.current?.abort();
    chatVideoUploadRef.current = null;
    setChatVideoBusy(false);
    setChatVideo(null);
    setChatPhotoError(null);
  }, []);

  const removeChatPhoto = useCallback((id: string) => {
    const p = chatPhotosRef.current.find((x) => x.id === id);
    if (p) URL.revokeObjectURL(p.preview);
    setChatPhotos((prev) => prev.filter((x) => x.id !== id));
    setChatPhotoError(null);
  }, []);

  // Drop a send's photo job (sent or discarded) and free its previews. The
  // delay lets the bubble swap to the server urls before the blobs go away.
  const dropChatPhotoJob = useCallback((clientId: string) => {
    const job = chatPhotoJobsRef.current.get(clientId);
    if (!job) return;
    chatPhotoJobsRef.current.delete(clientId);
    window.setTimeout(() => job.previews.forEach((u) => URL.revokeObjectURL(u)), 5_000);
  }, []);

  // A send that cannot succeed: put its photos back into the composer (when the
  // composer has none) so they are not lost silently.
  const restoreChatPhotoJob = useCallback((clientId: string) => {
    const job = chatPhotoJobsRef.current.get(clientId);
    if (!job) return;
    chatPhotoJobsRef.current.delete(clientId);
    if (chatPhotosRef.current.length === 0 && chatPhotoBusyRef.current === 0) {
      setChatPhotos(job.blobs.map((blob, i) => ({ id: newChatClientId(), blob, preview: job.previews[i] })));
    } else {
      job.previews.forEach((u) => URL.revokeObjectURL(u));
    }
  }, []);

  const postChat = useCallback(async (body: string, clientId: string, replyToId?: number, video?: string) => {
    // Photos go up first (/api/chat/upload); the urls are kept on the job so a
    // retry after a failed POST does not upload them again.
    const job = chatPhotoJobsRef.current.get(clientId);
    let images: string[] | undefined;
    if (job) {
      if (!job.urls) {
        const uac = new AbortController();
        const utimer = setTimeout(() => uac.abort(), 60_000);
        try {
          job.urls = await uploadChatPhotos(job.blobs, uac.signal);
        } catch (e) {
          const status = (e as { status?: number }).status ?? 0;
          if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
            // 再送しても通らない（大きすぎ・形式・ログイン切れ）: 行を消して入力欄に戻す。
            setChatMessages((prev) => prev.filter((m) => !(m.id < 0 && m.clientId === clientId)));
            setChatText((cur) => cur || body);
            restoreChatPhotoJob(clientId);
            if (video) setChatVideo((cur) => cur ?? video);
            const msg = status === 401 ? "ログインが切れました。再ログインしてください" : (e as Error).message || "写真を送れませんでした";
            setChatPhotoError(msg);
            mantineNotifications.show({ color: "red", message: msg });
          } else {
            setChatMessages((prev) => markChatFailed(prev, clientId));
          }
          return;
        } finally {
          clearTimeout(utimer);
        }
      }
      images = job.urls;
    }
    // 応答が返らないまま「送信中」で止まらないよう 15 秒で打ち切る（再送は
    // サーバーが clientId で重複を弾くので安全）。
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 15_000);
    try {
      const r = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body, clientId, ...(images ? { images } : {}), ...(video ? { video } : {}), ...(replyToId ? { replyToId } : {}) }),
        cache: "no-store",
        signal: ac.signal,
      });
      const d = await r.json().catch(() => null);
      if (r.ok && d?.ok && d.message) {
        setChatMessages((prev) => reconcileChat(prev, { ...d.message, isAuthor: true }));
        dropChatPhotoJob(clientId);
        return;
      }
      if (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) {
        // 再送しても通らない（ログイン切れ・本文不正）: 行を消して本文を入力欄に戻す。
        setChatMessages((prev) => prev.filter((m) => !(m.id < 0 && m.clientId === clientId)));
        setChatText((cur) => cur || body);
        restoreChatPhotoJob(clientId);
        // 動画がもうサーバに無い（付けてから 1 日以上たった）ときは戻さず、付け直してもらう。
        const videoGone = d?.error === "bad video";
        if (video && !videoGone) setChatVideo((cur) => cur ?? video);
        mantineNotifications.show({
          color: "red",
          message: r.status === 401 ? "ログインが切れました。再ログインしてください" : videoGone ? "動画が見つかりません。もう一度付けてください" : "送信できませんでした",
        });
        return;
      }
      setChatMessages((prev) => markChatFailed(prev, clientId));
    } catch {
      setChatMessages((prev) => markChatFailed(prev, clientId));
    } finally {
      clearTimeout(timer);
    }
  }, [dropChatPhotoJob, restoreChatPhotoJob]);

  const sendChat = useCallback(() => {
    const body = chatDraftRef.current.trim();
    const me = authRef.current;
    const photos = chatPhotosRef.current;
    // Wait for photos still being resized (the send button is disabled meanwhile).
    const video = chatVideoRef.current ?? undefined;
    if ((!body && photos.length === 0 && !video) || !me || chatPhotoBusyRef.current > 0 || chatVideoUploadRef.current) return;
    const clientId = newChatClientId();
    const reply = chatReplyTargetRef.current;
    const previews = photos.map((p) => p.preview);
    if (photos.length) {
      chatPhotoJobsRef.current.set(clientId, { blobs: photos.map((p) => p.blob), previews });
      setChatPhotos([]);
    }
    chatVideoRef.current = null; // a second press before the redraw must not send it twice
    setChatVideo(null);
    setChatPhotoError(null);
    setChatMessages((prev) => [
      ...prev,
      {
        id: newChatTempId(),
        authorId: me.userId,
        isAuthor: true,
        authorName: me.name ?? null,
        body,
        createdAt: new Date().toISOString(),
        avatar: me.avatar ?? null,
        edited: false,
        editedAt: null,
        clientId,
        images: previews.length ? previews : undefined,
        video,
        ...(reply ? { replyTo: reply } : {}),
        pending: true,
      },
    ]);
    setChatText("");
    setChatReplyTarget(null);
    setChatUnread(0); // our own message counts as read
    // Keep focus (and the mobile soft keyboard) on the composer after sending.
    requestAnimationFrame(() => chatInputRef.current?.focus());
    void postChat(body, clientId, reply?.id, video);
  }, [postChat, setChatText]);

  const retryChat = useCallback((row: ChatRow) => {
    if (!row.clientId) return;
    setChatMessages((prev) => markChatRetrying(prev, row.clientId!));
    void postChat(row.body, row.clientId, row.replyTo?.id, row.video);
  }, [postChat]);

  const discardChat = useCallback((row: ChatRow) => {
    setChatMessages((prev) => prev.filter((m) => !(m.id < 0 && m.clientId === row.clientId)));
    if (row.clientId) dropChatPhotoJob(row.clientId);
  }, [dropChatPhotoJob]);

  // Reply to someone in chat: put `@name ` at the start of the composer (keeping
  // anything already typed) and focus it. drikin 2026-10-16「リプライしたい人の
  // メッセージを選んで、直接その人に @ でメンションをつけてリプライ」。
  const replyChatTo = useCallback((name: string, target?: { id: number; body: string; images?: string[]; video?: string }) => {
    if (target && target.id > 0) {
      const t = (target.body ?? "").replace(/\s+/g, " ").trim();
      const excerpt = t ? (t.length > 60 ? t.slice(0, 60) + "…" : t) : target.images?.length ? "📷 写真" : target.video ? "🎬 動画" : "";
      setChatReplyTarget({ id: target.id, authorName: name || null, excerpt });
    }
    const token = mentionToken(name);
    setChatText((cur) => (cur.startsWith(token) ? cur : token + cur.replace(/^\s+/, "")));
    requestAnimationFrame(() => {
      const ta = chatInputRef.current;
      if (!ta) return;
      ta.focus();
      const end = ta.value.length;
      ta.setSelectionRange(end, end);
    });
  }, []);

  // Begin editing one of the current user's own messages (typo fix).
  const startEditChat = useCallback((id: number, body: string) => {
    setChatEditingId(id);
    setChatEditText(body);
    // Focus the edit box after it mounts.
    requestAnimationFrame(() => chatEditInputRef.current?.focus());
  }, []);

  const cancelEditChat = useCallback(() => {
    setChatEditingId(null);
    setChatEditText("");
  }, []);

  // Save an edited message body (PATCH /api/chat/[id]); the SSE "edit" event
  // also refreshes the text for every other open client in real time.
  const saveChatEdit = useCallback(async () => {
    const body = chatEditText.trim();
    if (!body || chatEditingId == null) return;
    try {
      const r = await fetch(`/api/chat/${chatEditingId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body }),
        cache: "no-store",
      });
      const d = await r.json();
      if (d.ok && d.message) {
        setChatMessages((prev) =>
          prev.map((m) => (m.id === chatEditingId ? d.message : m))
        );
        cancelEditChat();
      }
    } catch {
      /* ignore */
    }
  }, [chatEditText, chatEditingId, cancelEditChat]);

  // Slack-like: insert an emoji at the caret of the ACTIVE field — the edit
  // textarea when a message is being edited, otherwise the main composer — then
  // restore focus + caret for chained input.
  const insertEmoji = useCallback((emoji: string) => {
    // Editing a message? Insert into the inline edit field instead.
    if (chatEditingId != null) {
      const ta = chatEditInputRef.current;
      const start = ta?.selectionStart ?? chatEditText.length;
      const end = ta?.selectionEnd ?? chatEditText.length;
      const next = chatEditText.slice(0, start) + emoji + chatEditText.slice(end);
      setChatEditText(next);
      const caret = start + emoji.length;
      requestAnimationFrame(() => {
        if (ta) {
          ta.focus();
          ta.setSelectionRange(caret, caret);
        }
      });
      return;
    }
    const ta = chatInputRef.current;
    const cur = chatDraftRef.current;
    const start = ta?.selectionStart ?? cur.length;
    const end = ta?.selectionEnd ?? cur.length;
    const next = cur.slice(0, start) + emoji + cur.slice(end);
    setChatText(next);
    const caret = start + emoji.length;
    requestAnimationFrame(() => {
      if (ta) {
        ta.focus();
        ta.setSelectionRange(caret, caret);
      }
    });
  }, [chatEditText, chatEditingId, setChatText]);

  // Auto-scroll the message list to the bottom when it grows while open.
  // A single immediate scrollTop can come out short: fonts/avatars/the mount
  // fade animation settle a moment later and grow the list, leaving it not
  // fully at the bottom. So we scroll immediately *and* again after layout
  // settles (double rAF + short delay + after the 180ms fade).
  //
  // ⚠️ Three guards (drikin reports 2026-09-22 and 2026-09-23):
  //  1. Opening the tab must land at the BOTTOM. The chat list is unmounted
  //     while the timeline is shown, so on re-open its scrollTop is 0 — the
  //     user saw the oldest messages and had to scroll down manually
  //     (「タイムラインが下にスクロールした状態でチャットに切り替えると
  //     チャットログがスクロールして読めなくなる」). Reset to the bottom on
  //     the open transition.
  //  2. A new message must not steal the position of a user who scrolled up
  //     to read history (「勝手にスクロールして過去ログがスクロールアウト
  //     しちゃいます」). Only follow when already near the bottom.
  //  3. The delayed callbacks re-check, because the user may scroll during the
  //     60/240ms settle window.
  const chatWasOpenRef = useRef<"main" | "side" | null>(null);
  // Whether the user was at (or near) the bottom *before* this render's content
  // grew. Captured during render so the effect can tell "was following" from
  // "scrolled up to read history" even though the DOM has already grown by the
  // time the effect runs (reading scrollHeight there would always look far from
  // the bottom and suppress the follow).
  const chatAtBottomRef = useRef(true);
  // Set while the open-transition is still settling. A ResizeObserver keeps
  // pinning the list to the bottom as content grows (avatars/images/fonts load
  // after the fixed 60/240ms timers have already fired, which left the list
  // 219px short of the bottom in testing). Cleared as soon as the user scrolls
  // away, so reading history is never interrupted.
  const chatPinningRef = useRef(false);
  // Last observed scrollTop, used to tell a user scroll apart from a
  // growth-induced one (see the scroll listener below).
  const chatLastScrollTopRef = useRef(0);
  // The element the scroll listener is actually bound to, for diagnostics.
  const chatBoundElRef = useRef<HTMLElement | null>(null);
  // Test hook: lets the E2E guard read the pin state from the page. Without it
  // a failing check cannot distinguish "the observer never fired" from "the
  // observer fired but the pin had already been released".
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__e2ePinProbe = () => ({
      pinning: chatPinningRef.current,
      atBottom: chatAtBottomRef.current,
      lastScrollTop: chatLastScrollTopRef.current,
      // Which element is the listener bound to, and is it the one on screen?
      boundEl: chatBoundElRef.current
        ? {
            scrollTop: Math.round(chatBoundElRef.current.scrollTop),
            scrollHeight: Math.round(chatBoundElRef.current.scrollHeight),
            clientHeight: Math.round(chatBoundElRef.current.clientHeight),
            inDocument: document.contains(chatBoundElRef.current),
          }
        : null,
      liveEl: chatListRef.current
        ? {
            scrollTop: Math.round(chatListRef.current.scrollTop),
            scrollHeight: Math.round(chatListRef.current.scrollHeight),
            clientHeight: Math.round(chatListRef.current.clientHeight),
            inDocument: document.contains(chatListRef.current),
          }
        : null,
      sameEl: chatBoundElRef.current === chatListRef.current,
    });
  }, []);
  // The open-transition pin lives in its OWN effect, keyed only on `chatPlace`
  // (where the chat is shown: the main column or the new design's side column; 2026-12-20).
  //
  // It used to live inside the auto-scroll effect, whose deps include
  // `chatMessages`. Loading the messages re-ran that effect, `justOpened` was
  // false by then, and the cleanup from the open branch disconnected the
  // ResizeObserver — so late-arriving content was never followed (measured:
  // 3 creates, 1 disconnect, list left 376px short of the bottom).
  useEffect(() => {
    if (!chatPlace) return;
    const el = chatListRef.current;
    if (!el) return;
    chatAtBottomRef.current = true;
    chatPinningRef.current = true;
    const toBottom = () => {
      el.scrollTop = el.scrollHeight;
    };
    toBottom();
    const r1 = requestAnimationFrame(toBottom);
    const r2 = requestAnimationFrame(() => requestAnimationFrame(toBottom));
    const t1 = window.setTimeout(toBottom, 60);
    const t2 = window.setTimeout(toBottom, 240); // after bguru-main-fade (180ms)
    // Keep pinning while late-arriving content grows the list.
    //
    // There is deliberately NO time limit. A fixed window (3s, then 10s) was
    // measured to expire before the last image arrived on a slow runner,
    // leaving the list hundreds of px short of the bottom — and it made the
    // E2E guard flaky between a fast laptop and a slow CI box. The pin is
    // released by the ONE event that actually matters: the user scrolling away
    // from the bottom (see the scroll listener). Until then, following the
    // bottom is exactly what the user wants.
    //
    // Observe the ScrollArea *content*, not the viewport: the viewport keeps a
    // fixed height, so only the content growing tells us the list got taller.
    // The content is mounted by Mantine a tick after the viewport, so on a slow
    // machine `firstElementChild` is still null here — observing the viewport
    // as a fallback then silently never fires (measured on CI: scrollTop stayed
    // at 456 while a locally-attached observer fired fine). Re-check on the
    // next frame and observe whatever is there by then.
    let ro: ResizeObserver | null = null;
    let observed: Element | null = null;
    const attach = () => {
      const target = el.firstElementChild;
      if (!target || target === observed) return;
      ro?.disconnect();
      ro = new ResizeObserver(() => {
        if (!chatPinningRef.current) return;
        el.scrollTop = el.scrollHeight;
      });
      ro.observe(target);
      observed = target;
    };
    attach();
    const r3 = requestAnimationFrame(attach);
    const t3 = window.setTimeout(attach, 120);
    return () => {
      cancelAnimationFrame(r1);
      cancelAnimationFrame(r2);
      cancelAnimationFrame(r3);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
      ro?.disconnect();
    };
  }, [chatPlace]);

  useEffect(() => {
    const el = chatListRef.current;
    const justOpened = chatPlace !== null && chatWasOpenRef.current !== chatPlace;
    chatWasOpenRef.current = chatPlace;
    if (!chatPlace || !el) return;

    // (1) Opening the tab is handled by the dedicated effect above.
    if (justOpened) return;

    // (2) Only follow the bottom if we were already there before the growth.
    if (!chatAtBottomRef.current) return;
    const go = () => {
      // Re-check inside the delayed callbacks: the user may have scrolled up
      // during the 60/240ms settle window.
      const d = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (d < 120) el.scrollTop = el.scrollHeight;
    };
    const raf1 = requestAnimationFrame(go);
    const raf2 = requestAnimationFrame(() => requestAnimationFrame(go));
    const to1 = window.setTimeout(go, 60);
    const to2 = window.setTimeout(go, 240); // after bguru-main-fade (180ms) settles
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      window.clearTimeout(to1);
      window.clearTimeout(to2);
    };
  }, [chatMessages, chatPlace]);

  // Track whether the chat list is currently scrolled to (near) the bottom.
  // Updated on every scroll so the auto-follow effect above can decide whether
  // a new message should move the viewport. A user who scrolled up to read
  // history keeps their position; a user sitting at the bottom follows along.
  useEffect(() => {
    const el = chatListRef.current;
    if (!el) return;
    chatBoundElRef.current = el;
    // Seed the last-known position from the element itself. Starting at 0 made
    // the very first scroll event look like a 456px jump and released the pin
    // immediately (measured on CI: pinning went true -> false with scrollTop
    // unchanged at 456).
    chatLastScrollTopRef.current = el.scrollTop;
    const onScroll = () => {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      chatAtBottomRef.current = atBottom;
      // A real user scroll away from the bottom cancels the open-transition
      // pin, so late-loading content can't drag them back down while they read.
      //
      // Only a scroll the USER caused may cancel the pin. Content growing the
      // list also fires a scroll event, and the browser clamps scrollTop while
      // it does — measured on CI: growth moved scrollTop by 8px (448 -> 456)
      // and a 4px threshold read that as a user scroll, releasing the pin
      // before the ResizeObserver could follow. A wheel/keyboard scroll moves
      // the list by far more than a clamp does, so require a real jump.
      //
      // And only a scroll UP (2026-12-07: CI failed this 11-26..12-07 with the same numbers — the pin scrolled down
      // to the bottom, the list grew 260 px more before the scroll event arrived, and that event, a 380 px move
      // DOWN that landed short of the new bottom, was read as the user leaving). Reading history means scrolling up.
      const moved = scrollReleasesPin(chatLastScrollTopRef.current, el.scrollTop, atBottom);
      chatLastScrollTopRef.current = el.scrollTop;
      if (moved) chatPinningRef.current = false;
      // While still pinned, a scroll that fell short of a growing list is still "at the bottom" for the auto-follow.
      else if (!atBottom && chatPinningRef.current) chatAtBottomRef.current = true;
      // Test hook: record every invocation so a failing E2E check can see which
      // event released the pin instead of guessing.
      const log = (window as unknown as Record<string, unknown>).__e2eScrollLog as
        | unknown[]
        | undefined;
      log?.push({
        st: Math.round(el.scrollTop),
        sh: Math.round(el.scrollHeight),
        ch: Math.round(el.clientHeight),
        atBottom,
        moved,
        pin: chatPinningRef.current,
      });
    };
    onScroll();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [chatPlace]);

  // Re-pin to the bottom when an image (e.g. an avatar) inside the chat list
  // loads later and grows the list — but only if the user is already at/near
  // the bottom, so scrolling up to read history is preserved.
  useEffect(() => {
    const el = chatListRef.current;
    if (!chatPlace || !el) return;
    const onImgLoad = () => {
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (dist < 120) el.scrollTop = el.scrollHeight;
    };
    el.addEventListener("load", onImgLoad, true);
    return () => el.removeEventListener("load", onImgLoad, true);
  }, [chatPlace, chatMessages]);

  // Remember the last timeline scroll position so we can restore it after the
  // chat view closes. We track it continuously while OUTSIDE the chat view: the
  // SegmentedControl's hidden radio gets focus-scrolled when the chat tab opens,
  // so reading window.scrollY inside the freeze effect gives a wrong (already
  // scrolled) value. A ref updated on scroll keeps the true pre-chat position.
  const chatSavedScrollRef = useRef(0);
  // チャットを閉じたときタイムラインの位置へ戻さない（ネタ帳などチャットのない画面へ移ったとき）。
  const chatSkipRestoreRef = useRef(false);
  useEffect(() => {
    if (chatView) return;
    const track = () => { chatSavedScrollRef.current = window.scrollY; };
    track();
    window.addEventListener("scroll", track, { passive: true });
    return () => window.removeEventListener("scroll", track);
  }, [chatView]);

  // チャットは中央の枠（タイムライン系の画面）の中にだけ描かれる。チャットを開いたまま左の列から
  // ネタ帳・台本・ドリニュースへ移ると、チャットは見えないのに chatView が残り、下のページ全体の
  // スクロールを止めたままになっていた（2026-12-20 オーナー「リロードしないとスクロールできない時が多い」）。
  // その画面へ移ったらチャットを閉じる（タイムラインの位置へ戻す処理は要らないので 0 にしておく）。
  useEffect(() => {
    if (!chatView || CENTER_NAVS.includes(activeNav)) return;
    chatSkipRestoreRef.current = true;
    closeChat();
  }, [chatView, activeNav, closeChat]);

  // Freeze window scroll while the chat view is actually rendered. The composer
  // is pinned to the visual-viewport bottom by reading the container's top; if
  // the page could scroll during keyboard open/close, that top moves and the
  // height recomputation fights the browser's scroll-to-focus -> the input box
  // bounces. Freezing the page (the message list scrolls internally) keeps the
  // top constant so the height track is stable. We restore the prior timeline
  // scroll on close so the feed position is not lost.
  useEffect(() => {
    if (!chatView || !chatViewportRef.current) return;
    chatSkipRestoreRef.current = false;
    const de = document.documentElement;
    const saved = chatSavedScrollRef.current;
    de.style.overflow = "hidden";
    const c = chatViewportRef.current;
    let top = 0;
    let el: HTMLElement | null = c;
    while (el) {
      top += el.offsetTop;
      el = el.offsetParent as HTMLElement | null;
    }
    // Position the chat viewport BELOW the header AND the sticky タイムライン/
    // チャット tabs, WITHOUT moving the tabs themselves.
    //
    // The tabs are `position: sticky; top: var(--app-shell-header-height)`. Any
    // window scroll moves them: measured tab top was 80px at scrollY=0 (their
    // natural resting place) but 56px once scrolled, so switching tabs visibly
    // shifted the tab bar and nudged the timeline (drikin report 2026-09-23:
    // 「タイムラインとチャットのタブの位置がずれてて、切り替えるときにメインの
    // タイムラインが微妙に上下にスクロールする」).
    //
    // The fix is to NOT scroll at all. The chat viewport already sits below the
    // tabs in normal flow, so at scrollY=0 it is exactly where it belongs and
    // the tab bar stays put. Scrolling is only needed when the page is already
    // scrolled (e.g. the user was deep in the timeline) — and even then we
    // scroll to 0, which is the one position where the tabs are guaranteed to
    // be at their natural offset.
    window.scrollTo(0, 0);
    let poll: number | null = null;
    const startedAt = Date.now();
    // Restore the pre-chat timeline scroll. The previous implementation fired
    // at fixed timings (double-rAF + 400ms); when the timeline had not re-flowed
    // yet (slow/Windows Chrome), window.scrollTo(saved) silently clamped against
    // the still-short document height, stranding the user ("messages disappear,
    // can't scroll back up"). Wait until the document is tall enough to actually
    // hold the saved position (bounded), then restore once.
    const applyRestore = () => {
      const max = Math.max(0, de.scrollHeight - window.innerHeight);
      if (
        de.scrollHeight < saved + window.innerHeight / 2 &&
        Date.now() - startedAt < 2000
      ) {
        poll = window.setTimeout(applyRestore, 60);
        return;
      }
      try {
        window.scrollTo(0, Math.min(saved, max));
      } catch { /* noop */ }
    };
    return () => {
      de.style.overflow = "";
      if (poll) window.clearTimeout(poll);
      // run after the timeline re-renders and the chat view unmounts
      if (chatSkipRestoreRef.current) {
        chatSkipRestoreRef.current = false;
        return;
      }
      requestAnimationFrame(() => requestAnimationFrame(applyRestore));
    };
  }, [chatView]);

  // Keep the chat composer pinned to the *visual* viewport bottom. iOS/Android
  // vh/dvh don't all track the on-screen keyboard, so opening/closing it could
  // leave whitespace below the input. We measure the container's current top and
  // set its height from visualViewport.height: when the keyboard opens the
  // viewport shrinks and the composer rides up above it; when it closes the
  // container regrows to the real bottom with no leftover gap.
  useEffect(() => {
    const el = chatViewportRef.current;
    if (!el || !chatPlace) return;
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    const apply = () => {
      const c = chatViewportRef.current;
      if (!c) return;
      const top = c.getBoundingClientRect().top;
      // 新しいデザインのスマホの下のタブがあれば、その分を空ける（入力中はタブが隠れるので 0）。
      const tabs = document.querySelector<HTMLElement>('[data-cx="ui-b-tabs"]');
      const tabsH = tabs && getComputedStyle(tabs).display !== "none" ? tabs.getBoundingClientRect().height : 0;
      const avail = (vv ? vv.height : window.innerHeight) - top - tabsH;
      c.style.height = Math.max(240, avail) + "px";
    };
    apply();
    const onResize = () => apply();
    vv?.addEventListener("resize", onResize);
    vv?.addEventListener("scroll", onResize);
    window.addEventListener("resize", onResize);
    // 入力欄に入る・出ると下のタブが隠れる・出る（新しいデザインのスマホ）ので測り直す
    const onFocusMove = () => requestAnimationFrame(apply);
    document.addEventListener("focusin", onFocusMove);
    document.addEventListener("focusout", onFocusMove);
    // account for the AppShell header staying taller than 56 on large devices
    const ro = new ResizeObserver(onResize);
    if (el.parentElement) ro.observe(el.parentElement);
    // re-measure after the 180ms mount fade (translateY) settles, otherwise the
    // top is measured ~8px low and leaves a sliver of gap below the composer.
    const settle = window.setTimeout(apply, 260);
    return () => {
      vv?.removeEventListener("resize", onResize);
      vv?.removeEventListener("scroll", onResize);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("focusin", onFocusMove);
      document.removeEventListener("focusout", onFocusMove);
      ro.disconnect();
      window.clearTimeout(settle);
    };
  }, [chatPlace]);

  // Load initial chat history + unread badge on login (before opening).
  useEffect(() => {
    if (auth) loadChat(false);
  }, [auth, loadChat]);

  // ---- TEMP diagnostic (2026-08-13, drikin): surface client JS errors on the
  // page so a freeze during commenting (form not closing / not reflecting while
  // the POST persists) can be traced to the exact exception. Remove after the
  // root cause is found. Shows a red badge bottom-left; click to dismiss.
  const [clientErr, setClientErr] = useState<{ msg: string; at: string } | null>(null);
  useEffect(() => {
    const onErr = (e: ErrorEvent) => {
      let msg = e.message || String(e.error || "");
      // "Script error." is what the browser reports for an exception thrown by a
      // script it considers cross-origin: the real message, filename and line
      // number are all withheld for security. Our own chunks are same-origin,
      // so they are not masked (2026-12-22 review).
      // Recover what we can from e.error, then name the likely source so the
      // badge is actionable instead of just "Script error. (?)".
      if (msg === "Script error." || msg === "Script error") {
        const err = e.error as Error | undefined;
        if (err && err.stack) {
          msg = `${err.name || "Error"}: ${err.message || ""} @ ${err.stack.split("\n")[1]?.trim() || "?"}`;
        } else if (!e.filename) {
          // Nothing at all to go on: no error object and no file. Our own chunks
          // are same-origin and report full details, and an error inside an
          // iframe fires on the iframe's window, not here — so this comes from
          // outside the app (a Safari extension, an in-app browser's injected
          // script, the OS translator). The badge would only alarm members and
          // cover the phone's bottom tabs (drikin 2026-12-22): log and move on.
          console.warn("[GlobalError] masked cross-origin Script error (ignored)", e);
          return;
        } else {
          // No error object: the browser withheld everything. Report which
          // cross-origin embeds are on screen so the source can be narrowed.
          const embeds = Array.from(document.querySelectorAll("iframe"))
            .map((f) => {
              try {
                return new URL(f.src).host;
              } catch {
                return "?";
              }
            })
            .filter((h, i, a) => h && a.indexOf(h) === i);
          msg = `Script error. (詳細はブラウザに隠されています${embeds.length ? " / 画面上の埋め込み: " + embeds.join(", ") : ""})`;
        }
      }
      // "ResizeObserver loop completed with undelivered notifications" is a
      // benign browser quirk, not an app error — filtering it keeps the badge
      // focused on real failures (it otherwise fires constantly and misleads).
      if (msg.includes("ResizeObserver")) return;
      const at = `${e.filename ? e.filename.split("/").pop() + ":" + e.lineno : "?"}`;
      setClientErr({ msg: msg.slice(0, 220), at });
      console.error("[GlobalError]", e.error || e);
    };
    const onRej = (e: PromiseRejectionEvent) => {
      const r = e.reason;
      setClientErr({ msg: (r instanceof Error ? r.message : String(r)).slice(0, 220), at: "unhandledrejection" });
      console.error("[GlobalError:rejection]", r);
    };
    window.addEventListener("error", onErr);
    window.addEventListener("unhandledrejection", onRej);
    return () => {
      window.removeEventListener("error", onErr);
      window.removeEventListener("unhandledrejection", onRej);
    };
  }, []);

  const FEED_PAGE = 50;

  // ---- 部活（左サイドバー「部活」）フィルタ ----
  const [clubFilter, setClubFilter] = useState<string | null>(null);
  const clubFilterRef = useRef<string | null>(null);
  clubFilterRef.current = clubFilter; // レンダー毎に mirror（loadFeed 等の素関数が参照）
  // 部活アクティビティ（直近7日の投稿+コメント数）。左SBバッジと並び順の source of truth。
  const [clubActivity, setClubActivity] = useState<Record<string, number>>({});
  const [clubActivityTotal, setClubActivityTotal] = useState(0);
  const [clubActivityUnset, setClubActivityUnset] = useState(0);
  // 部活トレンド（直近24h vs 前日24h の ↑/→/↓）。左SBの盛り上がり矢印用。
  const [clubTrend, setClubTrend] = useState<Record<string, "up" | "flat" | "down">>({});
  const [clubTrendTotal, setClubTrendTotal] = useState<"up" | "flat" | "down">("flat");
  const [clubTrendUnset, setClubTrendUnset] = useState<"up" | "flat" | "down">("flat");
  // 部長選択メニューのメンバー検索クエリ（admin が部長を選ぶとき用）
  const [leaderQ, setLeaderQ] = useState("");
  // 部長の選択も名前で探す（全員の一覧は出さない・2026-12-07）。
  const leaderSearch = useMemberSearch(leaderQ.trim() ? leaderQ : null, { limit: 50 });
  // 部長一覧（club → { club, userId, name, avatar, headerImage, bio }）。右SBの部長カード表示・admin 編集用。
  // userId は不透明な公開ID。email はサーバー内部にのみ残る（漏洩防止）。
  const [clubLeaders, setClubLeaders] = useState<
    Record<
      string,
      {
        club: string;
        userId: string;
        name: string | null;
        avatar: string;
        headerImage: string | null;
        bio: string | null;
      }
    >
  >({});
  // 部活カタログ（DB管理・admin が部活を追加/編集/削除）。GET /api/clubs/catalog で取得。
  const [clubCatalogState, setClubCatalogState] = useState<{
    clubs: {
      key: string;
      name: string;
      category: string;
      definition: string;
      active: boolean;
      manual: boolean;
      sort: number;
    }[];
    categories: { name: string; keys: string[] }[];
  }>({ clubs: [], categories: [] });
  const [, setCatalogTick] = useState(0); // ライブカタログ反映後の再レンダー用
  // カードに渡す印。つなぎ直すたびに一覧は届くので、名前が変わったときだけ替わる値にする（替わると全カードを描き直す）
  const clubNames = useMemo(() => clubCatalogState.clubs.map((c) => `${c.key}=${c.name}`).join("\n"), [clubCatalogState]);
  const [clubManagerOpen, setClubManagerOpen] = useState(false); // admin「部活管理」モーダル
  const [onlineOthersOpen, setOnlineOthersOpen] = useState(false); // 右のオンライン: 離席中などを開くか
  const [settingsOpen, setSettingsOpen] = useState(false); // ⚙ 設定（左サイドバーから移した設定をまとめる）
  // 新しいデザイン（案 B・希望者だけ）と、左の列の並び順・表示（2026-12-20 オーナー）。
  const [navLayout, setNavLayout] = useState<NavLayout>({ order: [], hidden: [] });
  const [navCustomOpen, setNavCustomOpen] = useState(false);
  useEffect(() => {
    setNavLayout(loadNavLayout());
    try {
      navDirtyRef.current = localStorage.getItem("bguru-nav-layout-dirty") === "1";
    } catch {
      /* 読めなければ送れていない変更は無いものとする */
    }
  }, []);
  // どの端末でも同じ並びに（2026-12-20 オーナー）: 画面はまず端末の保存で出し、サーバの分で合わせる。
  // 後から保存した方が勝つ。送れていない変更（navDirtyRef）があるあいだはサーバの分で上書きせず、送り直す。
  const navEditSeqRef = useRef(0);
  const navDirtyRef = useRef(false);
  // 「まだ送れていない」印は端末にも残す（送る前にタブを閉じても、次に開いたときサーバの古い並びで消さない）
  const setNavDirty = useCallback((v: boolean) => {
    navDirtyRef.current = v;
    try {
      if (v) localStorage.setItem("bguru-nav-layout-dirty", "1");
      else localStorage.removeItem("bguru-nav-layout-dirty");
    } catch {
      /* 保存できない環境ではこの画面の間だけ */
    }
  }, []);
  const pushNavLayout = useCallback((layout: NavLayout) => {
    const seq = navEditSeqRef.current;
    return fetch("/api/nav-layout", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(layout),
      keepalive: true, // 並べ替えてすぐタブを閉じても届くように
    })
      .then((r) => {
        if (r.ok && seq === navEditSeqRef.current) setNavDirty(false);
      })
      .catch(() => {});
  }, [setNavDirty]);
  const changeNavLayout = useCallback(
    (next: NavLayout | null) => {
      saveNavLayout(next);
      const layout = next ?? { order: [], hidden: [] };
      setNavLayout(layout);
      navEditSeqRef.current++;
      setNavDirty(true);
      void pushNavLayout(layout);
    },
    [pushNavLayout, setNavDirty]
  );
  useEffect(() => {
    if (!auth?.email) return;
    let stop = false;
    const pull = () => {
      if (navDirtyRef.current) {
        void pushNavLayout(loadNavLayout()); // 前に送れなかった変更を先に送る
        return;
      }
      const seq = navEditSeqRef.current;
      fetch("/api/nav-layout", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (stop || !d || seq !== navEditSeqRef.current) return; // 読んでいるあいだに並べ替えた
          if (d.layout) {
            const server = parseNavLayout(JSON.stringify(d.layout));
            const local = loadNavLayout();
            if (JSON.stringify(server) === JSON.stringify(local)) return;
            saveNavLayout(server);
            setNavLayout(server);
          } else {
            // サーバにまだ無い: この端末の並びを最初の 1 回だけ上げる（並べ替えていなければ何もしない）
            const local = loadNavLayout();
            if (local.order.length > 0 || local.hidden.length > 0) void pushNavLayout(local);
          }
        })
        .catch(() => {});
    };
    pull();
    const onVis = () => {
      if (document.visibilityState === "visible") pull();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stop = true;
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [auth?.email, pushNavLayout]);
  const [mutedWordsOpen, setMutedWordsOpen] = useState(false); // NG ワード（本人の設定、drikin 2026-10-29）

  const loadClubCounts = useCallback(() => {
    fetch("/api/clubs/counts", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        setClubActivity(d.activity ?? {});
        setClubActivityTotal(d.activityTotal ?? 0);
        setClubActivityUnset(d.activityUnset ?? 0);
        setClubTrend(d.trend ?? {});
        setClubTrendTotal(d.trendTotal ?? "flat");
        setClubTrendUnset(d.trendUnset ?? "flat");
      })
      .catch(() => {});
  }, []);

  // 部長一覧を取得（右SBの部長カード・admin 編集用）
  const loadClubLeaders = useCallback(() => {
    fetch("/api/clubs/leaders", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && d.leaders) setClubLeaders(d.leaders);
      })
      .catch(() => {});
  }, []);

  // admin が部長を設定/解除（email=null で解除）→ 部長一覧を即時反映
  const setClubLeader = useCallback((club: string, userId: string | null) => {
    fetch("/api/clubs/leaders", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ club, userId }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        setClubLeaders((prev) => {
          const next = { ...prev };
          if (d.leader) next[club] = d.leader;
          else delete next[club];
          return next;
        });
      })
      .catch(() => {});
  }, []);

  // 部活カタログを取得（左SB部活一覧・ラベル・admin 部活管理の source of truth）
  const loadClubCatalog = useCallback(() => {
    fetch("/api/clubs/catalog", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d || !Array.isArray(d.clubs)) return;
        setClubCatalogState({ clubs: d.clubs, categories: d.categories ?? [] });
        setLiveCatalog(
          d.clubs.map((c: any) => ({
            key: c.key,
            name: c.name,
            def: c.definition,
            active: c.active,
          })),
          d.categories ?? []
        );
        setCatalogTick((t) => t + 1); // ライブカタログを再レンダーに反映
      })
      .catch(() => {});
  }, []);

  const loadFeed = (filter?: string, search?: string) => {
    const seq = ++feedSeqRef.current;
    setFeedLoading(true);
    setFeedHasMore(true);
    feedCursorRef.current = null;
    const s = search?.trim();
    const c = clubFilterRef.current;
    const fv = favViewRef.current;
    const bv = bmViewRef.current;
    const q = `?limit=${FEED_PAGE}${filter ? `&filter=${filter}` : ""}${c ? `&club=${encodeURIComponent(c)}` : ""}${fv ? "&fav=1" : ""}${bv ? "&bm=1" : ""}${s ? `&search=${encodeURIComponent(s)}` : ""}`;
    // Time limit (2026-12-20): a stalled request used to leave 「読み込み中…」 up forever; now it ends in the
    // feedError branch, which shows 再読み込み when nothing is on screen and keeps the posts when something is.
    const ac = typeof AbortController !== "undefined" ? new AbortController() : null;
    feedAbortRef.current?.abort();
    feedAbortRef.current = ac;
    const req = earlyOrFetch(`/api/posts${q}`, { cache: "no-store", ...(ac ? { signal: ac.signal } : {}) }).then((r) => {
      if (!r.ok) throw new Error(`feed ${r.status}`); // a 401 / 500 is not "no posts"
      return r.json();
    });
    return withTimeout(req, FEED_TIMEOUT_MS, () => ac?.abort())
      .then((d) => {
        if (seq !== feedSeqRef.current) return; // 新しい読み込みに追い越された
        setFeedError(false);
        const posts = d.posts ?? [];
        setFeedPosts(posts);
        // ★ サーバーの既読を適用（tochi 2026-09-27 の未読共通化）。
        //   同じ応答に同梱されているので往復は増えない。localStorage の
        //   同期キャッシュと和集合を取るので、既読が減ることはない。
        applyServerReadIds(d.readIds);
        if (posts.length > 0) {
          feedCursorRef.current =
            posts[posts.length - 1].lastActivityAt ??
            posts[posts.length - 1].createdAt;
        }
        setFeedHasMore(posts.length === FEED_PAGE);
      })
      .catch((e) => {
        if (seq !== feedSeqRef.current) return;
        console.warn("[feed] load failed:", (e as Error)?.message);
        // Keep what is on screen (a refresh that failed must not empty the timeline).
        setFeedError(true);
        setFeedHasMore(false);
      })
      .finally(() => {
        if (seq === feedSeqRef.current) setFeedLoading(false);
      });
  };

  // Pull-to-refresh: reload the current feed view. Invoked by the iOS-only
  // custom pull gesture (<PullToRefresh/>). Android Chrome keeps its native
  // pull-to-refresh (full page reload), so this is only wired up on iOS.
  const pullRefresh = useCallback(() => {
    const filter =
      activeNav === "gallery"
        ? "images"
        : activeNav === "news"
        ? "links"
        : activeNav === "episodes"
        ? "episodes"
        : undefined;
    return loadFeed(filter, searchQueryRef.current.trim() || undefined);
  }, [activeNav]);

  // Load the next, older page of the feed and append it (infinite scroll).
  const loadMoreFeed = () => {
    if (!feedHasMore || feedLoadingMore || feedLoading || !feedCursorRef.current)
      return;
    setFeedLoadingMore(true);
    const filter = activeNav === "gallery" ? "images" : activeNav === "news" ? "links" : activeNav === "episodes" ? "episodes" : undefined;
    const s = searchQueryRef.current.trim();
    const c = clubFilterRef.current;
    const fv = favViewRef.current;
    const bv = bmViewRef.current;
    const q = `?limit=${FEED_PAGE}&before=${encodeURIComponent(feedCursorRef.current)}${
      filter ? `&filter=${filter}` : ""
    }${c ? `&club=${encodeURIComponent(c)}` : ""}${fv ? "&fav=1" : ""}${bv ? "&bm=1" : ""}${s ? `&search=${encodeURIComponent(s)}` : ""}`;
    const seq = feedSeqRef.current;
    // 失敗（502・回線の切り替え・応答なし）を「これより古い投稿はない」と取り違えない（2026-12-20 オーナー
    // 「リロードしないとスクロールできない時が多い」）。応答なしは 20 秒で打ち切り、失敗したら 5 秒おいて
    // 読み込み中を外す（下に居れば見張りがもう一度読む。続けて叩かない）。
    let failed = false;
    let appended = false;
    const timeout = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(20000) : undefined;
    fetch(`/api/posts${q}`, { cache: "no-store", signal: timeout })
      .then((r) => {
        if (!r.ok) throw new Error(`posts ${r.status}`);
        return r.json();
      })
      .then((d) => {
        // 読み込み中に絞り込みが変わった（loadFeed が走った）なら古い条件のページは捨てる。
        if (seq !== feedSeqRef.current) return;
        const posts = d.posts ?? [];
        // ★ ページング時もサーバーの既読を適用する（同梱なので往復ゼロ増）。
        applyServerReadIds(d.readIds);
        if (posts.length > 0) {
          feedCursorRef.current =
            posts[posts.length - 1].lastActivityAt ??
            posts[posts.length - 1].createdAt;
        }
        // 急がない更新にして、50 件を小分けに描く（一息に描くと、その間スクロールが止まる。2026-12-25）。
        // 「読み込み中」も同じまとまりで外す。先に外すと、まだ出ていないうちに次のページを読みに行く。
        appended = true;
        feedDrawingRef.current = true;
        startTransition(() => {
          setFeedPosts((prev) => [
            ...prev,
            ...posts.filter((np: FeedPost) => !prev.some((p) => p.id === np.id)),
          ]);
          setFeedHasMore(posts.length === FEED_PAGE);
          setFeedLoadingMore(false);
        });
      })
      .catch(() => {
        failed = true;
      })
      .finally(() => {
        if (failed) window.setTimeout(() => setFeedLoadingMore(false), 5000);
        else if (!appended) setFeedLoadingMore(false);
      });
  };

  // ---- Per-user club pins (snize 2026-10-17) ----
  // ピン留めした部活は活性度に関係なく先頭に固定（ピンした順）。サーバー
  // （club_pins テーブル）に保存され端末間で同期。目玉（非表示）とは独立。
  const [pinnedClubs, setPinnedClubs] = useState<string[]>([]);
  const pinnedClubsRef = useRef<string[]>([]);
  pinnedClubsRef.current = pinnedClubs;

  // 部活の表示順（ピン留め → 活性度=直近7日アクティビティ降順、同数ならカタログ順）。
  // 左サイドバーとモバイルの部活バーの両方がこれを使う — 2箇所で別々に
  // ソートすると、片方だけ直して順序が食い違う（drikin は重複実装を嫌う）。
  const orderedClubKeys = useMemo(
    () =>
      orderClubKeys(
        currentCategories().flatMap((cat) => cat.keys),
        clubActivity,
        pinnedClubs,
      ),
    [clubCatalogState, clubActivity, pinnedClubs],
  );
  const pinnedClubSet = useMemo(() => new Set(pinnedClubs), [pinnedClubs]);
  const loadPinnedClubs = useCallback(() => {
    fetch("/api/clubs/pins", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { pinned: [] }))
      .then((d) => setPinnedClubs(Array.isArray(d.pinned) ? d.pinned : []))
      .catch(() => {});
  }, []);
  const toggleClubPinned = useCallback((key: string) => {
    const nextPinned = !pinnedClubsRef.current.includes(key);
    // 楽観更新 → PUT → 失敗時は戻す（目玉トグルと同じ流儀）。
    const apply = (pin: boolean) =>
      setPinnedClubs((prev) =>
        pin ? (prev.includes(key) ? prev : [...prev, key]) : prev.filter((k) => k !== key),
      );
    apply(nextPinned);
    fetch("/api/clubs/pins", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ club: key, pinned: nextPinned }),
    })
      .then(async (r) => {
        if (!r.ok) throw new Error((await r.json()).error || "保存に失敗しました");
      })
      .catch(() => {
        apply(!nextPinned);
        setActionError("部活のピン留めを保存できませんでした");
      });
  }, []);

  // ---- Per-user club visibility (drikin 2026-10-02) ----
  // 目玉トグルで隠した部活は、サーバー（club_visibility テーブル）に保存され
  // どの端末でも同期される。state は Set<string>、ログイン後に取得。
  const [hiddenClubs, setHiddenClubs] = useState<Set<string>>(new Set());
  const hiddenClubsRef = useRef<Set<string>>(new Set());
  hiddenClubsRef.current = hiddenClubs;
  // 部活選択が変わったら、サイドバーの選択行を表示範囲へスクロールする。
  // 30部活で ScrollArea が溢れており、下の方の部活はハイライトが当たっても
  // 画面外のままだと「選択が同期しない」に見える（drikin 2026-10-07 報告・実測:
  // 未設定行は viewport 下端より 1,200px+ 下にハイライトされたままだった）。
  // React コミット後に走る useEffect で解決する（rAF はコミット前に発火し得る）。
  useEffect(() => {
    document
      .querySelector<HTMLElement>('[data-cx="navbar"]')
      ?.querySelector<HTMLElement>('button[aria-pressed="true"]:not([aria-label])')
      ?.scrollIntoView({ block: "nearest" });
  }, [clubFilter]);
  const loadHiddenClubs = useCallback(() => {
    fetch("/api/clubs/visibility", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { hidden: [] }))
      .then((d) => setHiddenClubs(new Set(d.hidden ?? [])))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!auth) return;
    loadHiddenClubs();
    loadPinnedClubs();
  }, [auth, loadHiddenClubs, loadPinnedClubs]);
  const toggleClubHidden = useCallback(
    (key: string) => {
      const nextHidden = !hiddenClubsRef.current.has(key);
      // 楽観更新 → PUT → 失敗時は戻す。タイムラインは即再読込で反映。
      setHiddenClubs((prev) => {
        const next = new Set(prev);
        if (nextHidden) next.add(key);
        else next.delete(key);
        return next;
      });
      fetch("/api/clubs/visibility", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ club: key, hidden: nextHidden }),
      })
        .then(async (r) => {
          if (!r.ok) throw new Error((await r.json()).error || "保存に失敗しました");
        })
        .catch(() => {
          setHiddenClubs((prev) => {
            const next = new Set(prev);
            if (nextHidden) next.delete(key);
            else next.add(key);
            return next;
          });
          setActionError("部活の表示設定を保存できませんでした");
          // Roll the feed back too — it was already reloaded with the
          // optimistic hidden state, so it now disagrees with the restored
          // visibility (review low #3).
          loadFeed(undefined, searchQueryRef.current.trim() || undefined);
        });
      // 「未設定」もトグル対象（サーバー側 SQL が __unset__ を処理する）。
      // フィルタがその部活を選択中なら、意図的に見ているので再読込しない。
      if (clubFilterRef.current !== key) loadFeed(undefined, searchQueryRef.current.trim() || undefined);
    },
    [loadFeed]
  );

  // 部活を選択/解除（左サイドバー「部活」）。選択でタイムラインを club フィルタで読み直す。
  // ?club=<key> を URL へ同期し、リロード・共有でも同じフィルターのタイムラインが開く。
  const selectClub = useCallback((key: string | null) => {
    showTimeline(); // 部活を選んだら チャット から タイムライン タブへ切替
    clubFilterRef.current = key;
    setClubFilter(key);
    leaveThread();
    setProfileUserId(null);
    setNavOpened(false);
    setActiveNav("feed");
    // URL を ?club= と同期（他パラメータ/ハッシュは保持）
    try {
      const u = new URL(window.location.href);
      if (key && key !== "") u.searchParams.set("club", key);
      else u.searchParams.delete("club");
      window.history.replaceState(window.history.state, "", u.pathname + u.search + u.hash);
    } catch {
      // ignore — URL sync is best-effort
    }
    // 読み込み完了を待てるよう Promise を返す（通知ジャンプが新しい一覧を待つ）。
    return loadFeed(undefined, searchQueryRef.current.trim() || undefined);
  }, [leaveThread]);

  // 現在の部活フィルタを ?club=... 形式で返す（closeThread/goHome で URL クエリを保持するため）
  const clubQueryString = () => {
    const c = clubFilterRef.current;
    return c ? `?club=${encodeURIComponent(c)}` : "";
  };

  // ---- Push (SSE) live refresh ----
  // The EventSource stays open for as long as the page lives; we read the
  // *current* view/filter state through refs so an incoming event never causes
  // a tear-down / reconnect. (Teardown/reconnect was dropping events.)
  const activeNavRef = useRef(activeNav);
  activeNavRef.current = activeNav;
  const threadPostRef = useRef(threadPost);
  threadPostRef.current = threadPost;
  const feedLoadingRef = useRef(feedLoading);
  feedLoadingRef.current = feedLoading;
  const feedPostsRef = useRef(feedPosts);
  feedPostsRef.current = feedPosts;

  // TEMPORARY (2026-08-13, drikin request): disable SSE-triggered *timeline*
  // auto-refresh to eliminate races with optimistic posting. Live push of
  // OTHER members' timeline reordering is intentionally suspended; posting
  // still works via the optimistic insert + POST-response swap. The Right
  // sidebar panels (hot/pin/presence/wave) stay live — they don't touch the
  // timeline's order. Re-enable by flipping this to `true` and re-reviewing
  // the SSE merge (`mergeFreshFeed`) timing against optimistic inserts.
  const ENABLE_PUSH_TIMELINE_REFRESH = false;

  // Debounce + abort controller for silentRefreshFeed: multiple SSE events
  // arriving in quick succession (e.g. rapid comments) used to fire several
  // concurrent fetches whose setState callbacks raced and caused duplicates
  // or stale overwrites. We keep only the latest request and discard earlier
  // in-flight ones.
  const silentRefreshAbortRef = useRef<AbortController | null>(null);
  const silentRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const silentRefreshFeed = useCallback(() => {
    // Don't refresh during search — SSE events would wipe the search results.
    if (searchQueryRef.current.trim()) return;
    const nav = activeNavRef.current;
    // NOTE: we intentionally do NOT skip when feedLoadingRef.current is true.
    // The merge logic (below) safely diffs server data against local state,
    // so even a concurrent loadFeed() won't cause stale overwrites. Skipping
    // here was causing SSE events to be silently dropped when a loadFeed was
    // in flight (e.g. right after goHome / nav switch), which was the root
    // cause of "comments not reflecting until manual reload".

    // Debounce: collapse rapid successive events into a single fetch (150ms).
    if (silentRefreshTimerRef.current) clearTimeout(silentRefreshTimerRef.current);
    silentRefreshTimerRef.current = setTimeout(() => {
      // Abort any previous in-flight refresh to avoid a stale response
      // overwriting a newer one.
      if (silentRefreshAbortRef.current) silentRefreshAbortRef.current.abort();
      const ac = new AbortController();
      silentRefreshAbortRef.current = ac;

      const filter = nav === "gallery" ? "images" : nav === "news" ? "links" : nav === "episodes" ? "episodes" : undefined;
      // お気に入りタブ表示中は fav=1 を付けた同じクエリで差分更新する。
      //   付けないと SSE 更新のたびにお気に入り外の投稿が混入する（stale closure 防止のため ref 経由）。
      const fv = favViewRef.current;
      const c = clubFilterRef.current;
      const bv = bmViewRef.current;
      const q = `?limit=${FEED_PAGE}${filter ? `&filter=${filter}` : ""}${c ? `&club=${encodeURIComponent(c)}` : ""}${fv ? "&fav=1" : ""}${bv ? "&bm=1" : ""}`;
      fetch(`/api/posts${q}`, { signal: ac.signal, cache: "no-store" })
        .then((r) => r.json())
        .then((d) => {
          const fresh = d.posts ?? [];
          setFeedPosts((prev) => mergeFreshFeed(prev, fresh));
          if (fresh.length > 0) {
            feedCursorRef.current =
              fresh[fresh.length - 1].lastActivityAt ?? fresh[fresh.length - 1].createdAt;
          }
          setFeedHasMore(fresh.length >= FEED_PAGE);
        })
        .catch(() => {});
    }, 150);
  }, []);

  // Populate the stable loader handles. This must sit after every loader's
  // definition (silentRefreshFeed is the last one) and before the SSE effect
  // that reads them, otherwise the assignment hits the TDZ.
  loadersRef.current = {
    loadPinned,
    loadHot,
    loadTrends,
    loadClubCounts,
    loadClubLeaders,
    loadClubCatalog,
    loadOnline,
    loadPollWidget,
    loadChat,
    silentRefreshFeed,
  };

  // Open exactly ONE stream for the lifetime of the page (while logged in). The
  // handler ignores events while a thread is open or during an initial load;
  // the client filter is read from refs so an incoming event never tears us down.
  //
  // ⚠️ The dependency is `auth`, NOT `[]`. With `[]` this effect ran once on
  // mount, when `authRef.current` was still null (the session check is async),
  // hit the early return, and NEVER ran again — so the SSE stream was never
  // opened at all. Measured 2026-09-23: zero requests to /api/posts/stream on a
  // fully-rendered page, which silently broke every realtime feature that
  // depends on the stream (presence, chat, post/pin/poll/club updates). The
  // guard stays so we do not open a stream while logged out.
  useEffect(() => {
    if (!authRef.current) return;
    const es = new EventSource("/api/posts/stream");
    // Sidebar re-fetches triggered by events are coalesced (a burst of posts →
    // one /api/clubs/counts + one hot fetch ~3 s later) and held while the tab is
    // hidden (run once when it comes back). See lib/deferred-refresh.ts.
    const isHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
    const deferred = createDeferredRefresh(SIDEBAR_REFRESH_COALESCE_MS, isHidden);
    const refreshHot = () => deferred.schedule("hot", () => loadersRef.current?.loadHot());
    const refreshClubCounts = () => deferred.schedule("clubCounts", () => loadersRef.current?.loadClubCounts());
    // The presence event carries the whole online list (lib/presence.ts), so the
    // panel is set from it — no GET /api/presence per event. While hidden, only
    // the latest list is kept and applied when the tab comes back.
    let hiddenPresence: OnlineMember[] | null = null;
    const onVisibleAgain = () => {
      if (isHidden()) return;
      if (hiddenPresence) {
        setOnlineMembers(hiddenPresence);
        hiddenPresence = null;
      }
      deferred.flushIfVisible();
    };
    document.addEventListener("visibilitychange", onVisibleAgain);
    const onChange = (e: MessageEvent) => {
      // Skip events triggered by our own posts — we already did an optimistic
      // update, and a silentRefreshFeed here would race with the POST response
      // handler, causing duplicates / missing replies.
      let authorId: string | undefined;
      let action: string | undefined;
      let urlPreview: any;
      let postId: number | undefined;
      try {
        const d = JSON.parse(e.data);
        authorId = d?.authorId;
        action = d?.action;
        urlPreview = d?.urlPreview;
        postId = d?.postId;
      } catch {}
      if (authRef.current && authorId && authorId === authRef.current.userId) {
        // 自分の投稿の URL プレビュー更新（action==="update" で urlPreview 付き）は
        // スキップせず反映する。投稿直後は urlPreview:null で、プレビューは非同期で
        // DB 更新され SSE update で届く。ここでスキップするとリロードまで
        // プレビューが表示されない（drikin 報告「投稿直後はリンクがプレビューされない」）。
        if (action === "update" && urlPreview != null && postId != null) {
          applyPostChange(postId, (p) => ({ ...p, urlPreview }));
        }
        // Still refresh hot topics (other people's view of activity changed)
        refreshHot();
        refreshClubCounts(); // 自分の投稿/コメントでも 7日アクティビティ数は増える
        return;
      }
      // Timeline auto-refresh is disabled per drikin, so an incoming new
      // post/comment does NOT enter feedPosts while the page is open. Count it
      // as pending so the beagle NEW badge appears live for arrivals not yet
      // loaded (cleared by tapping the logo / reload).
      if (action === "create") bumpPendingNew();
      // 新着 create（他人）でも 7日アクティビティ数は増える → サイドバーを更新（数秒まとめる）
      refreshClubCounts();
      refreshHot(); // new post/comment may change the hot-topics ranking
      if (ENABLE_PUSH_TIMELINE_REFRESH && !threadPostRef.current) silentRefreshFeed();
    };
    const onPinChange = () => {
      loadPinned(); // refresh the right-sidebar pin summary panel
      if (ENABLE_PUSH_TIMELINE_REFRESH && !threadPostRef.current) silentRefreshFeed();
    };
    const onPresenceChange = (e: MessageEvent) => {
      let members: OnlineMember[] | undefined;
      try {
        const d = JSON.parse(e.data);
        if (Array.isArray(d?.members)) members = d.members;
      } catch {
        /* malformed → fall back to a fetch below */
      }
      if (!members) {
        // An event without the list (older server during a deploy): fetch, coalesced.
        deferred.schedule("online", () => loadersRef.current?.loadOnline());
        return;
      }
      if (isHidden()) hiddenPresence = members;
      else {
        hiddenPresence = null;
        setOnlineMembers(members);
      }
    };
    // 投票（アンケート）: 他ユーザーの投票/お題編集を全クライアントへ即時反映。
    const onPoll = (e: MessageEvent) => {
      let d: any;
      try {
        d = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!d || d.type !== "poll" || !d.poll || !authRef.current) return;
      applyPostChange(d.postId, (p) => ({ ...p, poll: d.poll }));
      setPollWidget((prev) =>
        prev.map((w) => (w.postId === d.postId ? { ...w, poll: d.poll } : w))
      );
      if (d.action === "vote" && d.poll.totalVotes <= 1) loadPollWidget();
    };
    // Realtime chat: append created messages live; drop deleted ones. When the
    // chat window is closed and the message isn't ours, bump the unread badge.
    // When open, clear the badge and mark read.
    const onChat = (e: MessageEvent) => {
      let d: any;
      try {
        d = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!d || d.type !== "chat" || !authRef.current) return;
      if (d.action === "create" && d.message?.id) {
        const msg = d.message as ChatMessage;
        // SSE ブロードキャストは isAuthor を剥がして配信する（per-receiver
        // flag なので）。自分のメッセージは authorId 比較でローカル補正する。
        // これを怠ると、SSE が POST 応答より先着したとき isAuthor 無し
        // （=他人扱い・左寄せ）で追加され、後発の POST 応答は id 重複ガードで
        // 上書きされない → 自分のメッセージが左に表示され続ける
        // （drikin 2026-10-08 報告「しばらく放置して送信すると左に出る」）。
        const isMine = !!authRef.current?.userId && msg.authorId === authRef.current.userId;
        // 自分の楽観送信（clientId 付き）は pending 行をその場で置き換える。
        setChatMessages((prev) => reconcileChat(prev, { ...msg, isAuthor: isMine }));
        // A quiet note (room comings and goings): shown in the list, but no unread, no bark, no bubble.
        if (msg.kind === "notice" || msg.kind === "shogi") return; // ☗ 将棋の対局中カードも数えない
        // Club room: a speech bubble over the author on the map (📷 for photos only).
        roomChatBubble(msg.authorId, bubbleText(msg.body, msg.images?.length ?? 0, !!msg.video));
        // 🍻 オフ会の音声に入っていれば読み上げる（自分の発言は読まない）。
        // チャットの読み上げ（🍻 を聞いているとき・チャット欄の 🔈 がオンのとき。自分と 🐶 の回答は読まない）。
        if (!isMine && msg.kind !== "beagle_ai") speakChat(msg);
        if (chatViewRef.current || (chatVisibleRef.current && document.visibilityState === "visible")) {
          setChatUnread(0);
          fetch("/api/chat/read", { method: "POST" }).then((r) => r.text()).catch(() => {}); // 応答を読み切る（読まないと接続が開いたままに見える）
        } else if (msg.authorId !== authRef.current.userId) {
          setChatUnread((u) => u + 1);
          // This message @mentions the current user: on top of the unread
          // badge, make the beagle bark in the center of the screen so the
          // message really demands attention (remount via barkKey restart).
          if (isMentionedIn(msg.body, myNameRef.current)) {
            setBarkKey((k) => k + 1);
            setBarkFrom(msg.authorName ?? "");
          }
        }
      } else if (d.action === "delete" && d.message?.id != null) {
        const delId = d.message.id as number;
        setChatMessages((prev) => prev.filter((m) => m.id !== delId));
      } else if (d.action === "edit" && d.message?.id != null) {
        const em = d.message as ChatMessage;
        setChatMessages((prev) =>
          prev.map((m) =>
            m.id === em.id
              ? {
                  ...m,
                  body: em.body ?? m.body,
                  edited: em.edited ?? m.edited,
                  editedAt: em.editedAt ?? m.editedAt,
                }
              : m
          )
        );
      }
    };
    // 部活動ラベル: 自動分類/手動付け替えを該当カードへ即時反映。
    const onClub = (e: MessageEvent) => {
      let d: any;
      try {
        d = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!d || d.type !== "club" || d.postId == null) return;
      applyPostChange(d.postId, (p) => ({ ...p, club: d.club ?? null }));
      refreshClubCounts(); // ラベル付与/付け替えで部活アクティビティ数が変わりうる → 再取得（まとめて）
    };
    es.addEventListener("post", onChange);
    es.addEventListener("pin", onPinChange);
    es.addEventListener("presence", onPresenceChange);
    es.addEventListener("chat", onChat);
    es.addEventListener("poll", onPoll);
    es.addEventListener("club", onClub);
    // Voice room: who is in it (signed-in members only; see /api/posts/stream).
    es.addEventListener("voice", (e: MessageEvent) => {
      try {
        applyVoiceEvent(JSON.parse(e.data) as VoiceRoomInfo);
      } catch {
        /* ignore a malformed event */
      }
    });
    // ☗ 将棋: a game changed (moves, accepted, ended) or an offer to me.
    es.addEventListener("shogi", (e: MessageEvent) => {
      try {
        applyShogiEvent(JSON.parse(e.data));
      } catch {
        /* ignore a malformed event */
      }
    });
    // ☗ ビーグルの実況 (one move, a few seconds after the move; SHOGI_COMMENTARY_ENABLED only).
    es.addEventListener("shogi_commentary", (e: MessageEvent) => {
      try {
        applyShogiCommentaryEvent(JSON.parse(e.data));
      } catch {
        /* ignore a malformed event */
      }
    });
    // 🎮 散財ダッシュ: today's top 10 changed, or my own best.
    es.addEventListener("minigame", (e: MessageEvent) => {
      try {
        applyMinigameEvent(JSON.parse(e.data));
      } catch {
        /* ignore a malformed event */
      }
    });
    // 📺 YouTube 共同鑑賞: the shared player's state after each change.
    es.addEventListener("watch", (e: MessageEvent) => {
      try {
        applyWatchEvent(JSON.parse(e.data));
      } catch {
        /* ignore a malformed event */
      }
    });
    // 🍻 オフ会: start / change / end / photos / how many are listening.
    es.addEventListener("offkai", (e: MessageEvent) => {
      try {
        applyOffkaiEvent(JSON.parse(e.data));
      } catch {
        /* ignore a malformed event */
      }
    });
    // ✉️ 簡易 DM: a DM to me (or sent from my other device), or my read mark elsewhere.
    es.addEventListener("dm", (e: MessageEvent) => {
      try {
        applyDmEvent(JSON.parse(e.data));
      } catch {
        /* ignore a malformed event */
      }
    });
    // 👥 グループ DM: a message / read mark / member change in one of my groups (docs/group-dm-spec.md).
    es.addEventListener("gdm", (e: MessageEvent) => {
      try {
        applyGdmEvent(JSON.parse(e.data));
      } catch {
        /* ignore a malformed event */
      }
    });
    // Club room (ルーム): members joining / moving / leaving and reactions.
    es.addEventListener("room", (e: MessageEvent) => {
      try {
        applyRoomEvent(JSON.parse(e.data));
      } catch {
        /* ignore a malformed event */
      }
    });
    // onopen fires on the FIRST connection too, not just on reconnects. The auth
    // effect already loads all of these panels on mount, so reloading them here
    // made every page load fire the same ~9 APIs twice (measured: 16 unique
    // paths / 31 calls, two identical waves at 1313ms and 2177ms). Only a
    // genuine reconnect should re-sync; the first open is a no-op.
    let firstOpen = true;
    es.onopen = () => {
      sseOpenRef.current = true;
      if (firstOpen) {
        firstOpen = false;
        return;
      }
      const L = loadersRef.current;
      if (!L) return;
      L.loadPinned();
      L.loadHot();
      L.loadTrends();
      L.loadClubCounts();
      L.loadClubLeaders();
      L.loadClubCatalog();
      // No loadOnline(): the stream's first presence event carries the list.
      L.loadPollWidget();
      L.loadChat(chatViewRef.current || (chatVisibleRef.current && document.visibilityState === "visible")); // recover chat missed during a disconnect
      void loadVoice(); // and who is in the voice room
      reloadRoomIfOn(); // and the club room
      reloadShogi(); // and ☗ 将棋 (missed moves while disconnected)
      reloadMinigame(); // and 🎮 (today's top while disconnected)
      reloadWatch(); // and 📺 (where the shared video is now)
      reloadOffkai(); // and 🍻 (whether a meetup is on, who speaks, new photos)
      if (ENABLE_PUSH_TIMELINE_REFRESH && !threadPostRef.current) L.silentRefreshFeed();
    };
    es.onerror = () => {
      sseOpenRef.current = false; // the online panel's self-heal poll takes over until reconnect
      // EventSource auto-reconnects. When it does, onopen fires and we
      // silentRefreshFeed() to recover any events missed during the
      // disconnect. Nothing to do here — the reconnect + onopen handles it.
    };
    return () => {
      es.close();
      sseOpenRef.current = false;
      deferred.dispose();
      document.removeEventListener("visibilitychange", onVisibleAgain);
    };
    // Depends on `auth` so the stream is opened once the session resolves. With
    // `[]` the effect ran before `authRef.current` was set, returned early, and
    // never retried — the stream was never opened (see the note above). Every
    // loader is still read through loadersRef, so nothing else can tear it down.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth]);

  // Posting never auto-scrolls or auto-highlights the timeline (disabled per
  // user request, 2026-08-17): a new reply is simply added to the feed in
  // place and the viewport is left untouched.

  // Periodic self-heal for the online panel: refresh even if a presence SSE
  // event or onopen callback was missed (e.g. iOS Safari dropping the stream).
  // 併せて部活アクティビティ（直近7日）も60秒ごとに再取得して、SSE流出時でも
  // サイドバーの活性度・並び順を最新に保つ。
  //
  // Only while the tab is visible: a backgrounded tab kept polling both every
  // 60s for nothing (nobody sees the sidebar). On return we refresh at once so
  // the panel is never up to 60s stale. The presence *ping* below is separate
  // and keeps running while hidden — stopping it would evict a backgrounded
  // member instead of dimming them (drikin 2026-09-23).
  //
  // No initial loadClubCounts() here: the mount effect already loads it, and
  // SSE onopen loads it again — calling it a third time was a measured
  // duplicate request. loadOnline() stays: it is not in the mount effect, and
  // this is the path that still fills the panel if SSE never connects.
  //
  // The presence SSE event now carries the online list itself, so while the
  // stream is open the poll only runs every 5th tick (5 min) as a safety net;
  // when the stream is down it polls every minute as before.
  useEffect(() => {
    if (!signedIn) return;
    let t: number | undefined;
    let t2: number | undefined;
    let tick = 0;
    const healOnline = () => {
      tick++;
      if (!sseOpenRef.current || tick % 5 === 0) loadOnline();
    };
    const start = () => {
      if (t !== undefined) return;
      t = window.setInterval(healOnline, 60000);
      t2 = window.setInterval(loadClubCounts, 60000);
    };
    const stop = () => {
      window.clearInterval(t);
      window.clearInterval(t2);
      t = t2 = undefined;
    };
    const onVis = () => {
      if (document.visibilityState === "visible") {
        // With the stream open, the SSE effect applies the latest presence list
        // kept while hidden; only fetch when the stream is down.
        if (!sseOpenRef.current) loadOnline();
        loadClubCounts();
        start();
      } else {
        stop();
      }
    };
    loadOnline();
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [signedIn, loadOnline, loadClubCounts]);

  // Presence heartbeat: POST /api/presence/ping every 30s so the server keeps
  // us "online" even when the SSE stream is briefly dropped (mobile tab
  // suspension, network blips). Also ping + refresh when the tab becomes
  // visible again so returning restores presence immediately instead of waiting
  // for the SSE reconnect.
  //
  // The ping carries the Page Visibility API state so the right-sidebar
  // オンライン panel can dim members whose tab is open but backgrounded
  // (drikin 2026-09-23). We send it on EVERY ping, not just on change, because
  // the server evicts stale entries and a re-registered member must not come
  // back as "active" by default. The visibilitychange handler fires in both
  // directions so backgrounding is reflected immediately rather than up to 30s
  // later.
  useEffect(() => {
    if (!auth) return;
    const ping = () => {
      fetch("/api/presence/ping", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visible: document.visibilityState === "visible" }),
      }).catch(() => {});
    };
    const onVis = () => {
      // Report the new state either way — going hidden must dim us right away.
      ping();
      // The online-panel refresh on return lives in the polling effect above.
    };
    ping();
    const t = window.setInterval(ping, 30000);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [auth]);

  const loadNotifications = useCallback(() => {
    if (!auth) return;
    fetch("/api/notifications")
      .then((r) => r.json())
      .then((d) => {
        setNotifications(d.notifications ?? []);
        setNotifUnread(d.unreadCount ?? 0);
      })
      .catch(() => {});
  }, [auth]);

  // Resolve the topmost (root) post id of a given post, so a notification
  // (which may point at a reply) jumps to the group that is actually rendered
  // on the main timeline. The timeline only shows root groups; commenting
  // there is a normal top-level reply everyone can see, instead of the hidden
  // "grandchild" that opening the reply's thread view used to create.
  // Returns null when the post no longer exists (e.g. the replier deleted it),
  // so the caller can fall back instead of paging the feed for a ghost id.
  // club = the root's club (undefined when unknown, e.g. a network error), so
  // the jump can switch the club filter to one where the post is visible.
  const resolveRoot = async (
    id: number,
  ): Promise<{ id: number; club?: string | null } | null> => {
    let cur = id;
    let club: string | null | undefined;
    const seen = new Set<number>();
    while (!seen.has(cur)) {
      seen.add(cur);
      try {
        const r = await fetch(`/api/posts/${cur}`, { cache: "no-store" });
        if (r.status === 404) return null;
        const d = await r.json();
        const p = d?.post;
        if (!p) return null;
        club = undefined;
        if (p.parentId == null) {
          club = p.club ?? null; // this is the root
          break;
        }
        cur = p.parentId;
      } catch {
        break; // network error: keep the best id so far
      }
    }
    return { id: cur, club };
  };

  const handleNotifClick = async (n: any) => {
    setActiveNav("feed"); // ensure the feed view can render & scroll
    if (!n.readAt) {
      await fetch("/api/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: n.id }),
      });
      loadNotifications();
    }
    if (n.type === "voice_report") {
      setActiveNav((n) => (CENTER_NAVS.includes(n) ? n : "feed"));
      chatViewRef.current = true;
      setChatView(true); // the voice room bar (with the member list) lives in the chat
      return;
    }
    const targetId = n.replyId ?? n.postId;
    if (targetId) {
      // Link to the card on the MAIN timeline (not the reply's thread view),
      // so a follow-up comment is a normal top-level reply that stays visible.
      // If the reply was deleted, fall back to the parent post the
      // notification carries; if that is gone too, say so instead of paging
      // through up to 80 feed pages (which froze the browser).
      let root = await resolveRoot(targetId);
      if (root == null && n.postId && n.postId !== targetId) {
        root = await resolveRoot(n.postId);
      }
      if (root == null) {
        mantineNotifications.show({
          message: "この通知の投稿は削除されています",
          color: "gray",
        });
        return;
      }
      scrollToPinnedPost(root.id, root.club);
    }
  };

  // Mark all read
  const markAllNotifRead = () => {
    fetch("/api/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ all: true }),
    }).then(() => loadNotifications());
  };

  // Clear all notifications (delete)
  const clearAllNotif = () => {
    fetch("/api/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clear: true }),
    }).then(() => loadNotifications());
  };

  // ---- Dori News handlers ----
  const loadDrinews = useCallback(() => {
    if (!auth) return;
    setDnLoading(true);
    fetch("/api/drinews?all=1")
      .then((r) => r.json())
      .then((d) => {
        setDnArticles(d.articles ?? []);
        setDnIsDrikin(!!d.isDrikin);
      })
      .catch(() => setDnArticles([]))
      .finally(() => setDnLoading(false));
  }, [auth]);

  const openDrinews = useCallback((id: number) => {
    setDnSelected(null);
    setDnError(null);
    setDnComments([]);
    fetch(`/api/drinews/${id}`)
      .then((r) => r.json())
      .then((d) => {
        if (d.article) setDnSelected(d.article);
        setDnComments(d.comments ?? []);
      })
      .catch(() => setDnSelected(null));
  }, []);

  const dnCloseView = useCallback(() => {
    setDnSelected(null);
    setDnError(null);
    setDnEditing(null);
  }, []);

  const dnStartNew = useCallback(() => {
    setDnError(null);
    setDnEditing(null);
    setDnEditorTitle(drinewsNextTitle());
    setDnEditorMd("");
    setDnEditorHeaderImage(null);
    setDnSelected(null);
    // Enter authoring mode: a pseudo-article with no id marks "new draft".
    setDnEditing({ id: 0 } as DrinewsArticle);
  }, []);

  const dnStartEdit = useCallback((a: DrinewsArticle) => {
    setDnError(null);
    setDnSelected(null);
    setDnEditorTitle(a.title);
    setDnEditorMd(a.bodyMd);
    setDnEditorHeaderImage(a.headerImage ?? null);
    setDnEditing(a);
  }, []);

  const dnCloseEditor = useCallback(() => {
    setDnEditing(null);
    setDnEditorTitle("");
    setDnEditorMd("");
    setDnEditorHeaderImage(null);
    setDnError(null);
    loadDrinews();
  }, [loadDrinews]);

  // Save draft: POST for new, PATCH for existing. bodyHtml regenerated server-side.
  const dnSaveDraft = useCallback(async () => {
    if (!dnEditorTitle.trim() && !dnEditorMd.trim()) {
      setDnError("タイトルまたは本文を入力してください");
      return;
    }
    setDnSaving(true);
    setDnError(null);
    const isNew = !dnEditing?.id;
    const url = isNew ? "/api/drinews" : `/api/drinews/${dnEditing!.id}`;
    try {
      const r = await fetch(url, {
        method: isNew ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: dnEditorTitle, bodyMd: dnEditorMd, bodyHtml: dnEditorMd, headerImage: dnEditorHeaderImage }),
      });
      const d = await r.json();
      if (!r.ok) {
        setDnError(d.error || "保存に失敗しました");
        return;
      }
      setDnEditing(d.article);
      loadDrinews();
    } catch {
      setDnError("保存に失敗しました");
    } finally {
      setDnSaving(false);
    }
  }, [dnEditing, dnEditorTitle, dnEditorMd, dnEditorHeaderImage, loadDrinews]);

  // Upload header image: resize client-side (max 2048px) then POST to /api/drinews/upload
  const dnUploadHeaderImage = useCallback(async (file: File) => {
    setDnUploadingHeader(true);
    setDnError(null);
    try {
      // Resize via Canvas (reuse resizeImage with maxW=2048)
      const resized = await resizeImage(file, 2048, 0.85);
      const fd = new FormData();
      fd.append("image", resized, file.name);
      const r = await fetch("/api/drinews/upload", { method: "POST", body: fd });
      const d = await r.json();
      if (!r.ok) {
        setDnError(d.error || "画像のアップロードに失敗しました");
        return;
      }
      setDnEditorHeaderImage(d.url);
    } catch {
      setDnError("画像のアップロードに失敗しました");
    } finally {
      setDnUploadingHeader(false);
    }
  }, []);

  // AI proofread / restructure the draft via OpenRouter (drikin only).
  const dnProofread = useCallback(async () => {
    if (dnProofreading) return;
    if (!dnEditorMd.trim()) {
      setDnError("本文を入力してからAI校正を実行してください");
      return;
    }
    setDnProofreading(true);
    setDnError(null);
    try {
      const r = await fetch("/api/drinews/proofread", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: dnEditorTitle, bodyMd: dnEditorMd }),
      });
      const d = await r.json();
      if (!r.ok) {
        setDnError(d.error || "AI校正に失敗しました");
        return;
      }
      if (d.title && dnEditorTitle === drinewsNextTitle()) {
        // Only adopt AI title when the current one is still the auto date title.
        setDnEditorTitle(d.title);
      }
      setDnEditorMd(d.markdown ?? d.raw ?? "");
    } catch {
      setDnError("AI校正に失敗しました");
    } finally {
      setDnProofreading(false);
    }
  }, [dnProofreading, dnEditorMd, dnEditorTitle]);

  const dnPublish = useCallback(
    async (id: number) => {
      if (!window.confirm("この記事を公開しますか？")) return;
      setDnError(null);
      try {
        const r = await fetch(`/api/drinews/${id}/publish`, { method: "POST" });
        const d = await r.json();
        if (!r.ok) {
          setDnError(d.error || "公開に失敗しました");
          return;
        }
        setDnEditing(null);
        loadDrinews();
        openDrinews(id);
      } catch {
        setDnError("公開に失敗しました");
      }
    },
    [loadDrinews, openDrinews]
  );

  // Schedule publish for the next JST 18:00.
  const dnSchedule18 = useCallback(
    async (id: number) => {
      setDnError(null);
      const { y, mo, d } = nextJst18Date();
      const scheduledAt = new Date(Date.UTC(y, mo - 1, d, 9)).toISOString(); // 18:00 JST = 09:00 UTC
      try {
        const r = await fetch(`/api/drinews/${id}/schedule`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scheduledAt }),
        });
        const dJson = await r.json();
        if (!r.ok) {
          setDnError(dJson.error || "予約設定に失敗しました");
          return;
        }
        setDnEditing(dJson.article);
        setDnError(`18:00 JST に公開予約しました${dJson.note ? `。${dJson.note}` : ""}`);
      } catch {
        setDnError("予約設定に失敗しました");
      }
    },
    []
  );

  const dnSendEmail = useCallback(
    async (id: number) => {
      if (!window.confirm("まだ届いていない会員全員にメール配信しますか？")) return;
      setDnError("メールを配信しています…（人数が多いと数分かかります。この画面を閉じても続きます）");
      const post = async (opts: { unknown?: boolean; force?: boolean }) => {
        const r = await fetch(`/api/drinews/${id}/send`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(opts),
        });
        return { ok: r.ok, d: await r.json() };
      };
      try {
        let { ok, d } = await post({});
        if (d.code === "no_record" && window.confirm(`${d.error}。それでも送りますか？`)) ({ ok, d } = await post({ force: true }));
        if (ok && d.unknown && !d.left && window.confirm(`届いたか分からない人が ${d.unknown} 名います。送り直しますか？（2 通届く人がいるかもしれません）`))
          ({ ok, d } = await post({ unknown: true }));
        if (!ok) {
          setDnError(d.error || "配信に失敗しました");
          return;
        }
        const notes = [
          d.already ? `配信済みの ${d.already} 名には送っていません` : "",
          d.failed ? `送れない人が ${d.failed} 名います（宛先の誤りなど）` : "",
          d.left ? `残りの ${d.left} 名には、あとで自動で送ります` : "",
          d.unknown ? `届いたか分からない人が ${d.unknown} 名います` : "",
        ].filter(Boolean);
        setDnError([`${d.sent ?? 0} 名に配信しました`, ...notes].join("。"));
      } catch {
        setDnError("配信の結果を受け取れませんでした。少し待ってからもう一度押すと、まだ送っていない人にだけ送ります");
      }
    },
    []
  );

  // Revert a published article back to draft (drikin only).
  const dnUnpublish = useCallback(
    async (id: number) => {
      if (!window.confirm("この記事を下書きに戻しますか？（公開取り消し）")) return;
      setDnError(null);
      try {
        const r = await fetch(`/api/drinews/${id}/unpublish`, { method: "POST" });
        const d = await r.json();
        if (!r.ok) {
          setDnError(d.error || "下書きへの変更に失敗しました");
          return;
        }
        setDnSelected(d.article);
        loadDrinews();
      } catch {
        setDnError("下書きへの変更に失敗しました");
      }
    },
    [loadDrinews]
  );

  // Delete an article (drikin only). Comments cascade-delete.
  const dnDeleteArticle = useCallback(
    async (id: number) => {
      if (!window.confirm("この記事を完全に削除しますか？コメントも削除されます。")) return;
      setDnError(null);
      try {
        const r = await fetch(`/api/drinews/${id}`, { method: "DELETE" });
        const d = await r.json();
        if (!r.ok) {
          setDnError(d.error || "削除に失敗しました");
          return;
        }
        setDnSelected(null);
        loadDrinews();
      } catch {
        setDnError("削除に失敗しました");
      }
    },
    [loadDrinews]
  );

  const dnSubmitComment = useCallback(async () => {
    if (!dnSelected || !dnCommentText.trim()) return;
    setDnPostingComment(true);
    try {
      const r = await fetch(`/api/drinews/${dnSelected.id}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ comment: dnCommentText }),
      });
      const d = await r.json();
      if (!r.ok) {
        setDnError(d.error || "コメント投稿に失敗しました");
        return;
      }
      setDnComments((prev) => [...prev, d.comment]);
      setDnCommentText("");
      setDnSelected((prev) =>
        prev ? { ...prev, commentCount: prev.commentCount + 1 } : prev
      );
    } catch {
      setDnError("コメント投稿に失敗しました");
    } finally {
      setDnPostingComment(false);
    }
  }, [dnSelected, dnCommentText, auth]);

  const dnDeleteComment = useCallback(
    async (commentId: number) => {
      if (!window.confirm("このコメントを削除しますか？")) return;
      try {
        const r = await fetch(`/api/drinews/comments/${commentId}`, { method: "DELETE" });
        const d = await r.json();
        if (!r.ok) {
          setDnError(d.error || "削除に失敗しました");
          return;
        }
        setDnComments((prev) => prev.filter((c) => c.id !== commentId));
        setDnSelected((prev) =>
          prev ? { ...prev, commentCount: Math.max(0, prev.commentCount - 1) } : prev
        );
      } catch {
        setDnError("削除に失敗しました");
      }
    },
    []
  );

  // Load filtered feed when switching views.
  //
  // ⚠️ `auth` is deliberately NOT a dependency. The auth effect above already
  // calls loadFeed() when auth resolves, so including auth here made every page
  // load fetch /api/posts?limit=50 twice (measured: two calls 43ms apart). This
  // effect only needs to react to an actual view change; the first load is the
  // auth effect's job. authRef gates the pre-auth case.
  //
  // ⚠️ The first-run skip must NOT swallow a view that the auth effect does not
  // preload. The auth effect only loads the FEED, so skipping the first run
  // unconditionally meant that landing on (or switching to) ドリニュース before
  // this effect had ever run left `loadDrinews()` uncalled — the panel rendered
  // its empty state ("まだドリニュースがありません。") even though the API had 23
  // articles (drikin 2026-09-24: 「ドリニュースが見えなくなっている」). Only the
  // feed-backed views are preloaded, so only they may be skipped.
  const navLoadedRef = useRef(false);
  useEffect(() => {
    if (!authRef.current) return;
    const preloadedByAuthEffect =
      activeNav === "feed" || activeNav === "gallery" || activeNav === "news" || activeNav === "episodes";
    if (!navLoadedRef.current) {
      navLoadedRef.current = true;
      // The auth effect already loaded the feed for these views; anything else
      // (drinews) has never been loaded and must be fetched now.
      if (preloadedByAuthEffect) return;
    }
    if (activeNav === "gallery") loadFeed("images");
    else if (activeNav === "news") loadFeed("links");
    else if (activeNav === "episodes") loadFeed("episodes");
    else if (activeNav === "drinews") loadDrinews();
    else if (activeNav === "feed") loadFeed();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNav]);

  // Debounced search: when searchQuery changes, wait 300ms then reload feed
  // with the search parameter. Switching to feed view if needed.
  useEffect(() => {
    if (!auth) return;
    const trimmed = searchQuery.trim();
    if (trimmed) {
      setSearchActive(true);
      if (activeNav !== "feed") setActiveNav("feed");
    } else {
      setSearchActive(false);
    }
    const q = searchQueryRef.current.trim();
    if (q) {
      // 検索は全タイムライン対象（tochi 2026-10-01）。トレンド等からの検索時に
      // 部活フィルタが残っていると件数が過剰に絞られる（0件になりうる）ので、
      // 検索開始時に部活を「すべて」へリセットする（URL の ?club= も外す）。
      if (clubFilterRef.current) {
        clubFilterRef.current = null;
        setClubFilter(null);
        try {
          const u = new URL(window.location.href);
          u.searchParams.delete("club");
          window.history.replaceState(window.history.state, "", u.pathname + u.search + u.hash);
        } catch {
          // ignore — URL sync is best-effort
        }
      }
      loadFeed(undefined, q);
    } else if (searchActive) {
      // Search was cleared — reload normal feed
      loadFeed();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery, auth]);

  // Infinite scroll: load the next older page when the sentinel enters view.
  useEffect(() => {
    if (!feedSentinelRef.current) return;
    const el = feedSentinelRef.current;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) loadMoreFeed();
      },
      { rootMargin: "400px 0px" }
    );
    io.observe(el);
    return () => io.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNav, feedLoading, feedHasMore, feedLoadingMore, feedPosts.length, threadPost, chatView]);

  const login = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch("/api/auth/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const d = await r.json();
      if (!r.ok) setMsg({ type: "err", text: d.error || "エラー" });
      else {
        setLoginStep("code");
        setCode("");
        setMsg(null);
      }
    } catch {
      setMsg({ type: "err", text: "通信エラー" });
    } finally {
      setBusy(false);
    }
  };

  const verifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch("/api/auth/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, code }),
      });
      const d = await r.json();
      if (!r.ok) setMsg({ type: "err", text: d.error || "エラー" });
      else {
        setAuth({ userId: d.userId, email: d.email, isAdmin: !!d.isAdmin });
        setMsg(null);
        setLoginStep("email");
        setCode("");
        checkAuth();
      }
    } catch {
      setMsg({ type: "err", text: "通信エラー" });
    } finally {
      setBusy(false);
    }
  };

  // While waiting for the code: if the member opens the mail's login link in
  // another tab of this browser, the session cookie is shared, so pick it up.
  useEffect(() => {
    if (auth || loginStep !== "code") return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") checkAuth();
    }, 3000);
    return () => clearInterval(t);
  }, [auth, loginStep, checkAuth]);

  const logout = async () => {
    // このブラウザへの通知も止める（共用の PC で、次の人に前の人あての知らせを見せない）。
    // 通知の仕組みが黙っても、ログアウトは待たせない。
    const sub = await Promise.race([
      (async () => (await (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription()) ?? null)().catch(() => null),
      new Promise<null>((r) => setTimeout(() => r(null), 1500)),
    ]);
    await fetch("/api/auth/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sub ? { pushEndpoint: sub.endpoint } : {}),
    });
    // 解除が済んでから次の人へ（済む前に通知をオンにすると、その登録まで消える）。ここも待ちすぎない。
    if (sub) await Promise.race([sub.unsubscribe().catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
    try { localStorage.removeItem(PUSH_OWNER_KEY); } catch { /* ignore */ }
    setPushEnabled(false);
    setAuthFailed(false);
    setAuth(null);
    // メニューの並びはその人の設定なので、共用の端末で次にログインした人へ持ち越さない（既読と同じ考え方）
    saveNavLayout(null);
    setNavDirty(false);
    navEditSeqRef.current++;
    setNavLayout({ order: [], hidden: [] });
    setActiveNav("feed"); // 将棋などのページを開いたまま次の人へ持ち越さない（useFeatureNav が閉じる）
    setFeedPosts([]);
    // ★ 既読キャッシュを消す。共用端末で A がログアウト → B がログインしたとき、
    //   A の既読 Set が B の初回 GET に和集合として POST され、**B のアカウントに
    //   A の既読が恒久保存される**。localStorage だけの時代は B のブラウザに
    //   見えるだけだったが、サーバー化で新たに生じるデグレ。
    clearReadCache();
  };

  // ---- Image upload ----
  // Resize/compress an image client-side via Canvas so files are lighter to
  // serve. Returns the original File unchanged if it's already small enough.
  const resizeImage = (file: File, maxW = 2560, quality = 0.85): Promise<Blob> =>
    new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new window.Image();
      img.onload = () => {
        const scale = Math.min(1, maxW / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(1, Math.round(img.naturalWidth * scale));
        const h = Math.max(1, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          URL.revokeObjectURL(url);
          reject(new Error("画像処理に失敗しました"));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        // Only produce JPEG if the source isn't a PNG (keep transparency for
        // PNGs, but they're rare in photos).
        if (file.type === "image/png") {
          canvas.toBlob(
            (b) => (b ? resolve(b) : resolve(file)),
            "image/png"
          );
        } else {
          canvas.toBlob(
            (b) => (b ? resolve(b) : resolve(file)),
            "image/jpeg",
            quality
          );
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("画像の読み込みに失敗しました"));
      };
      img.src = url;
    });

  // Generic image upload shared by the main composer, thread reply box and
  // inline reply box. Resizes/compresses client-side, posts to /api/upload,
  // then appends the returned URLs to the given state setter.
  const uploadImages = async (
    files: FileList | null,
    current: string[],
    setter: (fn: (prev: string[]) => string[]) => void,
    setUp: (v: boolean) => void,
    setErr: (v: string) => void
  ) => {
    if (!files || files.length === 0) return;
    const usable = Array.from(files).slice(0, Math.max(0, 5 - current.length));
    if (usable.length === 0) return;
    setUp(true);
    setErr("");
    try {
      const fd = new FormData();
      for (const f of usable) {
        // Downscale very large images for faster serving (server limit is 100MB).
        if (f.size > 10 * 1024 * 1024) {
          const resized = await resizeImage(f);
          const name = f.name.replace(/\.[^.]+$/, "") + ".jpg";
          fd.append("images", new File([resized], name, { type: "image/jpeg" }));
        } else {
          fd.append("images", f);
        }
      }
      const r = await fetch("/api/upload", { method: "POST", body: fd });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "アップロード失敗");
      setter((prev) => [...prev, ...d.urls]);
    } catch (err: any) {
      setErr(err.message);
    } finally {
      setUp(false);
    }
  };

  // Upload a single video file (at most 100MB) to /api/upload and set the
  // attachment URL. `clearPrev` (optional) runs right before the URL is set so
  // a replaced attachment drops its old selection.
  const uploadVideo = async (
    files: FileList | null,
    setUrl: (v: string) => void,
    setUp: (v: boolean) => void,
    setErr: (v: string) => void,
    clearPrev?: () => void
  ) => {
    if (!files || files.length === 0) return;
    const f = files[0];
    if (f.size > 100 * 1024 * 1024) {
      setErr("動画は100MBまでです");
      return;
    }
    if (!["video/mp4", "video/webm", "video/quicktime"].includes(f.type)) {
      setErr("対応形式: MP4 / WebM / MOV");
      return;
    }
    setUp(true);
    setErr("");
    try {
      const fd = new FormData();
      fd.append("video", f);
      const r = await fetch("/api/upload", { method: "POST", body: fd });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "動画アップロード失敗");
      clearPrev?.();
      setUrl(d.videoUrl);
    } catch (err: any) {
      setErr(err.message);
    } finally {
      setUp(false);
    }
  };

  // Upload a single audio file (at most 100MB) to /api/upload and set the
  // attachment URL. Mirrors uploadVideo exactly (same clearPrev contract).
  const uploadAudio = async (
    files: FileList | null,
    setUrl: (v: string) => void,
    setUp: (v: boolean) => void,
    setErr: (v: string) => void,
    clearPrev?: () => void
  ) => {
    if (!files || files.length === 0) return;
    const f = files[0];
    if (f.size > 100 * 1024 * 1024) {
      setErr("音声は100MBまでです");
      return;
    }
    if (!isAudioFile(f)) {
      setErr("対応形式: MP3 / M4A / WAV / OGG / FLAC");
      return;
    }
    setUp(true);
    setErr("");
    try {
      const fd = new FormData();
      fd.append("audio", f);
      const r = await fetch("/api/upload", { method: "POST", body: fd });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "音声アップロード失敗");
      clearPrev?.();
      setUrl(d.audioUrl);
    } catch (err: any) {
      setErr(err.message);
    } finally {
      setUp(false);
    }
  };

  // 添付は、選んだときの投稿を開いている間だけ付ける（上げている間に別の投稿へ移ると、そちらに付いていた）
  const whileThread = <T,>(set: (v: T) => void) => {
    const here = threadLoad.peek();
    return (v: T) => { if (here()) set(v); };
  };
  const onThreadReplyPick = (files: FileList | null) =>
    uploadImages(files, threadReplyImages, whileThread(setThreadReplyImages), setThreadUploading, whileThread(setReplyError));

  const onThreadReplyPickVideo = (files: FileList | null) =>
    uploadVideo(files, whileThread(setThreadReplyVideo), setThreadVideoUploading, whileThread(setReplyError));

  const removeThreadReplyVideo = () => setThreadReplyVideo(null);

  const onThreadReplyPickAudio = (files: FileList | null) =>
    uploadAudio(files, whileThread(setThreadReplyAudio), setThreadAudioUploading, whileThread(setReplyError));

  const removeThreadReplyAudio = () => setThreadReplyAudio(null);

  const removeThreadReplyImage = (i: number) =>
    setThreadReplyImages((prev) => prev.filter((_, idx) => idx !== i));

  // Publish a new root post. Text/images come in as args (the composer owns its
  // own local text/image state — see ComposerPaper) so typing doesn't re-render
  // the whole page. Does the optimistic insert + API round-trip + swap.
  const publishComposer = useCallback(
    async (
      text: string,
      images: string[],
      videoUrl?: string | null,
      poll?: { question: string; options: string[]; durationHours: number } | null,
      audioUrl?: string | null,
      club?: string | null
    ) => {
      const tempId = Date.now();
      const tempPost: FeedPost = {
        id: tempId,
        authorId: auth?.userId ?? "",
        isAuthor: true,
        authorName: auth?.name ?? null,
        authorAvatar: avatarSrc ?? null,
        parentId: null,
        replyCount: 0,
        text,
        images,
        videoUrl: videoUrl ?? null,
        audioUrl: audioUrl ?? null,
        urlPreview: null,
        likeCount: 0,
        likedByMe: false,
        createdAt: new Date().toISOString(),
        lastActivityAt: new Date().toISOString(),
        pinnedAt: null,
        replies: [],
        club: club ?? null,
        clubManual: !!club,
        poll: poll
          ? {
              question: poll.question,
              endsAt: new Date(Date.now() + poll.durationHours * 3600 * 1000).toISOString(),
              closed: false,
              editable: true,
              totalVotes: 0,
              voterCount: 0,
              myVote: null,
              options: poll.options.map((label, i) => ({
                id: -(i + 1),
                label,
                votes: 0,
                pct: 0,
              })),
            }
          : null,
      };
      setFeedPosts((prev) =>
        prev.some((p) => p.id === tempId) ? prev : [tempPost, ...prev]
      );
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 20000); // guard can't hang forever
      try {
        const r = await fetch("/api/publish", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // club: 手で選んだ部活（無ければ送らない＝自動で分類）。サーバは lib/publish.ts（アプリと同じ）。
          body: JSON.stringify({ text, images, videoUrl, audioUrl, poll: poll ?? null, ...(club ? { club } : {}) }),
          signal: ac.signal,
        });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "投稿失敗");
        // Swap the temp post for the authoritative server post.
        if (d.post) {
          setFeedPosts((prev) =>
            prev.some((p) => p.id === d.post.id)
              ? prev.filter((p) => p.id !== tempId) // server post already present (via refresh)
              : prev.map((p) => (p.id === tempId ? d.post : p))
          );
        }
        setComposerOpen(false); // collapse back to the "+" after a successful post
      } catch (err: any) {
        setFeedPosts((prev) => prev.filter((p) => p.id !== tempId));
        throw err; // let ComposerPaper render the error
      } finally {
        clearTimeout(timer);
      }
    },
    [auth, avatarSrc]
  );

  // Reply button: open that post's thread view and show the reply box.
  // Single path — no separate reply popup anymore.
  const openThreadReply = (postId: number) => {
    setReplyText("");
    setThreadReplyImages([]);
    setThreadReplyVideo(null);
    setThreadReplyAudio(null);
    setReplyError(null);
    setThreadWhisper(false);
    openThread(postId);
    setThreadReplyBoxOpen(true);
  };

  // Whisper to the currently open thread post: posts a whisper reply
  // (is_whisper=true) that does NOT bump the group in the timeline.
  const submitWhisperThread = (parentId: number) => {
    setThreadReplyBoxOpen(true);
    setThreadWhisper(true);
    setReplyText("");
    setReplyError(null);
  };

  // Submit a reply from within the thread view. whisper=true posts it as a
  // whisper (is_whisper) so the group does NOT bump to the top of the timeline.
  const submitThreadReply = async (whisper = false) => {
    if (!threadPost) return;
    const text = replyText.trim();
    if (!text && threadReplyImages.length === 0 && !threadReplyVideo && !threadReplyAudio)
      return;
    await createReply({
      parentId: threadPost.id,
      text,
      images: threadReplyImages,
      videoUrl: threadReplyVideo,
      audioUrl: threadReplyAudio,
      whisper,
      mode: "thread",
    });
  };

  // ---- Inline "insert between cards" comment (timeline group) ----
  // Box is now self-contained (InlineReplyBox owns text/images locally), so
  // open/close just toggles which post's box is rendered; no text to reset.
  const toggleInlineReply = (postId: number) => {
    setInlineReplyFor((prev) => (prev === postId ? null : postId));
  };
  // Whisper entry (from a card). The box exposes explicit 「ささやく」/「コメント」
  // buttons regardless of entry mode, so opening is the same as a normal reply.
  const toggleWhisper = (postId: number) => {
    setInlineReplyFor((prev) => (prev === postId ? prev : postId));
  };
  const submitInlineReply = async (
    postId: number,
    text: string,
    images: string[],
    whisper: boolean,
    videoUrl?: string | null,
    audioUrl?: string | null
  ) => {
    if (!text.trim() && images.length === 0 && !videoUrl && !audioUrl) return;
    await createReply({
      parentId: postId,
      text: text.trim(),
      images,
      videoUrl: videoUrl ?? null,
      audioUrl: audioUrl ?? null,
      whisper,
      mode: "inline",
    });
  };

  // ---- Shared reply/whisper creator (used by both the thread and the inline
  // "insert between cards" UIs) ----
  // Unifies two previously near-identical optimistic-insert paths so comments
  // and whispers reflect instantly and CONSISTENTLY in both the thread view and
  // the timeline group. Handles: optimistic temp insert → swap for the server's
  // real reply on success → rollback on failure. If the parent group isn't part
  // of the currently loaded feed, it falls back to a reliable server refresh
  // instead of silently dropping the comment (the "didn't reflect" bug).
  const createReply = async (opts: {
    parentId: number;
    text: string;
    images: string[];
    videoUrl?: string | null;
    audioUrl?: string | null;
    whisper: boolean;
    mode: "inline" | "thread";
  }): Promise<void> => {
    const { parentId, text, images, videoUrl, audioUrl, whisper, mode } = opts;
    if (!text && images.length === 0 && !videoUrl && !audioUrl) return;
    if (mode === "thread") {
      if (replying) {
        console.warn("[submitBlocked] thread", { replying, parentId });
        return;
      }
      setReplying(whisper ? "whisper" : "comment");
      setReplyError(null);
      setReplyText("");
      setThreadReplyImages([]);
      setThreadReplyVideo(null);
      setThreadReplyAudio(null);
      setThreadWhisper(false);
    } else {
      if (inlineReplying) {
        console.warn("[submitBlocked] inline", { inlineReplying, parentId });
        return;
      }
      setInlineReplying(whisper ? "whisper" : "comment");
      setInlineReplyFor(null); // closes (unmounts) the InlineReplyBox
    }

    // Optimistic reply — appears instantly in the open thread and (when the
    // parent group is loaded) in the timeline.
    const parentWasInFeed = parentInFeed(feedPostsRef.current, parentId);
    const tempId = Date.now();
    const tempReply: FeedPost = {
      id: tempId,
      authorId: auth?.userId ?? "",
      isAuthor: true,
      authorName: auth?.name ?? null,
      authorAvatar: avatarSrc ?? null,
      parentId,
      text,
      images,
      videoUrl: videoUrl ?? null,
      audioUrl: audioUrl ?? null,
      urlPreview: null,
      likeCount: 0,
      likedByMe: false,
      createdAt: new Date().toISOString(),
      lastActivityAt: new Date().toISOString(),
      replies: [],
      replyCount: 0,
    };
    sendingRepliesRef.current.add(tempId);
    if (mode === "thread") {
      setThreadReplies((prev) => [...prev, tempReply]);
    }
    setFeedPosts((prev) =>
      parentInFeed(prev, parentId)
        ? appendReplyLocal(prev, parentId, tempReply, whisper)
        : prev
    );

    // Give the publish fetch an abort timeout so the replying/inlineReplying
    // guard can NEVER stay stuck from a response that never arrives — `finally`
    // below always runs and resets the guard. (A lost response used to leave
    // the guard true forever, silently blocking every later comment: the form
    // stopped closing and nothing reflected locally, which matches the report.)
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 20000);

    try {
      const r = await fetch("/api/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, images, videoUrl, audioUrl, parentId, whisper }),
        signal: ac.signal,
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "コメント失敗");
      const created = d.post;
      const realReply: FeedPost = {
        ...created,
        id: created.id,
        parentId,
        replies: [],
        replyCount: 0,
      };
      sendingRepliesRef.current.delete(tempId);
      // 一覧の下の欄から送って、待つ間にその投稿を開いたときも
      if (threadPostRef.current?.id === parentId) {
        setThreadReplies((prev) => settleReply(prev, tempId, realReply));
      }
      // No auto-scroll / highlight after posting (disabled per user request,
      // 2026-08-17): the new reply is reflected in place, viewport untouched.
      setFeedPosts((prev) => {
        // OPTION B: comments no longer bump the group to the top locally; the
        // new order appears only after a server refresh (groupFeed re-sorts by
        // the server's bumped lastActivityAt on the next load).
        return parentInFeed(prev, parentId)
          ? replaceReplyInFeed(prev, parentId, tempId, realReply, whisper)
          : prev;
      });
      // If the parent group wasn't in the loaded feed at all (e.g. we commented
      // on a post beyond the currently loaded pages, opened from a hot topic,
      // pin, or notification), a silentRefreshFeed() of page 1 can't reach it —
      // the parent may sit deeper than the first FEED_PAGE entries, so the
      // comment stayed hidden until a full reload (the "pagination-crossing"
      // bug). Instead, fetch THAT exact parent group from the server and insert
      // it into the local feed so the comment — and its bump — appears right
      // away. groupFeed() re-sorts by lastActivityAt on render, so a non-whisper
      // group lands at the top and a whisper slots into its natural position.
      if (!parentWasInFeed) {
        try {
          const gr = await fetch(`/api/posts/${parentId}`, { cache: "no-store" });
          const gd = await gr.json();
          if (gr.ok && gd?.post) {
            setFeedPosts((prev) =>
              prev.some((p) => p.id === parentId)
                ? prev
                : [
                    {
                      ...(gd.post as FeedPost),
                      replies: gd.replies ?? [],
                      replyCount: (gd.replies ?? []).length,
                    },
                    ...prev,
                  ]
            );
          } else {
            silentRefreshFeed(); // degraded fallback (may still miss a deep parent)
          }
        } catch {
          silentRefreshFeed(); // degraded fallback on network error
        }
      }
    } catch (err: any) {
      // Rollback the optimistic reply (both the feed group and the thread) and
      // give the text back: in the reply box when it is still that post's, otherwise in a notice.
      setFeedPosts((prev) => removeReplyTemp(prev, parentId, tempId));
      sendingRepliesRef.current.delete(tempId);
      setThreadReplies((prev) => prev.filter((rp) => rp.id !== tempId));
      if (mode === "thread" && threadPostRef.current?.id === parentId && !replyTextRef.current.trim()) {
        setReplyText(text);
        setReplyError(err.message);
      } else {
        // 一覧の下の欄（送ると閉じる）か、もう別の投稿・一覧にいるか、次の文を書いている。
        // 返信欄には入れず（別の投稿に送る・書きかけを消す）、書いた文を知らせに残す
        mantineNotifications.show({
          color: "red",
          autoClose: false,
          title: `返信を送れませんでした（${err.message}）`,
          message: [text, images.length || videoUrl || audioUrl ? "（写真や動画・音声は、もう一度付けてください）" : ""].filter(Boolean).join("\n"),
          style: { whiteSpace: "pre-wrap" },
        });
      }
    } finally {
      clearTimeout(timer);
      if (mode === "thread") setReplying(false);
      else setInlineReplying(false);
    }
  };

  // Open the individual thread view (post + chronological replies)
  const openThread = (postId: number) => {
    // Opening a thread must leave any open profile view — ProfileView takes
    // render priority over the thread, so a stale profileUserId would hide the
    // thread the user just tapped (reported bug, 2026-08-19). The #/user hash
    // (if any) is left alone so the back button still returns to the profile.
    setProfileUserId(null);
    // Seed the thread view INSTANTLY from already-loaded data (the clicked
    // root post is in feedPosts and carries its replies in `.replies`) instead
    // of blanking the screen and waiting on a network round-trip. This is what
    // made "card click → filtered timeline" feel slow. The server fetch below
    // then refreshes in the background so counts / new replies stay current.
    const local = findPostLocal(postId);
    const current = threadLoad.start();
    setThreadLoading(!local);
    setThreadPost(local);
    const seed = local?.replies ?? [];
    const seeded = new Set(seed.map((rp) => rp.id));
    setThreadReplies(seed);
    setReplyText("");
    setThreadReplyImages([]);
    setThreadReplyVideo(null);
    setThreadReplyAudio(null);
    setThreadReplyBoxOpen(false);
    setThreadWhisper(false);
    setReplyError(null);
    // Allow the browser back button to close the thread view. Push the hash
    // ONLY when entering a thread from the timeline; if we're already inside a
    // thread (e.g. tapping a reply card in the thread view) REPLACE it so
    // #/post never stacks up — stacking was why "タイムラインに戻る" needed 2 taps.
    const inThread = (window.location.hash || "").startsWith("#/post/");
    const url = `#/post/${postId}`;
    if (inThread) window.history.replaceState({ thread: postId }, "", url);
    else window.history.pushState({ thread: postId }, "", url);
    fetch(`/api/posts/${postId}`, { cache: "no-store" })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "取得失敗");
        if (!current()) return;
        setThreadPost(d.post);
        setThreadNotify(d.notify ? { postId, n: d.notify } : null);
        setThreadReplies((prev) => mergeLoadedReplies(d.replies ?? [], prev, seeded, sendingRepliesRef.current));
      })
      .catch((err) => { if (current()) setReplyError(err.message); })
      .finally(() => { if (current()) setThreadLoading(false); });
  };
  openThreadRef.current = openThread;

  // ---- Profile timeline ----
  // Navigate to a user's profile timeline. On the first entry push #/user/<userId>
  // so the back button closes it; when already on a profile (avatar→avatar) REPLACE
  // so the hash never stacks. The segment is the opaque public userId — never an
  // email. Legacy `#/user/<email>` links still work: the server's
  // `resolveEmailSegment` accepts either form, and the response canonicalizes the
  // URL back to the userId below.
  const openProfile = useCallback(
    async (userId: string) => {
      const inProfile = (window.location.hash || "").startsWith("#/user/");
      const url = `#/user/${encodeURIComponent(userId)}`;
      if (inProfile) window.history.replaceState({ profile: userId }, "", url);
      else window.history.pushState({ profile: userId }, "", url);
      leaveThread();
      setProfileUserId(userId);
      setProfileData(null);
      setProfilePosts([]);
      setProfileLoading(true);
      const latest = profileLoad.start();
      // 閉じる所は多いので、閉じたかどうかは今出ている人で見る
      const current = () => latest() && profileUserIdRef.current === userId;
      // Seed the header instantly from an already-loaded card (if any).
      for (const root of feedPosts) {
        for (const p of [root, ...(root.replies ?? [])]) {
          if (p.authorId === userId) {
            setProfileData({
              userId,
              isSelf: !!auth && auth.userId === userId,
              name: p.authorName || "",
              avatar: avatarSrc || p.authorAvatar || "",
              bio: "",
              headerImage: null,
              links: [],
              postCount: 0,
              firstPostAt: null,
            });
            break;
          }
        }
      }
      const enc = encodeURIComponent(userId);
      try {
        const [hdr, posts] = await Promise.all([
          fetch(`/api/user/${enc}`, { cache: "no-store" }),
          fetch(`/api/user/${enc}/posts?limit=30`, { cache: "no-store" }),
        ]);
        const hd = await hdr.json();
        const pd = await posts.json();
        if (!current()) return;
        if (hd.profile) {
          setProfileData(hd.profile);
          // Canonicalize the public URL to the opaque userId (never email).
          if (hd.profile.userId) {
            const canon = `#/user/${encodeURIComponent(hd.profile.userId)}`;
            window.history.replaceState({ profile: hd.profile.userId }, "", canon);
          }
        }
        setProfilePosts(pd.posts ?? []);
        setProfileHasMore(!!pd.hasMore);
        const last = pd.posts && pd.posts.length ? pd.posts[pd.posts.length - 1] : null;
        setProfileBefore(last ? last.lastActivityAt || last.createdAt : null);
      } catch {
        // keep the seeded header on failure
      } finally {
        if (latest()) setProfileLoading(false);
      }
    },
    [feedPosts, avatarSrc, leaveThread, profileLoad]
  );
  openProfileRef.current = openProfile;

  // 人のミュート (2026-11-25): プロフィールのボタンから。タイムラインと注目を読み直す。
  const toggleProfileMute = useCallback(async () => {
    const p = profileData;
    if (!p || p.isSelf || !profileUserId || typeof p.muted !== "boolean") return;
    const next = !p.muted;
    try {
      const r = await fetch(`/api/user/${encodeURIComponent(profileUserId)}/mute`, { method: next ? "POST" : "DELETE" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d?.error || "保存できませんでした");
      setProfileData((cur) => (cur ? { ...cur, muted: next } : cur));
      loadFeed(undefined, searchQueryRef.current.trim() || undefined);
      loadersRef.current?.loadHot();
      mantineNotifications.show({ message: next ? `${p.name || "この人"}さんをミュートしました` : "ミュートを外しました", color: "gray" });
    } catch (e) {
      mantineNotifications.show({ message: (e as Error).message, color: "red" });
    }
  }, [profileData, profileUserId, loadFeed]);

  // ⃠ ブロックを変えたあと: 出ているものから外して、全部読み直す（サーバが相手の分を落として返す）。
  const afterBlock = useCallback(
    (userId: string, blocked: boolean) => {
      setProfileData((cur) => (cur && cur.userId === userId ? { ...cur, blocked } : cur));
      if (blocked) {
        setChatMessages((prev) => prev.filter((m) => m.authorId !== userId));
        setProfilePosts((prev) => prev.filter((p) => p.authorId !== userId));
        // 開いている投稿は読み直さない（書きかけの返信を消さないように）。相手の分だけ外す。
        setThreadReplies((prev) => prev.filter((p) => p.authorId !== userId));
        if (threadPostRef.current?.authorId === userId) {
          leaveThread();
          window.history.replaceState({}, "", "#/");
        }
      }
      loadFeed(undefined, searchQueryRef.current.trim() || undefined);
      loadersRef.current?.loadHot();
      void loadersRef.current?.loadChat();
      loadNotifications();
      refreshAfterBlock();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loadFeed, leaveThread, loadNotifications]
  );
  const unblockProfile = useCallback(async () => {
    if (!profileUserId) return;
    const e = await setBlocked(profileUserId, false);
    if (e) return void mantineNotifications.show({ message: e, color: "red" });
    afterBlock(profileUserId, false);
    mantineNotifications.show({ message: "ブロックを外しました", color: "gray" });
  }, [profileUserId, afterBlock]);

  const closeProfile = useCallback(() => {
    setProfileUserId(null);
    setProfileData(null);
    setProfilePosts([]);
    setProfileBefore(null);
    window.history.replaceState({}, "", "#/");
  }, []);

  const loadMoreProfile = useCallback(async () => {
    if (!profileUserIdRef.current || !profileBefore || profileLoading) return;
    setProfileLoading(true);
    const shown = profileUserIdRef.current;
    const latest = profileLoad.start();
    const seg = profileData?.userId || shown;
    const enc = encodeURIComponent(seg);
    try {
      const res = await fetch(
        `/api/user/${enc}/posts?before=${encodeURIComponent(profileBefore)}&limit=30`,
        { cache: "no-store" }
      );
      const pd = await res.json();
      if (!latest() || profileUserIdRef.current !== shown) return;
      const more = pd.posts ?? [];
      setProfilePosts((prev) => [...prev, ...more]);
      setProfileHasMore(!!pd.hasMore);
      const last = more.length ? more[more.length - 1] : null;
      setProfileBefore(last ? last.lastActivityAt || last.createdAt : null);
    } catch {
      // ignore — pagination is best-effort
    } finally {
      if (latest()) setProfileLoading(false);
    }
  }, [profileBefore, profileLoading, profileData, profileLoad]);

  // ---- Profile edit ----
  const openEditProfile = useCallback(() => {
    if (!profileData) return;
    setProfileForm({
      displayName: profileData.displayNameSet ? profileData.name : "",
      bio: profileData.bio,
      headerImage: profileData.headerImage || "",
    });
    const links = profileData.links.length
      ? profileData.links.map((l) => ({ label: l.label || "", href: l.href || "" }))
      : [{ label: "", href: "" }];
    setProfileLinks(links);
    setEditingProfile(true);
    if (profileData.isSelf) {
      setAvatarCustom(null);
      fetch("/api/profile/avatar", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => setAvatarCustom(d ? !!d.custom : false))
        .catch(() => setAvatarCustom(false));
    }
  }, [profileData]);

  // ---- 自分のアイコン: 選ぶ → 丸く切り抜く → 上げる ----
  const onProfileAvatarPick = useCallback((files: FileList | null) => {
    if (!files || !files[0]) return;
    setAvatarCrop({ url: URL.createObjectURL(files[0]) });
    setActionError(null);
  }, []);
  const closeAvatarCrop = useCallback(() => {
    setAvatarCrop((c) => {
      if (c) URL.revokeObjectURL(c.url);
      return null;
    });
  }, []);
  const applyAvatarUrl = useCallback((avatar: string) => {
    setProfileData((p) => (p ? { ...p, avatar } : p));
    setAuth((a) => (a ? { ...a, avatar } : a));
  }, []);
  const onAvatarApply = useCallback(
    (blob: Blob) => {
      setAvatarUploading(true);
      (async () => {
        try {
          const fd = new FormData();
          fd.append("image", new File([blob], "avatar.jpg", { type: "image/jpeg" }));
          const res = await fetch("/api/profile/avatar", { method: "POST", body: fd });
          const d = await res.json().catch(() => ({}));
          if (!res.ok || !d.avatar) {
            setActionError(d.error || "アイコンを保存できませんでした");
            return;
          }
          applyAvatarUrl(d.avatar);
          setAvatarCustom(true);
          closeAvatarCrop();
        } catch {
          setActionError("アイコンを保存できませんでした");
        } finally {
          setAvatarUploading(false);
        }
      })();
    },
    [applyAvatarUrl, closeAvatarCrop]
  );
  const resetAvatar = useCallback(async () => {
    setAvatarUploading(true);
    try {
      const res = await fetch("/api/profile/avatar", { method: "DELETE" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.avatar) {
        setActionError(d.error || "戻せませんでした");
        return;
      }
      applyAvatarUrl(d.avatar);
      setAvatarCustom(false);
    } catch {
      setActionError("戻せませんでした");
    } finally {
      setAvatarUploading(false);
    }
  }, [applyAvatarUrl]);

  // Open the header-image crop editor (drag-to-pan + zoom, then crop+resize to
  // the banner aspect). The file itself is NOT uploaded until the user applies
  // a crop, so "/uploads" never receives a full-resolution original.
  const onProfileHeaderPick = useCallback((files: FileList | null) => {
    if (!files || !files[0]) return;
    const file = files[0];
    setCropSource({ url: URL.createObjectURL(file), file });
    setCropModalOpen(true);
    setActionError(null);
  }, []);

  // Upload the cropped banner. CRITICAL: /api/upload reads the "images" field
  // (plural) — a singular "image" field returns "画像が選択されていません" 400.
  const onBannerApply = useCallback(
    (blob: Blob) => {
      setProfileUploading(true);
      (async () => {
        try {
          const fd = new FormData();
          fd.append("images", new File([blob], "banner.jpg", { type: "image/jpeg" }));
          const res = await fetch("/api/upload", { method: "POST", body: fd });
          const d = await res.json();
          if (!res.ok || !d.urls || !d.urls[0]) {
            setActionError("画像のアップロードに失敗しました");
            return;
          }
          setProfileForm((f) => ({ ...f, headerImage: d.urls[0] }));
          setCropModalOpen(false);
          setCropSource((cs) => {
            if (cs) URL.revokeObjectURL(cs.url);
            return null;
          });
        } catch {
          setActionError("画像のアップロードに失敗しました");
        } finally {
          setProfileUploading(false);
        }
      })();
    },
    []
  );

  const saveProfile = useCallback(async () => {
    if (!profileUserIdRef.current || profileSaving) return;
    setProfileSaving(true);
    try {
      // Use the opaque userId (never the email) as the path segment. The email
      // is an internal key; exposing it in the URL is what the user_id switch
      // was meant to stop, and a raw email in the path can 404 if the segment
      // isn't resolved. profileData.userId is set once the profile loads.
      const seg = profileData?.userId || profileUserIdRef.current;
      const res = await fetch(`/api/user/${encodeURIComponent(seg)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          display_name: profileForm.displayName,
          bio: profileForm.bio,
          header_image: profileForm.headerImage || null,
          links: profileLinks
            .filter((l) => l.href.trim())
            .map((l) => ({ label: l.label.trim(), href: l.href.trim() })),
        }),
      });
      const d = await res.json();
      if (!res.ok) {
        setActionError(d.error || "保存に失敗しました");
        return;
      }
      setProfileData(d.profile);
      setEditingProfile(false);
      // Saving our OWN profile: refresh the session name so the bottom-left
      // corner and composer (both rendered from auth?.name) reflect the change
      // immediately, instead of showing the stale name until a reload.
      if (profileUserIdRef.current === auth?.userId && d.profile?.name) {
        setAuth((a) => (a ? { ...a, name: d.profile.name } : a));
      }
    } catch {
      setActionError("保存に失敗しました");
    } finally {
      setProfileSaving(false);
    }
  }, [profileSaving, profileForm, profileLinks, auth, profileData]);

  // Find a post we've already loaded (root cards, their nested inline replies,
  // and pinned/hot sidebar posts) by id — used to seed thread views instantly.
  const findPostLocal = (postId: number): FeedPost | null => {
    for (const root of feedPosts) {
      if (root.id === postId) return root;
      const inReplies = (root.replies ?? []).find((r) => r.id === postId);
      if (inReplies) return inReplies;
    }
    return (
      pinnedPosts.find((p) => p.id === postId) ??
      hotPosts.find((p) => p.id === postId) ??
      null
    );
  };

  const closeThread = () => {
    // Deterministically close the thread: clear the view and normalize the URL
    // back to the timeline with replaceState (NOT history.back()). This always
    // returns in a single tap regardless of how the thread was entered (card
    // click, nested reply, deep link). With openThread now using replaceState
    // for nested navigation, there is never more than one #/post entry that
    // could stack the back button. Browser back/forward on a pushed hash is
    // still handled by the popstate listener.
    leaveThread();
    setThreadReplyBoxOpen(false);
    if ((window.location.hash || "").startsWith("#/post/")) {
      try {
        window.history.replaceState(null, "", window.location.pathname + clubQueryString());
      } catch {
        // ignore — hash normalization is best-effort
      }
    }
    // Use silent diff refresh instead of full reload — preserves scroll
    // position and loaded older pages while syncing reply counts.
    silentRefreshFeed();
  };

  // Return to the top/home (feed) view from anywhere — including from a thread.
  const goHome = () => {
    // Explicitly refresh the timeline: the user asked that the header logo and
    // the sidebar タイムライン link always reload the feed. If we're already
    // viewing the feed the activeNav effect won't re-run (nav unchanged), so
    // reload here; when switching in from another tab the effect already
    // loads it, so we skip to avoid a double fetch.
    showTimeline(); // ロゴ/タイムラインを押したら チャット から タイムライン タブへ切替
    const wasOnFeed = activeNavRef.current === "feed";
    setActiveNav("feed");
    leaveThread();
    setInlineReplyFor(null);
    setNavOpened(false);
    // Closing the profile view + right panel here is what makes the sidebar
    // 「タイムライン」link work while the profile (or the right drawer) is open —
    // ProfileView takes priority over the feed in render order, so leaving
    // profileUserId set would keep showing the profile (reported bug, 2026-08-19).
    setProfileUserId(null);
    setAsideOpened(false);
    // Clear search when going home
    if (searchQuery) setSearchQuery("");
    if (window.location.hash.startsWith("#/post/") || window.location.hash.startsWith("#/user/")) {
      // Replace the hash so we don't leave the thread/profile in history (a
      // stale #/user/ would re-open the profile on reload after going home).
      try {
        window.history.replaceState(null, "", window.location.pathname + clubQueryString());
      } catch {
        // ignore
      }
    }
    if (wasOnFeed) loadFeed();
    // Smoothly scroll the timeline back to the top.
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  // 「チャットに引用」(ドリキン 2026-10-20「タイムラインの記事のURLを簡単にチャットに
  // 引用できるようにしたい」)。投稿の抜粋とパーマリンク（返信はスレッドのルート）を
  // チャットの入力欄の末尾に足し（下書きは残す）、チャットを開いて入力欄にフォーカス。
  // @メンションは付けない（通知しない）。チャット表示はスレッド/検索/プロフィールより
  // 描画が優先されるが、タブバーはホーム直下でしか出ないので、戻れるようにスレッド・
  // 検索・プロフィールを閉じてホーム（タイムライン/チャットのタブ）に揃えてから開く。
  // 「ネタ帳に送る」(ドリキン 2026-10-20, docs/neta-client-spec.md)。ネタ帳は公開サイト
  // なので必ず確認の画面を出す。説明は空から（会員限定の本文を勝手に公開しない）。
  const openNeta = (post: FeedPost) => {
    const urls = netaCandidates(post);
    if (urls.length === 0) return;
    setNetaPost(post);
    setNetaUrls(urls);
    setNetaUrl(urls[0]);
    setNetaTitle(netaDefaultTitle(urls[0], post.urlPreview));
    setNetaDesc("");
    setNetaError(null);
    setNetaDone(false);
    setNetaSending(false);
  };
  const closeNeta = () => {
    if (netaSending) return;
    setNetaPost(null);
  };
  const changeNetaUrl = (url: string) => {
    // 題名が前の URL の既定（カードの題名か空）のままなら、新しい URL の既定に入れ替える。
    if (netaTitle === netaDefaultTitle(netaUrl, netaPost?.urlPreview)) {
      setNetaTitle(netaDefaultTitle(url, netaPost?.urlPreview));
    }
    setNetaUrl(url);
    setNetaError(null);
  };
  const sendNeta = async () => {
    if (netaSending || !netaTitle.trim() || !netaUrl) return;
    setNetaSending(true);
    setNetaError(null);
    try {
      const res = await fetch("/api/neta", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: netaUrl, title: netaTitle.trim(), description: netaDesc.trim() || undefined }),
      });
      const d = await res.json().catch(() => null);
      if (res.ok && d?.ok) {
        if (typeof d.site === "string" && /^https:\/\/(bsm|neta)\.backspace\.fm(\/|$)/.test(d.site)) setNetaSentSite(d.site);
        setNetaDone(true);
      } else if (res.status === 409 && d?.existing) {
        setNetaError(`今週のネタ帳には ${d.existing.submitter ?? "ほかの人"} さんが「${d.existing.title ?? ""}」として投稿済みです`);
      } else {
        setNetaError(typeof d?.error === "string" && d.error ? d.error : `送れませんでした（${res.status}）`);
      }
    } catch {
      setNetaError("送れませんでした。通信を確かめてください");
    } finally {
      setNetaSending(false);
    }
  };

  const quotePostToChat = (post: FeedPost) => {
    const quote = quoteText({
      authorName: post.authorName,
      text: post.text,
      hasImages: (post.images?.length ?? 0) > 0,
      permalink: postPermalink(post.parentId ?? post.id),
      linkTitle: post.urlPreview?.title ?? null,
    });
    setChatText((cur) => appendQuote(cur, quote));
    if (threadPost) closeThread();
    setProfileUserId(null);
    if (searchQuery) setSearchQuery("");
    if (activeNavRef.current !== "feed") setActiveNav("feed");
    setNavOpened(false);
    setAsideOpened(false);
    favViewRef.current = false;
    setFavView(false);
    bmViewRef.current = false;
    setBmView(false);
    setChatMention(null);
    openChat();
    // The composer mounts with the chat view; wait for it (a few frames at most).
    let tries = 0;
    const focusEnd = () => {
      const ta = chatInputRef.current;
      if (!ta) {
        if (++tries < 30) requestAnimationFrame(focusEnd);
        return;
      }
      ta.focus();
      const end = ta.value.length;
      ta.setSelectionRange(end, end);
      ta.scrollTop = ta.scrollHeight;
    };
    requestAnimationFrame(() => requestAnimationFrame(focusEnd));
  };

  // チャット内の B-guru 投稿リンクをクリック → 新しいタブではなくこのページで
  // スレッドを開く。チャット表示はスレッドより描画優先なのでタイムラインに切り替える。
  const openPostFromChat = (postId: number) => {
    showTimeline();
    openThread(postId);
  };

  // 「いいね」は廃止（2026-10-22 オーナー決定）。リアクションの ❤️ を使う（docs/timeline-spec.md）。

  // ---- お気に入りトグル（投稿者単位・楽観更新 + Undo トースト） ----
  //   連打/Undo/サーバー応答の競合を防ぐ: in-flight 中は新規トグルを無視
  //   （reviews deleg_ff5980c7 issue#2）。トグルは 1 投稿者につき直列化。
  const favInFlightRef = useRef<Set<string>>(new Set());
  const toggleFavoriteFor = useCallback((post: FeedPost) => {
    const authorId = post.authorId;
    const name = post.authorName ?? "このユーザー";
    if (!auth || !authorId || post.isAuthor) return;
    // in-flight 中の同一投稿者へのトグルは無視（サーバー応答が確定するまで次の操作を待つ）。
    //   Undo は in-flight 解消後に効くので誤った undo 発火も起きない。
    if (favInFlightRef.current.has(authorId)) return;
    const wasFav = favoriteIdsRef.current.has(authorId);
    favInFlightRef.current.add(authorId);
    // 楽観更新: feed + thread の全カードの favoriteByMe を一括反転
    //   （同じ投稿者の全カードが一斉に変わる）。
    //   お気に入りタブ表示中に解除した場合は、その投稿者のカードをフィードから
    //   即座に除く（Instagram と同じ挙動 — 解除したら即フィードから消える）。
    const flip = (p: any) => {
      if (p.authorId === authorId && !p.isAuthor) {
        return { ...p, favoriteByMe: !wasFav };
      }
      if (p.replies?.length) {
        return { ...p, replies: p.replies.map(flip) };
      }
      return p;
    };
    if (favViewRef.current && wasFav) {
      // 解除 → お気に入りタブからは消す（返信込みで一括除去）
      const drop = (list: any[]) => {
        const out: any[] = [];
        for (const p of list) {
          if (p.authorId === authorId) continue;
          if (p.replies?.length) out.push({ ...p, replies: p.replies.filter((r: any) => r.authorId !== authorId) });
          else out.push(p);
        }
        return out;
      };
      setFeedPosts((prev) => drop(prev));
      setThreadReplies((prev) => prev.filter((r: any) => r.authorId !== authorId));
    } else {
      setFeedPosts((prev) => prev.map(flip));
      setThreadPost((prev) => (prev ? flip(prev) : prev));
      setThreadReplies((prev) => prev.map(flip));
    }
    // favorites Set も即時反映（タブ表示の即時性）
    const nextSet = new Set(favoriteIdsRef.current);
    if (wasFav) nextSet.delete(authorId);
    else nextSet.add(authorId);
    setFavoriteIdsBoth(nextSet);
    // Undo 用クロージャ（トーストの「取り消す」から呼ぶ）。Undo 実行時に
    //   in-flight チェックを通すため favUndoRef 経由でのみ発火する。
    favUndoRef.current = () => {
      // Undo の対象は「直前に確定した状態」— in-flight 中は呼ばない
      //   （フェーズ管理は リクエスト完了時の favUndoRef.current = null で担保）。
      const target = wasFav ? false : true;
      const revertSet = new Set(favoriteIdsRef.current);
      if (target) revertSet.add(authorId);
      else revertSet.delete(authorId);
      setFavoriteIdsBoth(revertSet);
      const revert = (p: any) => {
        if (p.authorId === authorId && !p.isAuthor) {
          return { ...p, favoriteByMe: target };
        }
        if (p.replies?.length) {
          return { ...p, replies: p.replies.map(revert) };
        }
        return p;
      };
      setFeedPosts((prev) => prev.map(revert));
      setThreadPost((prev) => (prev ? revert(prev) : prev));
      setThreadReplies((prev) => prev.map(revert));
      favUndoRef.current = null;
    };
    // サーバー同期: 冪等 API。失敗時は楽観状態をロールバック。
    fetch("/api/favorites", {
      method: wasFav ? "DELETE" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: authorId }),
    })
      .then((r) => r.json())
      .then((d) => {
        if (d.error || typeof d.favorited !== "boolean") {
          favUndoRef.current?.();
          return;
        }
        // サーバー応答と楽観状態の最終同期（二重タップ対策）。
        //   Undo ボタンはこの応答まで非活性なので、ここで undo を上書きする競合は起きない。
        const sync = (p: any) => {
          if (p.authorId === authorId && !p.isAuthor) {
            return { ...p, favoriteByMe: d.favorited };
          }
          if (p.replies?.length) {
            return { ...p, replies: p.replies.map(sync) };
          }
          return p;
        };
        setFeedPosts((prev) => prev.map(sync));
        setThreadPost((prev) => (prev ? sync(prev) : prev));
        setThreadReplies((prev) => prev.map(sync));
        const syncedSet = new Set(favoriteIdsRef.current);
        if (d.favorited) syncedSet.add(authorId);
        else syncedSet.delete(authorId);
        setFavoriteIdsBoth(syncedSet);
        favUndoRef.current = null; // 確定したので Undo は無効化
      })
      .catch(() => {
        favUndoRef.current?.();
      })
      .finally(() => {
        // in-flight 解放: どのパス（成功/失敗/Undo rollback）でも必ず通る
        favInFlightRef.current.delete(authorId);
      });
    // トースト（取り消しボタン付き、5秒）。Undo は in-flight 解決後に有効。
    //   トーストは常に最新 1 枚に保つ（投稿者A のトースト表示中に B をトグルしたら
    //   A のトーストを消す — 古い onClick が最新の Undo を壊すのを防ぐ）。
    //   hide() は自分の id だけを消す（clean() は他トーストも消すので使わない）。
    if (favToastIdRef.current) {
      try { mantineNotifications.hide(favToastIdRef.current); } catch { /* already gone */ }
    }
    const toastId = `fav-${authorId}-${Date.now()}`;
    favToastIdRef.current = toastId;
    mantineNotifications.show({
      id: toastId,
      message: wasFav ? `${name} をお気に入りから外しました（タップで取り消し）` : `${name} をお気に入りに追加しました（タップで取り消し）`,
      color: wasFav ? "gray" : "yellow",
      autoClose: 5000,
      withCloseButton: true,
      onClick: () => {
        // トースト自体をタップ = 取り消す（誤爆防止の二重安全装置の2つ目）。
        //   トグル再タップと併用できる。Undo 済みなら no-op。
        if (favUndoRef.current) favUndoRef.current();
        if (favToastIdRef.current) {
          try { mantineNotifications.hide(favToastIdRef.current); } catch { /* gone */ }
          favToastIdRef.current = null;
        }
      },
      onClose: () => {
        if (favToastIdRef.current === toastId) favToastIdRef.current = null;
      },
    });
  }, [auth]);

  // ---- お気に入りタブ切替: SegmentedControl の onChange が直接 favView を
  //   切り替えるので、別の切り替え関数は不要（重複実装の排除）。 ----

  // ---- ブックマークトグル（投稿単位・楽観更新 + Undo トースト） ----
  //   お気に入り toggleFavoriteFor と同型。post 単位なので authorId の代わりに
  //   postId を使い、bmView 中の解除ではそのカードを即フィードから外す。
  const toggleBookmarkFor = useCallback((post: FeedPost) => {
    const postId = post.id;
    if (!auth) return;
    if (bmInFlightRef.current.has(postId)) return;
    const wasBm = bookmarkIdsRef.current.has(postId);
    bmInFlightRef.current.add(postId);
    const flip = (p: any) => {
      if (p.id === postId) return { ...p, bookmarkedByMe: !wasBm };
      if (p.replies?.length) return { ...p, replies: p.replies.map(flip) };
      return p;
    };
    // bm タブ中の解除で drop したカードを保持（Undo 復元用）。
    const droppedRoots: any[] = [];
    const droppedReplies: any[] = [];
    // React は更新の関数を 2 回呼ぶことがある（続きを小分けに描いている間など）ので、戻すときに重なりを除く
    const once = (list: any[]) => [...new Map(list.map((p) => [p.id, p])).values()];
    if (bmViewRef.current && wasBm) {
      // 解除 → ブックマークタブからは消す。Undo 復元用に droppedRoots/Replies に保持。
      const drop = (list: any[]) => {
        const out: any[] = [];
        for (const p of list) {
          if (p.id === postId) { droppedRoots.push(p); continue; }
          if (p.replies?.length) {
            const kept = p.replies.filter((r: any) => r.id !== postId);
            if (kept.length !== p.replies.length) {
              droppedReplies.push(...p.replies.filter((r: any) => r.id === postId));
              out.push({ ...p, replies: kept });
            } else out.push(p);
          } else out.push(p);
        }
        return out;
      };
      setFeedPosts((prev) => drop(prev));
      setThreadReplies((prev) => {
        droppedReplies.push(...prev.filter((r: any) => r.id === postId));
        return prev.filter((r: any) => r.id !== postId);
      });
    } else {
      setFeedPosts((prev) => prev.map(flip));
      setThreadPost((prev) => (prev ? flip(prev) : prev));
      setThreadReplies((prev) => prev.map(flip));
    }
    const nextSet = new Set(bookmarkIdsRef.current);
    if (wasBm) nextSet.delete(postId);
    else nextSet.add(postId);
    setBookmarkIdsBoth(nextSet);
    bmUndoRef.current = () => {
      const target = wasBm ? false : true;
      const revertSet = new Set(bookmarkIdsRef.current);
      if (target) revertSet.add(postId);
      else revertSet.delete(postId);
      setBookmarkIdsBoth(revertSet);
      const revert = (p: any) => {
        if (p.id === postId) return { ...p, bookmarkedByMe: target };
        if (p.replies?.length) return { ...p, replies: p.replies.map(revert) };
        return p;
      };
      // bm タブ中の解除で drop() したカードは、Undo 時に先頭へ復元する
      //   （元位置は last_activity 順の再構築コストに見合わないため先頭で十分 —
      //    次回 loadFeed で本来の順序に戻る）。
      if (bmViewRef.current && wasBm) {
        setFeedPosts((prev) => {
          const restored = once(droppedRoots).map((p) => ({ ...p, bookmarkedByMe: false }));
          const others = prev.map(revert);
          return restored.length > 0 ? [...restored, ...others] : others;
        });
        if (droppedReplies.length > 0) {
          setThreadReplies((prev) => [
            ...prev,
            ...once(droppedReplies).map((r) => ({ ...r, bookmarkedByMe: false })),
          ]);
        }
      } else {
        setFeedPosts((prev) => prev.map(revert));
        setThreadPost((prev) => (prev ? revert(prev) : prev));
        setThreadReplies((prev) => prev.map(revert));
      }
      bmUndoRef.current = null;
    };
    fetch("/api/bookmarks", {
      method: wasBm ? "DELETE" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ postId }),
    })
      .then((r) => r.json())
      .then((d) => {
        if (d.error || typeof d.bookmarked !== "boolean") {
          bmUndoRef.current?.();
          return;
        }
        const sync = (p: any) => {
          if (p.id === postId) return { ...p, bookmarkedByMe: d.bookmarked };
          if (p.replies?.length) return { ...p, replies: p.replies.map(sync) };
          return p;
        };
        setFeedPosts((prev) => prev.map(sync));
        setThreadPost((prev) => (prev ? sync(prev) : prev));
        setThreadReplies((prev) => prev.map(sync));
        const syncedSet = new Set(bookmarkIdsRef.current);
        if (d.bookmarked) syncedSet.add(postId);
        else syncedSet.delete(postId);
        setBookmarkIdsBoth(syncedSet);
        bmUndoRef.current = null;
      })
      .catch(() => {
        bmUndoRef.current?.();
      })
      .finally(() => {
        bmInFlightRef.current.delete(postId);
      });
    // トースト（タップで取り消し・5秒・単一化）。お気に入りと同型。
    if (bmToastIdRef.current) {
      try { mantineNotifications.hide(bmToastIdRef.current); } catch { /* gone */ }
    }
    const toastId = `bm-${postId}-${Date.now()}`;
    bmToastIdRef.current = toastId;
    mantineNotifications.show({
      id: toastId,
      message: wasBm ? "ブックマークから外しました（タップで取り消し）" : "ブックマークに保存しました（タップで取り消し）",
      color: wasBm ? "gray" : "blue",
      autoClose: 5000,
      withCloseButton: true,
      onClick: () => {
        if (bmUndoRef.current) bmUndoRef.current();
        if (bmToastIdRef.current) {
          try { mantineNotifications.hide(bmToastIdRef.current); } catch { /* gone */ }
          bmToastIdRef.current = null;
        }
      },
      onClose: () => {
        if (bmToastIdRef.current === toastId) bmToastIdRef.current = null;
      },
    });
  }, [auth]);

  // ---- Reactions (posts) -------------------------------------------------
  // The ids are derived from what is on screen so the batched fetch only asks
  // for visible posts. `usePostReactionStore` re-fetches when the id set changes.
  //
  // ★ 返信（threadReplies）も必ず含める。返信は feedPosts とは別の state なので、
  //   feedPosts だけを渡すと**返信のリアクションが一度も取得されない**。
  //   症状は「付けた直後は楽観的更新で出るが、しばらくすると消える」
  //   （takuto 2026-09-26 のバグ報告）。DB には保存されているのに、
  //   取得リクエストに ID が入っていないため画面から消える。
  //
  // ★★ 楽観投稿の tempId（= Date.now()・13 桁）は**必ず除外する**。含めると
  //   `/api/reactions?ids=...` が `$2::int[]` で 22003 になり、**バッチ全体が
  //   失敗して他の全カードのリアクションも表示されなくなる**（実測 132 件）。
  //   除外しても投稿直後の表示は壊れない — `setFor(tempId, ...)` がローカル
  //   state に入るため、サーバー確定で id が差し替わるまで楽観表示が維持される。
  const feedPostIds = useMemo(() => {
    const ids = feedPosts.map((p) => p.id);
    // スレッド表示中の返信も対象にする（重複は Set で潰す）
    for (const r of threadReplies) ids.push(r.id);
    // ★ タイムラインのインライン返信（post.replies = CollapsibleReplies で描画
    //   される返信）も対象にする。含めないと返信のリアクションがスレッドを開いた
    //   時しか取得されず、閉じた途端に useReactions の map 全置換で消える
    //   （takuto 2026-09-26「出たり出なかったり」の再発）。
    for (const p of feedPosts) for (const r of p.replies ?? []) ids.push(r.id);
    // ★ プロフィールTLの投稿も対象（ProfileView も renderReactionBar を使う）。
    //   そのインライン返信（post.replies）も同様に含める（レビュー F1）。
    for (const p of profilePosts) {
      ids.push(p.id);
      for (const r of p.replies ?? []) ids.push(r.id);
    }
    // tempId（int32 を超える楽観 ID）を落とす。上限は read-state.ts が正本。
    return Array.from(new Set(ids)).filter((id) => id > 0 && id <= PG_INT_MAX);
  }, [feedPosts, threadReplies, profilePosts]);
  const reactionStore = usePostReactionStore(feedPostIds);
  const { emojis: customEmojis, reload: reloadCustomEmojis } = useCustomEmojis();

  // The name shown for ME in a reaction's 「付けた人」 list until the server answers. Never the
  // email (the tooltip is on screen; the server also returns display names, cut at '@').
  const myReactorName = displayName.includes("@") ? displayName.split("@")[0] : displayName;

  // Toggle a reaction optimistically, then reconcile with the server's summary.
  // The server returns the authoritative list for the target, so a failed
  // request is corrected by the next fetch rather than left wrong.
  const handleToggleReaction = useCallback(
    (postId: number, emoji: string) => {
      const current = reactionStore.get(postId);
      // 自分が付けていれば外す・まだなら足す（lib/reaction-optimistic.ts）。
      const optimistic: ReactionSummary[] = toggleReactionOptimistic(current, emoji, myReactorName);
      reactionStore.setFor(postId, optimistic);

      fetch("/api/reactions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetType: "post", targetId: postId, emoji }),
      })
        .then(async (r) => {
          const d = await r.json();
          if (!r.ok) throw new Error(d.error || "リアクションに失敗しました");
          reactionStore.setFor(postId, d.reactions ?? []);
        })
        .catch((err) => {
          setActionError(err.message);
          // Roll back to the pre-toggle state so the UI never lies.
          reactionStore.setFor(postId, current);
        });
    },
    [reactionStore, myReactorName]
  );

  const handleDeleteEmoji = useCallback(
    async (id: number) => {
      const r = await fetch(`/api/emojis/${id}`, { method: "DELETE" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "削除に失敗しました");
      reloadCustomEmojis();
    },
    [reloadCustomEmojis]
  );

  const handleRegisterEmoji = useCallback(
    async (name: string, file: File) => {
      const fd = new FormData();
      fd.append("name", name);
      fd.append("image", file);
      const r = await fetch("/api/emojis", { method: "POST", body: fd });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "登録に失敗しました");
      reloadCustomEmojis();
    },
    [reloadCustomEmojis]
  );

  // One row per post, built once here so every PostCard gets the same wiring.
  // ★ リアクションの中身に依存させない。ここが作り直されると、一覧の全カードが描き直される。
  const renderReactionBar = useCallback(
    (postId: number, compact?: boolean) => (
      <PostReactionBar
        store={reactionStore}
        postId={postId}
        customEmojis={customEmojis}
        onToggle={(emoji) => handleToggleReaction(postId, emoji)}
        onRegisterEmoji={auth ? handleRegisterEmoji : undefined}
        onDeleteEmoji={auth ? handleDeleteEmoji : undefined}
        compact={compact}
      />
    ),
    [reactionStore, customEmojis, handleToggleReaction, handleRegisterEmoji, handleDeleteEmoji, auth]
  );

  // ---- Reactions (chat) --------------------------------------------------
  // Same machinery as posts, different target type. Kept as a separate hook
  // call because the id set comes from a different source (the chat list).
  //
  // ★ 投稿側と同じく int32 の上限でフィルタする。チャットに楽観 tempId は
  //   現状無いが、片方だけ直して片方が漏れる事故を防ぐため同じ境界を適用する。
  const chatMessageIds = useMemo(
    () => chatMessages.map((m) => m.id).filter((id) => id > 0 && id <= PG_INT_MAX),
    [chatMessages]
  );
  const { reactions: chatReactions, setFor: setChatReactions } = useReactions(
    "chat",
    chatMessageIds
  );

  const handleToggleChatReaction = useCallback(
    (messageId: number, emoji: string) => {
      const current = chatReactions[messageId] ?? [];
      // 自分が付けていれば外す・まだなら足す（lib/reaction-optimistic.ts）。
      const optimistic: ReactionSummary[] = toggleReactionOptimistic(current, emoji, myReactorName);
      setChatReactions(messageId, optimistic);

      fetch("/api/reactions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetType: "chat", targetId: messageId, emoji }),
      })
        .then(async (r) => {
          const d = await r.json();
          if (!r.ok) throw new Error(d.error || "リアクションに失敗しました");
          setChatReactions(messageId, d.reactions ?? []);
        })
        .catch((err) => {
          setActionError(err.message);
          setChatReactions(messageId, current);
        });
    },
    [chatReactions, setChatReactions, myReactorName]
  );

  const renderChatReactionBar = useCallback(
    (messageId: number) => (
      <ReactionBar
        reactions={chatReactions[messageId] ?? []}
        customEmojis={customEmojis}
        onToggle={(emoji) => handleToggleChatReaction(messageId, emoji)}
        onRegisterEmoji={auth ? handleRegisterEmoji : undefined}
        onDeleteEmoji={auth ? handleDeleteEmoji : undefined}
        compact
      />
    ),
    [chatReactions, customEmojis, handleToggleChatReaction, handleRegisterEmoji, handleDeleteEmoji, auth]
  );

  // ✉️👥 DM をチャットと同じ機能に（docs/dm-chat-parity-spec.md）: 本文の描き方・カスタム絵文字・自分の名前を DM の引き出しへ。
  // 投稿リンクを押したら DM を閉じてタイムラインでスレッドを開く（チャットと同じ行き先）。
  // （openPostFromChat は毎回作り直されるので、この値も毎回作り直される。DM の引き出しは小さいので気にしない。）
  const dmChatKit = useMemo<DmChatKit>(
    () => ({
      renderBody: (body: string) =>
        renderChatBody(body, mentionMembers, auth?.userId || "", (postId) => {
          closeDm();
          openPostFromChat(postId);
        }),
      customEmojis,
      onRegisterEmoji: auth ? handleRegisterEmoji : undefined,
      onDeleteEmoji: auth ? handleDeleteEmoji : undefined,
      myName: myReactorName,
    }),
    [mentionMembers, auth, customEmojis, handleRegisterEmoji, handleDeleteEmoji, myReactorName, openPostFromChat]
  );

  // Pin / unpin own post. The right-sidebar panel is the canonical home for
  // pins now, so refresh it (and the feed) when a pin changes.
  const handlePin = (postId: number) => {
    fetch(`/api/posts/${postId}/pin`, { method: "POST" })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "ピン更新失敗");
        loadFeed();
        loadPinned();
      })
      .catch((err) => setActionError(err.message));
  };

  // Scroll the timeline to a pinned post's card, briefly highlighting it, so the
  // user sees it in context with the surrounding posts. If the post isn't in the
  // already-loaded feed, wait for a fresh load (pinned posts are recent, so they
  // usually appear on the first page after switching back to ホーム), then page
  // back in time (bounded); as a last resort open the thread view.
  const scrollToPinnedPost = async (postId: number, rootClub?: string | null) => {
    // Close the mobile right sidebar (aside overlay) so the user sees the
    // timeline scroll happen. On desktop the aside is always visible and this
    // is a no-op.
    setAsideOpened(false);
    // Flag this card as "loading" so the sidebar shows a spinner on it while we
    // page back to fetch the (possibly not-yet-loaded) post.
    setScrollingPostId(postId);
    const nav = activeNavRef.current;
    if (nav !== "feed") setActiveNav("feed");
    // チャット表示中はタイムラインが描画されていないので、先に切り替える
    // （リュー 2026-10-16 「チャットを見ている時に通知を押しても飛ばない」）。
    if (chatViewRef.current) {
      showTimeline();
      await new Promise((r) =>
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => r(null)))
      );
    }

    const findEl = () =>
      document.querySelector(
        `[data-post-id="${postId}"]`
      ) as HTMLElement | null;

    const revealAndScroll = (el: HTMLElement) => {
      setScrollingPostId(null);
      el.classList.add("pin-target-flash");
      window.setTimeout(() => el.classList.remove("pin-target-flash"), 2400);
      // 即時ジャンプ（リューー 2026-10-02 の報告）。behavior:"smooth" の遠距離
      // スクロールは途中のレイアウト変化（画像読み込み等）で中断され目標に
      // 届かない＝通知を何度もクリックする羽目になる。絶対位置を計算して
      // 一発で移動し、遅れて伸びる要素（画像/アバター）のために少し待って
      // から位置を再補正する。
      const jumpTo = () => {
        const y =
          el.getBoundingClientRect().top +
          window.scrollY -
          window.innerHeight / 2 +
          el.getBoundingClientRect().height / 2;
        window.scrollTo({ top: Math.max(0, y), behavior: "auto" });
      };
      jumpTo();
      window.setTimeout(jumpTo, 150);
      window.setTimeout(jumpTo, 400);
    };

    // 1) Fast path — the post is already rendered in the loaded feed.
    let el = findEl();
    if (el) {
      revealAndScroll(el);
      return;
    }

    // 1b) 部活・お気に入り・ブックマークで絞り込み中なら、投稿が見える一覧へ
    //     切り替えて読み込みを待つ。絞り込んだ一覧には別の部活の投稿が無く、
    //     下の遡り読み込みも今の絞り込みのままでは見つからない（リュー 2026-10-16
    //     「別の部活から来ている通知をクリックしても何も起きない」）。
    if (rootClub === undefined) {
      try {
        const d = await fetch(`/api/posts/${postId}`, { cache: "no-store" }).then((r) => r.json());
        rootClub = d?.post ? (d.post.club ?? null) : undefined;
      } catch {
        // unknown — fall through to the generic search below
      }
    }
    if (rootClub !== undefined) {
      const targetClub = notifJumpClub(
        clubFilterRef.current,
        rootClub,
        new Set(allClubs().map((c) => c.key)), // 削除済みの部活も含む
        hiddenClubsRef.current,
      );
      if (targetClub !== clubFilterRef.current || favViewRef.current || bmViewRef.current) {
        await selectClub(targetClub); // お気に入り/ブックマークも解除して読み直す
        await new Promise((r) =>
          window.requestAnimationFrame(() => window.requestAnimationFrame(() => r(null)))
        );
        el = findEl();
        if (el) {
          revealAndScroll(el);
          return;
        }
      }
    }

    // 2) Brief wait for a feed reload right after switching nav.
    //    一覧を読み込み中（検索の応答待ちなど）なら終わるまで待つ（最大 8 秒）。待たずに遡ると、
    //    遅れて届いた応答が一覧を丸ごと置き換えて、飛んだ投稿が消える。続きを描いている途中も待つ:
    //    遡って足すたびに描きかけの続きが後回しになり、目的の投稿を通り過ぎて何十ページも読む（2026-12-25）。
    const reloadDeadline = Date.now() + 800;
    const loadingDeadline = Date.now() + 8000;
    while (Date.now() < reloadDeadline || ((feedLoadingRef.current || feedDrawingRef.current) && Date.now() < loadingDeadline)) {
      await new Promise((r) => window.setTimeout(r, 90));
      el = findEl();
      if (el) {
        revealAndScroll(el);
        return;
      }
    }

    // 3) Not rendered — page back in time from the current cursor, appending
    //    each page until the post is fetched, then wait for React to actually
    //    commit the newly appended groups (double rAF = next paint) before we
    //    attempt the scroll. This is the reliable "jump" that works on the
    //    first click even when the post is buried in older history.
    let guard = 0;
    // 検索中は、一覧の末尾の日時が検索結果のもの（0 件なら null）で起点にならない。先頭から遡る。
    let fromTop = !!searchQueryRef.current.trim();
    let cursor = fromTop ? null : feedCursorRef.current;
    while (guard < 80 && (cursor || fromTop)) {
      fromTop = false;
      // 届いていた続きが、いま画面に出たかもしれない（続きは小分けに描くので、カーソルのほうが先に進む）。
      el = findEl();
      if (el) {
        revealAndScroll(el);
        return;
      }
      // 今の部活の絞り込みで遡る（1b で投稿が見える部活に揃えてある）。検索語は
      // 付けない: 検索に一致しない投稿でも見つけて飛べるよう、従来どおり遡る。
      const c = clubFilterRef.current;
      const q = `?limit=${FEED_PAGE}${cursor ? `&before=${encodeURIComponent(cursor)}` : ""}${c ? `&club=${encodeURIComponent(c)}` : ""}`;
      let d: any = null;
      try {
        d = await fetch(`/api/posts${q}`).then((r) => r.json());
      } catch {
        break;
      }
      const posts: FeedPost[] = d?.posts ?? [];
      if (posts.length === 0) break;
      const hit = posts.some((p) => p.id === postId);
      setFeedPosts((prev) => {
        const seen = new Set(prev.map((p) => p.id));
        const merged = [...prev];
        for (const np of posts) if (!seen.has(np.id)) merged.push(np);
        return merged;
      });
      cursor = posts[posts.length - 1].lastActivityAt ?? posts[posts.length - 1].createdAt;
      guard += 1;
      if (hit) {
        // Let React render the appended cards, then scroll to them.
        await new Promise((r) =>
          window.requestAnimationFrame(() => window.requestAnimationFrame(() => r(null)))
        );
        await new Promise((r) => window.setTimeout(r, 80));
        el = findEl();
        if (el) {
          revealAndScroll(el);
          return;
        }
        break;
      }
    }

    // 4) Last resort — open the thread view so the post is always reachable.
    setScrollingPostId(null);
    openThread(postId);
  };

  // Edit post
  const openEdit = (post: FeedPost) => {
    setEditingPost(post);
    setEditText(post.text);
    setEditImages([...post.images]);
    setEditAudio(post.audioUrl ?? null);
    setActionError(null);
  };

  const onEditPickImages = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const usable = Array.from(files).slice(0, Math.max(0, 5 - editImages.length));
    if (usable.length === 0) return;
    const fd = new FormData();
    usable.forEach((f) => fd.append("images", f));
    fetch("/api/upload", { method: "POST", body: fd })
      .then((r) => r.json())
      .then((d) => {
        if (d.urls) setEditImages((prev) => [...prev, ...d.urls]);
        else setActionError(d.error || "アップロード失敗");
      })
      .catch(() => setActionError("アップロードに失敗しました"));
  };

  // Upload a single audio file (at most 100MB) for the edit modal.
  const onEditPickAudio = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const f = files[0];
    if (f.size > 100 * 1024 * 1024) {
      setActionError("音声は100MBまでです");
      return;
    }
    if (!isAudioFile(f)) {
      setActionError("対応形式: MP3 / M4A / WAV / OGG / FLAC");
      return;
    }
    setEditAudioUploading(true);
    setActionError(null);
    const fd = new FormData();
    fd.append("audio", f);
    fetch("/api/upload", { method: "POST", body: fd })
      .then((r) => r.json())
      .then((d) => {
        if (d.audioUrl) setEditAudio(d.audioUrl);
        else setActionError(d.error || "アップロード失敗");
      })
      .catch(() => setActionError("アップロードに失敗しました"))
      .finally(() => setEditAudioUploading(false));
  };

  // Apply a mutation to a post wherever it currently appears — the feed
  // (root cards + their nested inline replies) AND the open thread view
  // (threadPost + threadReplies). Editing/deleting must update every state
  // slice that renders the same post; otherwise a change looks like it "did
  // not apply" until a full page reload (e.g. editing a post from inside a
  // thread view, or editing an inline reply which lives nested in the feed).
  const applyPostChange = (
    postId: number,
    mutate: (p: FeedPost) => FeedPost
  ) => {
    const apply = (p: FeedPost): FeedPost => {
      let next = p.id === postId ? mutate(p) : { ...p };
      if (next.replies?.length) {
        next = { ...next, replies: next.replies.map(apply) };
      }
      return next;
    };
    setFeedPosts((prev) => prev.map(apply));
    setThreadPost((prev) => (prev ? apply(prev) : prev));
    setThreadReplies((prev) => prev.map(apply));
    // ユーザー画面（プロフィール）の投稿リストにも反映する。これを忘れると
    // プロフィール表示中のタグ/部活変更・編集・削除がリロードまで反映されない。
    setProfilePosts((prev) => prev.map(apply));
  };

  // ---- 投票（アンケート）ハンドラ ----
  const handleVotePoll = useCallback(
    (post: FeedPost, optionId: number) => {
      fetch("/api/poll/vote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ postId: post.id, optionId }),
      })
        .then(async (r) => {
          if (!r.ok) {
            const d = await r.json().catch(() => ({}));
            throw new Error(d.error || "投票に失敗しました");
          }
          return r.json();
        })
        .then((d) => {
          if (d.poll) {
            applyPostChange(post.id, (p) => ({ ...p, poll: d.poll }));
            setPollWidget((prev) =>
              prev.map((w) => (w.postId === post.id ? { ...w, poll: d.poll } : w))
            );
          }
        })
        .catch((e) => setActionError((e as Error).message));
    },
    [applyPostChange]
  );

  // ---- 部活動ラベル手動付け替え（投稿者 or admin） ----
  const handleSetClub = useCallback(
    (post: FeedPost, club: string | null) => {
      fetch(`/api/posts/${post.id}/club`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ club }),
      })
        .then(async (r) => {
          if (!r.ok) {
            const d = await r.json().catch(() => ({}));
            throw new Error(d.error || "部活動ラベルの変更に失敗しました");
          }
          return r.json();
        })
        .then((d) => {
          if (d.ok) {
            applyPostChange(post.id, (p) => ({ ...p, club: d.club ?? null, clubManual: true }));
          }
        })
        .catch((e) => setActionError((e as Error).message));
    },
    [applyPostChange]
  );

  const [editPollPost, setEditPollPost] = useState<FeedPost | null>(null);
  const [pollEditDraft, setPollEditDraft] = useState<{
    options: { id: number | null; label: string; votes: number }[];
  } | null>(null);
  const [savingPollEdit, setSavingPollEdit] = useState(false);

  const handleEditPoll = useCallback((post: FeedPost) => {
    setEditPollPost(post);
    setPollEditDraft({
      options: (post.poll?.options ?? []).map((o) => ({
        id: o.id,
        label: o.label,
        votes: o.votes,
      })),
    });
  }, []);

  const submitPollEdit = async () => {
    if (!editPollPost || !pollEditDraft || savingPollEdit) return;
    setSavingPollEdit(true);
    setActionError(null);
    try {
      const r = await fetch(`/api/poll/${editPollPost.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        // 質問は投稿の本文（別の投稿編集で変更）。ここでは回答のみ更新。
        // 空の回答は送らない・前後の空白は落とす（アプリと同じ。サーバは空の回答を 400 にする）。
        body: JSON.stringify({
          options: pollEditDraft.options
            .filter((o) => o.label.trim())
            .map((o) => ({ id: o.id, label: o.label.trim() })),
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || "お題の編集に失敗しました");
      if (d.poll) {
        applyPostChange(editPollPost.id, (p) => ({ ...p, poll: d.poll }));
        setPollWidget((prev) =>
          prev.map((w) => (w.postId === editPollPost.id ? { ...w, poll: d.poll } : w))
        );
      }
      setEditPollPost(null);
      setPollEditDraft(null);
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setSavingPollEdit(false);
    }
  };

  const saveEdit = () => {
    if (!editingPost || savingEdit) return;
    setSavingEdit(true);
    setActionError(null);
    const editId = editingPost.id;
    const newText = editText.trim();
    const newImages = editImages;
    const newAudio = editAudio;
    fetch(`/api/posts/${editId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: newText, images: newImages, audioUrl: newAudio }),
    })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "更新失敗");
        setEditingPost(null);
        // Update the post in-place everywhere it's rendered (feed + thread)
        // without a full reload.
        applyPostChange(editId, (p) => ({
          ...p,
          text: newText,
          images: newImages,
          audioUrl: newAudio,
        }));
      })
      .catch((err) => setActionError(err.message))
      .finally(() => setSavingEdit(false));
  };

  // Delete post
  const confirmDelete = () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setActionError(null);
    const deletedId = deleteTarget.id;
    fetch(`/api/posts/${deletedId}`, { method: "DELETE" })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || "削除失敗");
        setDeleteTarget(null);
        // Remove the post from every state slice (feed root + nested replies,
        // and the open thread view) without a full reload.
        if (threadPostRef.current?.id === deletedId) threadLoad.cancel(); // 消した投稿を、遅れて届いた中身で出し直さない
        setFeedPosts((prev) =>
          prev
            .filter((p) => p.id !== deletedId)
            .map((p) => ({
              ...p,
              replies: (p.replies ?? []).filter((rp) => rp.id !== deletedId),
            }))
        );
        setThreadReplies((prev) => prev.filter((rp) => rp.id !== deletedId));
        setThreadPost((prev) => {
          if (!prev) return prev;
          if (prev.id === deletedId) return null;
          return {
            ...prev,
            replies: (prev.replies ?? []).filter((rp) => rp.id !== deletedId),
          };
        });
      })
      .catch((err) => setActionError(err.message))
      .finally(() => setDeleting(false));
  };

  // Close full-screen lightbox with Escape; arrow keys switch images
  useEffect(() => {
    if (!previewImage) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPreviewImage(null);
      else if (e.key === "ArrowLeft") navigatePreview(-1);
      else if (e.key === "ArrowRight") navigatePreview(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewImage, navigatePreview]);

  // Wire the singleton keydown handler to the current render's action closures
  // (plain fns are recreated every render; never read a stale one).
  kbdRef.current = {
    openThread,
    openThreadReply,
    closeThread,
    openComposer: () => setComposerOpen(true),
    hasThread: !!threadPost,
  };

  // X-style keyboard navigation (like X / Twitter):
  //   j / ↓ ... next card,  k / ↑ ... previous card (wraps)
  //   Enter ... open the focused thread,  Esc ... close thread / clear focus
  //   Space ... scroll the focused card into view,  r ... reply
  //   c ... open the new-post composer,  G ... scroll to bottom
  // Skipped on touch devices and while typing in an input.
  useEffect(() => {
    if ("ontouchstart" in window) return;
    const isEditable = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      if (!el) return false;
      if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
      return !!el.closest?.("input, textarea, select, [contenteditable=true]");
    };
    // Only cards in the center column (excludes sidebar/navbar pinned cards),
    // and only ones that are actually painted. Used by ensureShow/focusAfterExpand
    // to decide whether a card needs its folded section expanded before the focus
    // ring is applied — otherwise the ring lands on a hidden card (display:none,
    // or a reply inside a CLOSED <Collapse>) and visually "disappears".
    // NOTE: mainCards() deliberately does NOT use this — see its comment below.
    const isVisibleCard = (el: HTMLElement) => {
      if (el.offsetParent === null) return false; // display:none somewhere up the chain
      let n: HTMLElement | null = el;
      while (n && n !== document.body) {
        const cs = getComputedStyle(n);
        if (/hidden|clip|auto|scroll/.test(cs.overflow) && n.clientHeight === 0) return false;
        n = n.parentElement;
      }
      return true;
    };
    const mainCards = () => {
      const main = document.querySelector<HTMLElement>('[data-cx="main"]');
      if (!main) return [];
      // All posts in DOM order — INCLUDING replies hidden inside a CLOSED
      // <Collapse>. We keep them in the traversal (rather than skipping them)
      // so J/K can land on every single comment: reaching a folded one
      // auto-expands its section (see ensureShow below).
      //
      // ⚠️ この「折りたたまれた返信も含める」性質は N/P の位置同期の前提でもある。
      // moveParent はこのリスト（allIds）を基準に「カーソルがどの親の間に
      // あるか」を解決するため、ここで折りたたみ返信を除外すると位置解決が
      // ずれる。isVisibleCard でフィルタしてはいけない。
      return Array.from(main.querySelectorAll<HTMLElement>("[data-kbd-id]"))
        .map((el) => Number(el.dataset.kbdId));
    };
    // If `id` sits inside a folded comment section, click that section's toggle
    // to expand it. The fold/toggle are identified by React-rendered data-*
    // attributes (data-fold / data-open / data-kbd-toggle on the <Collapse> and
    // its "N件のコメントを表示" button) — no DOM sniffing on Mantine internals or
    // copy text, so it survives layout/copy changes. Returns true if it clicked.
    const ensureShow = (id: number): boolean => {
      const main = document.querySelector<HTMLElement>('[data-cx="main"]');
      if (!main) return false;
      const el = main.querySelector<HTMLElement>(`[data-kbd-id="${id}"]`);
      if (!el || isVisibleCard(el)) return false; // already painted
      const fold = el.closest<HTMLElement>("[data-fold]");
      if (!fold) return false;
      // data-open mirrors React state; only genuinely closed sections are opened.
      if (fold.getAttribute("data-open") !== "false") return false;
      const fid = fold.getAttribute("data-fold");
      const toggle = main.querySelector<HTMLElement>(`[data-kbd-toggle][data-fold="${fid}"]`);
      if (toggle) {
        toggle.click();
        return true;
      }
      return false;
    };
    // A Mantine <Collapse> animates open over ~400ms, so scrolling immediately
    // after ensureShow would land the ring on a moving target. Poll the card's
    // vertical position until two consecutive reads agree (animation settled),
    // then place the ring. A hard fallback guarantees the ring always appears.
    const focusAfterExpand = (id: number) => {
      let lastY: number | null = null;
      let stable = 0;
      const iv = window.setInterval(() => {
        const m = document.querySelector<HTMLElement>('[data-cx="main"]');
        const c = m?.querySelector<HTMLElement>(`[data-kbd-id="${id}"]`);
        if (!c || !isVisibleCard(c)) {
          lastY = null;
          stable = 0;
          return;
        }
        const y = c.getBoundingClientRect().top;
        if (lastY !== null && Math.abs(y - lastY) < 1) stable++;
        else stable = 0;
        lastY = y;
        if (stable >= 2) {
          window.clearInterval(iv);
          setRing(id);
        }
      }, 50);
      window.setTimeout(() => {
        window.clearInterval(iv);
        setRing(id);
      }, 1200);
    };
    // Vertical space reserved at the top of the scrollport by STICKY/FIXED
    // elements the focused card must clear when scrolled to block:"start".
    // Header is fixed at 56px; on the home feed a sticky tab bar (data-cx
    // "navtabs") also overlays just below it. Measure the tab's live bottom
    // edge so this tracks whatever the tab height is — immune to later
    // layout tweaks. Falls back to the header + gap when no tab is shown.
    // The +8 accounts for the focus ring: outline(3px) + outlineOffset(2px)
    // protrude ~5px above the card's border box, so keeping the card 8px
    // below the sticky stack keeps the whole ring visible (UX review 2026-08).
    const focusOffsetTop = () => {
      // Height-based, NOT a scroll-position snapshot: header height (from the
      // CSS var the sticky tab itself sticks under) + tab height + ring buffer.
      // Independent of where the page is scrolled, and follows any header/tab
      // height changes in future layout work (QA robustness review 2026-08).
      //
      // ★ tochi 2026-09-27「PCで閲覧中でjkのショートカットで投稿をジャンプできる
      //   のは便利ですが、上部に部活のタブリンクを追加した影響で投稿と、タブが
      //   少し重なってしまうみたいです」
      //
      //   原因: ここは `navtabs`（タイムライン/チャットのタブバー）の高さしか
      //   測っていなかった。しかしその直下には **`clubbars`（部活チップの帯）が
      //   もう1本 sticky で貼られている**。実測の積み上げは
      //     56px（ヘッダ）→ 116px（タブバー下端）→ 部活バー
      //   なので、部活バーの高さぶんだけ足りず、ジャンプした投稿が
      //   **部活バーの下に潜り込む**。
      //
      //   ★ 片方だけ直すと片方だけ壊れる。sticky で重なる帯は**全部**足す。
      //     将来また帯が増えたら、ここに足すのではなく
      //     `[data-cx="stickystack"]` のような共通の目印を付けて一括で測る形に
      //     すること（今は2本なので個別に足す）。
      const headerH =
        parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue(
            "--app-shell-header-height"
          )
        ) || 56;
      // ★ 高さを足し算してはいけない。実測（1440px）:
      //     ヘッダ 56 / タブバー 56→116（高さ60）/ 部活バー 132→165（高さ34）
      //   タブバーと部活バーの間に **16px の隙間**があり、`offsetHeight` の
      //   合計（56+60+34=150）は実際の下端 165px に 15px 足りない。
      //
      // ★★ さらに `getBoundingClientRect()` も使ってはいけない。
      //   実測で踏んだ: 1回目のジャンプは 174px で正しいのに、2回目以降は
      //   158px に縮んだ。理由は**スクロール位置で sticky の位置が変わる**ため:
      //     スクロール前: 部活バー 132→165（まだ貼り付いていない）
      //     スクロール後: 部活バー 116→150（top に張り付いた）
      //   rect は「今の見た目」なので、スクロール量で答えが変わる。
      //
      //   正しいのは **sticky の `top` が示す最終位置**。これは CSS で決まって
      //   いてスクロールに依らない。`top` を読んで、帯の高さを足す。
      //   `top` は `calc(...)` で計算値が返るので px に解決される。
      // ★ 帯の「休んでいる位置」と「貼り付いた位置」が一致していることが前提。
      //   一致していないと、どちらの測り方でも片方の状態で潜り込む
      //   （実測: 16px の隙間があり、rect は 174→158 とスクロールで変わった）。
      //   部活バー側で `marginTop: -16` を入れて隙間を消してあるので、
      //   ここは sticky の `top` + 高さで一意に決まる。
      // ★ The tab bar and club bar are no longer sticky (drikin 2026-09-27:
      //   「いっそこれらもスクロールアウトして良い」), so they do NOT occupy
      //   space at the top once the page is scrolled — only the header does,
      //   and only while it is visible.
      //
      //   The old code added their sticky `top` + height unconditionally, which
      //   would now push the focused card far too low. Measure what is actually
      //   pinned at the top instead: the header, and only if it is showing.
      // ★ Always reserve the header's height, even while it is auto-hidden.
      //
      //   Measured (2026-09-27): jumping while the header was hidden gave
      //   scrollMarginTop=8, so the card landed at top=8 — and then the header
      //   came back on the next scroll and covered it (cardTop=8,
      //   headerBottom=56, overlap=48). The header is only *translated* away,
      //   not removed: it returns the moment the user scrolls up, which a jump
      //   does. Reserving its height unconditionally is the only stable answer.
      let bottom = headerH;
      // Any element that is still sticky (none today, but keep this honest if
      // one is added back) contributes its pinned bottom edge.
      for (const el of [
        document.querySelector<HTMLElement>('[data-cx="navtabs"]'),
        document.querySelector<HTMLElement>('[data-cx="clubbars"]'),
      ]) {
        if (!el) continue;
        const cs = getComputedStyle(el);
        if (cs.position !== "sticky") continue;
        const top = parseFloat(cs.top);
        if (!Number.isFinite(top)) continue;
        const b = top + el.offsetHeight;
        if (b > bottom) bottom = b;
      }
      return Math.ceil(bottom) + 8;
    };
    const setRing = (id: number | null) => {
      document.querySelectorAll<HTMLElement>(".kbd-focus").forEach((el) => {
        el.classList.remove("kbd-focus");
        el.style.outline = "";
        el.style.outlineOffset = "";
        el.style.scrollMarginTop = "";
      });
      if (id == null) return;
      const el = document
        .querySelector<HTMLElement>('[data-cx="main"]')
        ?.querySelector<HTMLElement>(`[data-kbd-id="${id}"]`);
      if (el) {
        el.classList.add("kbd-focus");
        el.style.outline = "3px solid var(--mantine-color-green-6, #2f9e44)";
        el.style.outlineOffset = "2px";
        // Clear the fixed header AND the sticky tab bar so the focused card
        // lands fully visible below both, never hidden underneath them.
        el.style.scrollMarginTop = focusOffsetTop() + "px";
        requestAnimationFrame(() => el.scrollIntoView({ block: "start" }));
      }
    };
    const move = (dir: 1 | -1) => {
      const ids = mainCards();
      if (!ids.length) return;
      // 次のID計算は純粋関数 computeNextKbdId に委譲（回帰テストで保護）。
      const next = computeNextKbdId(ids, kbdCursorId, dir);
      if (next == null) return;
      setKbdCursorId(next);
      // J/K iterates EVERY comment: if the target sits in a folded section,
      // auto-expand it and wait for the animation to settle before scrolling.
      if (ensureShow(next)) focusAfterExpand(next);
      else setRing(next);
    };
    // N/P jump between PARENT (root) cards only, skipping inline replies.
    // "親" = the root post a group belongs to, so we traverse just the cards
    // tagged data-kbd-parent (roots) in DOM order. Same clamp/no-wrap rule as
    // J/K, and a fresh cursor (no selection) always starts at the first root.
    //
    // ⚠️ 位置同期（2026-09-15）: J/K と N/P は同じカーソルを共有する。J/K で
    // コメント上にいるときに N を押しても TOP に戻らないよう、**全カードの
    // DOM 順リスト（allIds）を位置解決の基準として渡す**。フィードは
    // last_activity DESC 順なので DOM 順 ≠ ID 順であり、ID の大小では
    // 「カーソルがどの親の間にあるか」を正しく判定できない。
    const moveParent = (dir: 1 | -1) => {
      const main = document.querySelector<HTMLElement>('[data-cx="main"]');
      if (!main) return;
      // ⚠️ allIds は mainCards() を再利用する（セレクタを二重定義しない）。
      // ここで独自に querySelectorAll すると、将来 mainCards() のスコープが
      // 変わったときに N/P だけ古い意味のままになり、J/K と食い違う
      // — まさに今回直したのと同じ種類のバグになる。
      const allIds = mainCards();
      const parents = Array.from(
        main.querySelectorAll<HTMLElement>("[data-kbd-id][data-kbd-parent]")
      ).map((el) => Number(el.dataset.kbdId));
      if (!parents.length) return;
      // 次のID計算は純粋関数 computeNextKbdId に委譲（回帰テストで保護）。
      const next = computeNextKbdId(parents, kbdCursorId, dir, allIds);
      if (next == null) return;
      setKbdCursorId(next);
      if (ensureShow(next)) focusAfterExpand(next);
      else setRing(next);
    };
    // Shift+Option+↑↓ = 部活間移動（tochi 2026-10-07 フィードバック）。
    // 左サイドバー「部活」と同じ順（すべて → 部活各種（activity順・非表示スキップ）
    // → 未設定（未設定も隠せるので hidden は同様に適用））を移動し selectClub で
    // 切替える。selectClub が負荷（URL 同期 + loadFeed）を一括処理するので、
    // ここは順序解決だけを担う。
    const clubNavKeys = (): (string | null)[] => {
      const hidden = hiddenClubsRef.current;
      return [
        null,
        ...orderedClubKeys.filter((k) => !hidden.has(k)),
        ...(hidden.has(CLUB_UNSET) ? [] : [CLUB_UNSET as string]),
      ];
    };
    const moveClub = (dir: 1 | -1) => {
      const keys = clubNavKeys();
      const i = keys.indexOf(clubFilterRef.current);
      // 現在が一覧に無い（非表示部活など）→ 方向に応じた端から開始。
      const from = i < 0 ? (dir === 1 ? -1 : keys.length) : i;
      // 端でクランプ（ラップしない、J/K と同一規則）。
      const j = dir === 1 ? Math.min(from + 1, keys.length - 1) : Math.max(from - 1, 0);
      if (j === from) return;
      selectClub(keys[j]);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey) return;
      // Shift+Option+↑↓ はここで先に処理する（altKey 全排除より前へ）。
      // ただし入力欄内では macOS のテキスト選択拡張（Shift+Option+Arrow）を
      // 潰さないため editable ガードを先に通す。
      if (e.shiftKey && e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        if (isEditable(e.target)) return;
        e.preventDefault();
        moveClub(e.key === "ArrowDown" ? 1 : -1);
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditable(e.target)) return;
      switch (e.key) {
        case "j": case "J": case "ArrowDown": e.preventDefault(); move(1); break;
        case "k": case "K": case "ArrowUp": e.preventDefault(); move(-1); break;
        // N/P = jump to the next/previous PARENT (root) card, skipping replies.
        case "n": case "N": e.preventDefault(); moveParent(1); break;
        case "p": case "P": e.preventDefault(); moveParent(-1); break;
        case "Enter":
          if (kbdCursorId != null && kbdRef.current) kbdRef.current.openThread(kbdCursorId);
          break;
        case "Escape":
          if (!kbdRef.current) break;
          if (kbdRef.current.hasThread) kbdRef.current.closeThread();
          else if (kbdCursorId != null) { setKbdCursorId(null); setRing(null); }
          break;
        case " ":
          if (kbdCursorId != null) {
            e.preventDefault();
            document
              .querySelector<HTMLElement>('[data-cx="main"]')
              ?.querySelector<HTMLElement>(`[data-kbd-id="${kbdCursorId}"]`)
              ?.scrollIntoView({ block: "center", behavior: "smooth" });
          }
          break;
        case "r": if (kbdCursorId != null && kbdRef.current) kbdRef.current.openThreadReply(kbdCursorId); break;
        case "R": window.location.reload(); break; // Shift+r = hard reload
        case "c": case "C": if (kbdRef.current) kbdRef.current.openComposer(); break;
        case "G": window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" }); break;
        // T = return to the very top of the timeline (and clear keyboard focus)
        case "t": case "T":
          setKbdCursorId(null);
          setRing(null);
          window.scrollTo({ top: 0, behavior: "smooth" });
          break;
        // E = expand every folded comment section. Folded <Collapse>s carry
        // data-fold + data-open="false"; their toggles carry a matching
        // data-kbd-toggle + data-fold. React-driven — no DOM sniffing on
        // Mantine internals or copy text.
        case "e": case "E": {
          const main = document.querySelector<HTMLElement>('[data-cx="main"]');
          if (!main) break;
          const closed = Array.from(
            main.querySelectorAll<HTMLElement>('[data-fold][data-open="false"]')
          );
          const seen = new Set<string>();
          for (const fold of closed) {
            const fid = fold.getAttribute("data-fold");
            if (fid == null || seen.has(fid)) continue;
            seen.add(fid);
            main
              .querySelector<HTMLElement>(`[data-kbd-toggle][data-fold="${fid}"]`)
              ?.click();
          }
          break;
        }
        default: break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  // 部活ナビの現在値は ref 経由で読むため effect 依存に不要（クラブ一覧が
  // 更新されても最新値を毎回 clubNavKeys() が再構築する）。
  }, [kbdCursorId, orderedClubKeys, selectClub]);

  // Tab bar (タイムライン / チャット) is only rendered on the home feed root.
  const showNavTabs =
    activeNav === "feed" && !threadPost && !searchActive && !profileUserId;
  // The chat view itself is NOT gated on showNavTabs. Gating it there meant that
  // opening a thread / search / profile while the chat tab was selected hid the
  // chat body while the tab still read "チャット" — and because re-tapping an
  // already-selected SegmentedControl does not fire onChange, the user could not
  // recover without a reload. `chatView` alone decides what the main column shows;
  // navigating away (thread/search/profile) renders its own view on top of it.
  const showChatView = chatView;
  // ✉️ DM を中央に開いているか（lib/dm-client.ts の状態。チャットと同じ場所に出す）
  const dmSnap = useDm();
  const dmCenter = dmSnap.status === "enabled" && dmSnap.open;
  // 中央の DM も、新しいデザインのスマホでは下のタブの上で終える（チャットの入力欄と同じ測り方）。
  useEffect(() => {
    if (!dmCenter || !uiB) return;
    const vv = window.visualViewport;
    const apply = () => {
      const c = document.querySelector<HTMLElement>('[data-cx="main"] [data-cx="dm-main"]');
      const tabs = document.querySelector<HTMLElement>('[data-cx="ui-b-tabs"]');
      if (!c || !tabs || getComputedStyle(tabs).display === "none") {
        if (c) c.style.height = "";
        return;
      }
      const top = c.getBoundingClientRect().top;
      c.style.height = Math.max(240, (vv ? vv.height : window.innerHeight) - top - tabs.getBoundingClientRect().height) + "px";
    };
    const r = requestAnimationFrame(apply);
    const settle = window.setTimeout(apply, 260);
    vv?.addEventListener("resize", apply);
    window.addEventListener("resize", apply);
    return () => {
      cancelAnimationFrame(r);
      window.clearTimeout(settle);
      vv?.removeEventListener("resize", apply);
      window.removeEventListener("resize", apply);
    };
  }, [dmCenter, uiB, kbOpen]);
  // 上のタブ（スマホ）と左サイドバーの行（2026-11-08 オーナー「タブの機能を左サイドバーのタイムラインの下に並べた方が使いやすそう」）で同じ切り替え。
  const feedTab = dmCenter ? "dm" : chatView ? "chat" : bmView ? "bm" : favView ? "fav" : "timeline";
  const switchFeedTab = (v: string) => {
    // ✉️ DM はチャットと同じく中央に出す（ほかのタブを押したら閉じる）
    if (v === "dm") { closeGroup(); openDmList(); return; }
    if (dmCenter) { closeGroup(); closeDm(); }
    const toChat = v === "chat";
    chatViewRef.current = toChat;
    setChatView(toChat);
    if (toChat) {
      // ☆・🔖 のままのフィードを残さない: チャットから「タイムライン」に戻ったとき、☆・🔖 の中身が
      // 出ていた（2026-11-08 オーナー「タイムライン→ブックマーク→チャット→タイムラインでブックマークの内容」）。
      const wasFiltered = favViewRef.current || bmViewRef.current;
      favViewRef.current = false; setFavView(false); bmViewRef.current = false; setBmView(false);
      if (wasFiltered) loadFeed();
      loadChat(true); setChatMention(null); return;
    }
    setChatMention(null);
    const toFav = v === "fav";
    const toBm = v === "bm";
    if (toFav !== favViewRef.current || toBm !== bmViewRef.current) {
      favViewRef.current = toFav;
      setFavView(toFav);
      bmViewRef.current = toBm;
      setBmView(toBm);
      loadFeed();
    }
  };
  // 左サイドバーの行から: スレッド・検索・プロフィール・ドリニュースを開いていても、ホームに戻ってから切り替える。
  const selectFeedTab = (v: string) => {
    setNavOpened(false);
    if (v === "timeline") { goHome(); return; }
    setProfileUserId(null);
    setAsideOpened(false);
    leaveThread();
    setInlineReplyFor(null);
    if (searchQuery) setSearchQuery("");
    if (window.location.hash.startsWith("#/post/") || window.location.hash.startsWith("#/user/")) {
      try {
        window.history.replaceState(null, "", window.location.pathname + clubQueryString());
      } catch {
        // ignore
      }
    }
    setActiveNav("feed");
    switchFeedTab(v);
    window.scrollTo({ top: 0 });
  };
  const feedTabRows: { value: string; label: string; icon: string; right?: ReactNode }[] = [
    { value: "fav", label: "お気に入り", icon: "☆", right: favoriteIds.size > 0 ? <NavCount n={favoriteIds.size} /> : undefined },
    { value: "bm", label: "ブックマーク", icon: "🔖", right: bookmarkIds.size > 0 ? <NavCount n={bookmarkIds.size} /> : undefined },
    ...(macApp
      ? []
      : [
          {
            value: "chat",
            label: "チャット",
            icon: "💬",
            right: (
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                {onlineMembers.length > 0 && <NavCount n={onlineMembers.length} suffix="人在線" />}
                {chatUnread > 0 && <NavUnread n={chatUnread} />}
              </span>
            ),
          },
        ]),
    ...(dmEnabled ? [{ value: "dm", label: "DM", icon: "✉️", right: <DmNavUnread /> }] : []),
  ];
  const features = useFeatures(featureTabs && !!auth);
  // 左の列の既定の並び（並べ替え・表示切り替えの元）。機能（🏠☗🎮🍻📺）は DM の下、使える人にだけ。
  const navDefaultKeys = [
    "feed",
    "neta",
    "script",
    ...feedTabRows.map((t) => t.value),
    ...features.available,
    ...NAV_ITEMS.filter((i) => i.key !== "feed").map((i) => i.key),
  ];
  const navLabels: Record<string, string> = { feed: "タイムライン", neta: "ネタ帳", script: "台本", ...FEATURE_LABELS };
  for (const t of feedTabRows) navLabels[t.value] = t.label;
  // 新しいデザインのスマホの下のタブ（試作 B、2026-12-20 オーナー「どんどん進めて」）。
  // 並べ替えをした人はその並びの先頭 4 つ、していない人はスマホでよく使う 4 つ。5 つ目の「一覧」で左の列を開く。
  const tabKeys = (() => {
    const shown = visibleNavKeys(navDefaultKeys, navLayout);
    if (navLayout.order.length > 0) {
      const first = shown.slice(0, 4);
      // タイムラインはいつも入れる（並べ替えで 5 番目以降にしていても、戻る道がなくならないように）
      return first.includes("feed") ? first : ["feed", ...first.slice(0, 3)];
    }
    return ["feed", "chat", "dm", "neta", ...shown].filter((k, i, a) => shown.includes(k) && a.indexOf(k) === i).slice(0, 4);
  })();
  const navIsOn = (k: string) =>
    k === "feed"
      ? activeNav === "feed" && feedTab === "timeline" && !profileUserId
      : feedTabRows.some((t) => t.value === k)
        ? activeNav === "feed" && feedTab === k
        : activeNav === k;
  // 左の列の項目と同じ動き（タイムライン・☆🔖チャットDM・ネタ帳などの画面）。
  const navActivate = (k: string) => {
    setNavOpened(false);
    setAsideOpened(false);
    setProfileUserId(null);
    if (k === "feed") {
      goHome();
      return;
    }
    if (feedTabRows.some((t) => t.value === k)) {
      selectFeedTab(k);
      return;
    }
    setActiveNav(k);
  };
  // 機能のページと各機能の store をそろえる（外から開いたらそのページへ、ページの中で閉じたらタイムラインへ）。
  useFeatureNav(featureTabs, activeNav, (k) => navActivate(k), () => navActivate("feed"));
  for (const i of NAV_ITEMS) navLabels[i.key] ??= i.label;
  // 新しいデザインの上の帯に出す、いまの画面の名前（見出しはタイトルだけ）。
  const viewTitle = profileUserId
    ? "プロフィール"
    : activeNav === "feed"
      ? feedTab === "timeline"
        ? clubFilter === null
          ? "タイムライン"
          : clubFilter === CLUB_UNSET
            ? "未設定"
            : (clubLabel(clubFilter) ?? "タイムライン")
        : (navLabels[feedTab] ?? "タイムライン")
      : (navLabels[activeNav] ?? "B-guru");
  useEffect(() => {
    if (!macApp || !chatView) return;
    chatViewRef.current = false;
    setChatView(false);
    askMacApp({ type: "openChat" });
  }, [macApp, chatView]);

  // Mobile swipe-to-switch-tabs: gate + gesture. Only on the home feed root
  // with the tab bar visible, and never while the image lightbox is open.
  const swipeGateRef = useRef(false);
  swipeGateRef.current = showNavTabs && !previewImage && !macApp; // Mac アプリの中ではチャットへ流さない
  useEffect(() => {
    if (typeof window === "undefined") return;
    // Horizontal swipe to switch タイムライン ⇄ チャット.
    // Touch path uses touch events (touchstart/touchend/touchcancel) — reliable on
    // iOS Safari, where the browser can fire pointercancel instead of pointerup and
    // swallow the gesture. Desktop uses the pointer (mouse/pen) path. It never fires
    // when the gesture starts inside an input/textarea.
    const isEditable = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      return !!el && !!el.closest && !!el.closest("input,textarea,[contenteditable='true']");
    };
    // A horizontally scrollable strip (the mobile club bar) owns horizontal
    // drags inside it. Without this the club bar's own scroll gesture was read
    // as a tab swipe and switched to チャット instead of scrolling the chips
    // (drikin 2026-09-25: 「チャット切り替えのスワイプと誤動作しやすい」).
    // Walk up from the touch target: the gesture may start on a chip, whose
    // scrollable ancestor is the bar itself.
    const inHScrollable = (t: EventTarget | null) => {
      let el = t as HTMLElement | null;
      while (el && el !== document.body) {
        if (el.scrollWidth > el.clientWidth + 4) {
          const ox = getComputedStyle(el).overflowX;
          if (ox === "auto" || ox === "scroll") return true;
        }
        el = el.parentElement;
      }
      return false;
    };
    // The gesture must also START in the tab strip's own band. The swipe is a
    // shortcut for the tab bar, so restricting it to the top of the page keeps
    // it from firing on a horizontal drag anywhere in the feed (image carousels,
    // code blocks, long links). The band is generous — the tab bar plus the club
    // bar below it — so the gesture still feels available.
    const SWIPE_BAND_PX = 200;
    const inSwipeBand = (y: number) => y <= SWIPE_BAND_PX;
    const act = (dx: number) => {
      if (dx < 0 && !chatViewRef.current) openChat();
      else if (dx > 0 && chatViewRef.current) closeChat();
    };
    // ---- touch path (smartphones / tablets) ----
    let tsx = 0, tsy = 0, tst = 0, tactive = false;
    // Why a swipe was ignored, for on-device diagnosis. The headless E2E guard
    // synthesises Touch events, which does NOT reproduce real iOS Safari — the
    // guard stayed green while drikin reported the swipe dead on his phone
    // (2026-09-25). Record the decision inputs so the next real swipe can be
    // read back from the console instead of guessed at.
    const dbg = (why: string, extra?: Record<string, unknown>) => {
      (window as unknown as { __swipeDbg?: unknown[] }).__swipeDbg = [
        ...(((window as unknown as { __swipeDbg?: unknown[] }).__swipeDbg) ?? []).slice(-19),
        { why, ...extra, at: Date.now() },
      ];
    };
    const onTouchStart = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) {
        dbg("no-touch");
        tactive = false;
        return;
      }
      if (isEditable(e.target)) {
        dbg("editable");
        tactive = false;
        return;
      }
      if (inHScrollable(e.target)) {
        dbg("h-scrollable", { y: Math.round(t.clientY) });
        tactive = false;
        return;
      }
      if (!inSwipeBand(t.clientY)) {
        dbg("out-of-band", { y: Math.round(t.clientY), band: SWIPE_BAND_PX });
        tactive = false;
        return;
      }
      tsx = t.clientX; tsy = t.clientY; tst = Date.now(); tactive = true;
      dbg("armed", { x: Math.round(tsx), y: Math.round(tsy) });
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (!tactive) return;
      tactive = false;
      if (!swipeGateRef.current) {
        dbg("gate-closed");
        return;
      }
      const t = e.changedTouches[0];
      if (!t) return;
      const dx = t.clientX - tsx, dy = t.clientY - tsy;
      if (Math.abs(dx) < 70 || Math.abs(dx) <= Math.abs(dy)) {
        dbg("too-small", { dx: Math.round(dx), dy: Math.round(dy) });
        return;
      }
      if (Date.now() - tst > 800) {
        dbg("too-slow", { ms: Date.now() - tst });
        return;
      }
      dbg("fired", { dx: Math.round(dx) });
      act(dx);
    };
    // ---- pointer path (desktop mouse / pen) ----
    let sx = 0, sy = 0, st = 0, active = false;
    const onPtrStart = (e: PointerEvent) => {
      if (e.pointerType === "touch") return; // touch is handled by the touch path
      if (isEditable(e.target) || inHScrollable(e.target) || !inSwipeBand(e.clientY)) {
        active = false;
        return;
      }
      sx = e.clientX; sy = e.clientY; st = Date.now(); active = true;
    };
    const onPtrEnd = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      if (!active) return;
      active = false;
      if (!swipeGateRef.current) return;
      const dx = e.clientX - sx, dy = e.clientY - sy;
      if (Math.abs(dx) < 70 || Math.abs(dx) <= Math.abs(dy)) return;
      if (Date.now() - st > 800) return;
      act(dx);
    };
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchEnd, { passive: true });
    window.addEventListener("pointerdown", onPtrStart);
    window.addEventListener("pointerup", onPtrEnd);
    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
      window.removeEventListener("pointerdown", onPtrStart);
      window.removeEventListener("pointerup", onPtrEnd);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- Header auto-hide on scroll ----
  //
  // drikin 2026-09-27: 「スクロール時にトップのヘッダーが隠せて、よりスマートに
  // なります」— the point of the edge swipe is that the header no longer has to
  // stay pinned just to host the menu buttons.
  //
  // ★ Rules that keep this from feeling twitchy:
  //   - Only hide after a real downward scroll (>= 80px), not on a 2px jitter.
  //   - Show again as soon as the user scrolls up by >= 8px (asymmetric on
  //     purpose: hiding should be deliberate, revealing should be instant).
  //   - Always show at the very top (scrollY <= 8) so the page never starts
  //     with the header missing.
  //   - Never hide while a drawer is open — the header hosts the buttons that
  //     close them, and hiding it would strand the user.
  //   - rAF-throttled: the scroll handler runs on every frame otherwise.
  useEffect(() => {
    if (typeof window === "undefined") return;
    let lastY = window.scrollY;
    let ticking = false;
    const HIDE_AFTER = 80;
    const SHOW_AFTER = 8;
    const update = () => {
      ticking = false;
      const y = window.scrollY;
      const dy = y - lastY;
      if (y <= 8) {
        setHeaderHidden(false);
      } else if (navOpenedRef.current || asideOpenedRef.current) {
        setHeaderHidden(false);
      } else if (dy > 0 && y > HIDE_AFTER) {
        setHeaderHidden(true);
      } else if (dy < -SHOW_AFTER) {
        setHeaderHidden(false);
      }
      lastY = y;
    };
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(update);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // ---- Edge swipe: drag in from either edge to open that side's drawer ----
  //
  // drikin 2026-09-27: 「スマホにおいてサイドバーが出てない時に、左からのスワイプや
  // 右からのスワイプでサイドバーを出せるようにできませんかね？それができると、
  // スクロール時にトップのヘッダーが隠せて、よりスマートになります。」
  // → 左右どちらも実装する（drikin 2026-09-27「左右サイドバーどっちも同時に実装して」）。
  //
  // ★★ The hard part is the browser's OWN edge gesture, not our code.
  //
  //   iOS Safari and iOS Chrome both ship a native "swipe from the edge to go
  //   back/forward" gesture. If we do not claim the touch, the browser wins and
  //   the user navigates away instead of opening the drawer. This is almost
  //   certainly why the previous attempt failed.
  //
  //   What actually works (verified against the reported behaviour, not guessed):
  //     - `touchstart` with `{ passive: false }` and `preventDefault()` when the
  //       touch starts inside the edge band. Safari defaults `touchstart` to
  //       `passive: true`, so the option MUST be explicit or preventDefault is
  //       silently ignored.
  //     - This is reported to work on iOS Safari AND iOS Chrome.
  //     - It does NOT work on Android Chrome: the back gesture there is handled
  //       by the OS (system navigation), below the page. No JS can cancel it.
  //       So on Android the edge band must stay narrow enough that the OS
  //       gesture does not trigger first — hence EDGE_PX is small (20px) and we
  //       only claim the gesture once it is clearly horizontal.
  //
  //   ★ We listen on `document` in the CAPTURE phase so we see the touch before
  //     the page's own handlers, and we `preventDefault()` on `touchmove` too
  //     (once the drag is clearly horizontal) to stop the page from scrolling
  //     under the finger.
  //
  // ★ Coexistence with the tab swipe above:
  //   The tab swipe needs the touch to START in the top 200px band and |dx|>=70.
  //   This gesture needs the touch to start within 20px of an edge and |dx|>=40.
  //   They overlap only in the top corners (20x200px). There the edge gesture
  //   wins because it is registered in the capture phase and claims the touch
  //   first. Everywhere else they are disjoint.
  //
  // ★ Never fires while a drawer is already open (the drawer's own overlay
  //   handles closing), inside an input, or inside a horizontally scrollable
  //   strip (the club bar).
  const EDGE_PX = 20;      // how close to an edge the touch must start
  const EDGE_MIN_DX = 40;  // how far it must travel inward to count
  const EDGE_MAX_DY = 60;  // vertical drift allowed before we call it a scroll
  useEffect(() => {
    if (typeof window === "undefined") return;
    const isEditable = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      return !!el && !!el.closest && !!el.closest("input,textarea,[contenteditable='true']");
    };
    const inHScrollable = (t: EventTarget | null) => {
      let el = t as HTMLElement | null;
      while (el && el !== document.body) {
        if (el.scrollWidth > el.clientWidth + 4) {
          const ox = getComputedStyle(el).overflowX;
          if (ox === "auto" || ox === "scroll") return true;
        }
        el = el.parentElement;
      }
      return false;
    };
    // Which edge did this touch start on? -1 = left, +1 = right, 0 = neither.
    const edgeOf = (x: number) => {
      if (x <= EDGE_PX) return -1;
      if (x >= window.innerWidth - EDGE_PX) return 1;
      return 0;
    };
    let sx = 0, sy = 0, side = 0, armed = false, claimed = false;
    const onStart = (e: TouchEvent) => {
      armed = false;
      claimed = false;
      side = 0;
      const t = e.touches[0];
      if (!t) return;
      // A drawer is already open — its overlay owns the gesture.
      if (navOpenedRef.current || asideOpenedRef.current) return;
      const s = edgeOf(t.clientX);
      if (s === 0) return;
      if (isEditable(e.target) || inHScrollable(e.target)) return;
      sx = t.clientX; sy = t.clientY; side = s; armed = true;
      // ★ Do NOT preventDefault here.
      //
      //   Calling it on `touchstart` unconditionally looked like the safest way
      //   to beat the browser's native edge gesture, but on a real device it
      //   breaks the gesture AFTER the page has been scrolled: iOS treats a
      //   preventDefault'd touchstart during an active scroll as "stop
      //   scrolling", and the following touchmove events never arrive — so the
      //   drag is dead (drikin 2026-09-27: 「スクロールすると両端ジェスチャーが
      //   効かない」). Headless Chromium does not reproduce this, which is why
      //   the guard stayed green.
      //
      //   Instead we only MARK the touch here and claim it on the first
      //   touchmove, once the drag is clearly horizontal. That is still early
      //   enough to beat the native gesture (the browser needs a few pixels of
      //   travel before it commits) and it leaves a plain tap or a vertical
      //   scroll completely untouched.
    };
    const onMove = (e: TouchEvent) => {
      if (!armed) return;
      const t = e.touches[0];
      if (!t) return;
      const dx = t.clientX - sx;
      const dy = t.clientY - sy;
      // Vertical drift means the user is scrolling, not swiping. Give up.
      if (Math.abs(dy) > EDGE_MAX_DY && Math.abs(dy) > Math.abs(dx)) {
        armed = false;
        return;
      }
      // Inward travel for this side: right for the left edge, left for the right.
      const inward = side === -1 ? dx : -dx;
      if (inward < 4) return; // not yet clearly an inward drag
      // ★ Claim as early as possible on the move path — this is what stops the
      //   browser's native edge gesture. 4px is enough to know the direction
      //   and still early enough that the browser has not committed.
      if (!claimed) {
        claimed = true;
        e.preventDefault();
      }
      if (inward >= EDGE_MIN_DX) {
        armed = false;
        if (side === -1) {
          setNavOpened(true);
          setAsideOpened(false);
        } else {
          setAsideOpened(true);
          setNavOpened(false);
        }
      }
    };
    const onEnd = () => {
      armed = false;
      claimed = false;
      side = 0;
    };
    // ---- Close gesture: drag the OPEN drawer back toward its edge ----
    //
    // drikin 2026-09-27: 「開く動作のジェスチャーはできても、閉じるジェスチャーが
    // ないので、とても使いづらいです」— opening by swipe but closing only by
    // tapping the backdrop is asymmetric and feels broken.
    //
    // ★ This is a separate listener pair because the open/close cases have
    //   opposite preconditions: the open gesture refuses to arm while a drawer
    //   is open, and this one refuses to arm while none is. Keeping them in one
    //   handler made the state machine hard to reason about.
    //
    // ★ The drag must START INSIDE the open drawer (not on the backdrop), so a
    //   horizontal drag on the page behind it is never read as a close.
    let csx = 0, csy = 0, cside = 0, carmed = false, cclaimed = false;
    const drawerEl = (s: number) =>
      document.querySelector(s === -1 ? '[data-cx="navbar"]' : '[data-cx="aside"]');
    const onCloseStart = (e: TouchEvent) => {
      carmed = false;
      cclaimed = false;
      cside = 0;
      const t = e.touches[0];
      if (!t) return;
      const openSide = navOpenedRef.current ? -1 : asideOpenedRef.current ? 1 : 0;
      if (openSide === 0) return;
      const el = drawerEl(openSide);
      if (!el) return;
      const r = el.getBoundingClientRect();
      // Must start on the drawer itself.
      if (t.clientX < r.left || t.clientX > r.right) return;
      if (t.clientY < r.top || t.clientY > r.bottom) return;
      if (isEditable(e.target) || inHScrollable(e.target)) return;
      csx = t.clientX; csy = t.clientY; cside = openSide; carmed = true;
    };
    const onCloseMove = (e: TouchEvent) => {
      if (!carmed) return;
      const t = e.touches[0];
      if (!t) return;
      const dx = t.clientX - csx;
      const dy = t.clientY - csy;
      if (Math.abs(dy) > EDGE_MAX_DY && Math.abs(dy) > Math.abs(dx)) {
        carmed = false;
        return;
      }
      // Outward travel: left for the left drawer, right for the right drawer.
      const outward = cside === -1 ? -dx : dx;
      if (outward < 8) return;
      if (!cclaimed) {
        cclaimed = true;
        e.preventDefault();
      }
      if (outward >= EDGE_MIN_DX) {
        carmed = false;
        if (cside === -1) setNavOpened(false);
        else setAsideOpened(false);
      }
    };
    const onCloseEnd = () => {
      carmed = false;
      cclaimed = false;
      cside = 0;
    };
    document.addEventListener("touchstart", onCloseStart, { capture: true, passive: true });
    document.addEventListener("touchmove", onCloseMove, { capture: true, passive: false });
    document.addEventListener("touchend", onCloseEnd, { capture: true, passive: true });
    document.addEventListener("touchcancel", onCloseEnd, { capture: true, passive: true });
    document.addEventListener("touchstart", onStart, { capture: true, passive: false });
    document.addEventListener("touchmove", onMove, { capture: true, passive: false });
    document.addEventListener("touchend", onEnd, { capture: true, passive: true });
    document.addEventListener("touchcancel", onEnd, { capture: true, passive: true });
    return () => {
      document.removeEventListener("touchstart", onStart, { capture: true });
      document.removeEventListener("touchmove", onMove, { capture: true });
      document.removeEventListener("touchend", onEnd, { capture: true });
      document.removeEventListener("touchcancel", onEnd, { capture: true });
      document.removeEventListener("touchstart", onCloseStart, { capture: true });
      document.removeEventListener("touchmove", onCloseMove, { capture: true });
      document.removeEventListener("touchend", onCloseEnd, { capture: true });
      document.removeEventListener("touchcancel", onCloseEnd, { capture: true });
    };
  }, []);

  // groupFeed() does a map + filter + sort over the whole feed. It used to run
  // twice per render (once for composerGroups and again for the TimelineFeed
  // `groups` prop), so every keystroke in the chat composer re-sorted 50 posts
  // twice. Compute it once and share the result.
  //
  // ⚠️ This MUST stay above the auth gates below. Hooks placed after an early
  // `return` change the hook count between the logged-out and logged-in renders
  // and crash with React error #310 ("Rendered more hooks than during the
  // previous render"). Every new hook in this file belongs in the unconditional
  // region above `if (checking)`.
  const feedGroups = useMemo(() => groupFeed(feedPosts), [feedPosts]);

  // Stable handlers for the memoised TimelineFeed / FeedPostCard: these were
  // recreated on every Home render (chat keystroke, presence, a chat message
  // arriving…), which re-rendered the whole timeline each time.
  const feedUploadImages = useStableHandler(uploadImages);
  const feedUploadVideo = useStableHandler(uploadVideo);
  const feedUploadAudio = useStableHandler(uploadAudio);
  const feedToggleInlineReply = useStableHandler(toggleInlineReply);
  const feedSubmitInlineReply = useStableHandler(submitInlineReply);
  const feedOpenThread = useStableHandler(openThread);
  const feedOpenThreadReply = useStableHandler(openThreadReply);
  const feedWhisper = useStableHandler(toggleWhisper);
  const feedEdit = useStableHandler(openEdit);
  const feedPin = useStableHandler(handlePin);
  const feedPreview = useStableHandler(openPreview);
  const feedOpenProfile = useStableHandler(openProfile);
  const feedToggleFavorite = useStableHandler(toggleFavoriteFor);
  const feedToggleBookmark = useStableHandler(toggleBookmarkFor);
  const feedQuoteToChat = useStableHandler(quotePostToChat);
  const feedSendToNeta = useStableHandler(openNeta);
  const feedVotePoll = useStableHandler(handleVotePoll);
  const feedEditPoll = useStableHandler(handleEditPoll);
  const feedSetClub = useStableHandler(handleSetClub);
  const feedOpenClub = useStableHandler(selectClub);

  // ---------- Auth gates ----------
  if (checking) {
    return (
      <main className="flex-1 w-full min-h-screen flex items-center justify-center ">
        <Text c="dimmed">読み込み中…</Text>
      </main>
    );
  }

  // The sign-in check got no answer: offer a reload instead of showing a member the guest page.
  if (!auth && authFailed) {
    return (
      <main className="flex-1 w-full min-h-screen flex flex-col items-center justify-center gap-3 px-6" data-cx="auth-failed">
        <Text c="dimmed" ta="center">読み込めませんでした。通信の状態を確かめて、もう一度お試しください。</Text>
        <Button variant="light" onClick={() => window.location.reload()}>
          再読み込み
        </Button>
      </main>
    );
  }

  // ログインしていない人・無料会員: 📝 ネタ帳がメインに出て、会員限定の機能はグレー（2026-11-14 オーナー）。
  // 昔のログイン画面（下）は ?login で出せる（念のため残す）。
  // アプリのログイン画面（iOS・Mac・Android がトップを WebView で開いて「このアプリを接続」する）も昔のログイン画面のまま。
  if (!auth && !(typeof window !== "undefined" && (new URLSearchParams(window.location.search).has("login") || isAppLoginWebView(navigator.userAgent)))) {
    return <GuestShell />;
  }

  if (!auth) {
    return (
      <main className="flex-1 w-full max-w-md mx-auto px-6 py-16 ">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-gradient-to-br from-green-500 to-emerald-400 font-black text-2xl text-white shadow-lg mb-5">
            B
          </div>
          <Title order={1} fw={900} c="inherit">
            B-guru
          </Title>
          <Text size="sm" c="dimmed" mt={8}>
            backspace.fm の有料会員向けコンテンツ
          </Text>
        </div>

        <Paper radius="lg" p="lg" withBorder shadow="sm">
          {loginStep === "email" ? (
            <form onSubmit={login} className="space-y-4">
              <TextInput
                label="登録メールアドレス"
                type="email"
                required
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.currentTarget.value)}
              />
              <Button fullWidth type="submit" loading={busy} color="green">
                ログインメールを送る
              </Button>
              <Text size="xs" c="dimmed">
                B-guru（backspace.fm 有料会員サービス）の会員として登録しているメールアドレスに、ログイン用のメールが届きます。
              </Text>
            </form>
          ) : (
            <form onSubmit={verifyCode} className="space-y-4">
              <Text size="sm">
                {email} にメールを送りました。メールの「ログインする」を押すか、届いた 6 桁のコードを入力してください。
              </Text>
              <TextInput
                label="6 桁のコード"
                required
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                placeholder="123456"
                value={code}
                onChange={(e) => setCode(e.currentTarget.value.replace(/\D/g, ""))}
                autoFocus
              />
              <Button fullWidth type="submit" loading={busy} color="green" disabled={code.length !== 6}>
                ログイン
              </Button>
              <Text size="xs" c="dimmed">
                数分たっても届かないときは、迷惑メールのフォルダと、backspace.fm の有料会員として登録しているアドレスかどうかを確かめてください。
              </Text>
              <Button
                variant="subtle"
                color="gray"
                size="xs"
                onClick={() => {
                  setLoginStep("email");
                  setMsg(null);
                }}
              >
                メールアドレスを入れ直す・もう一度送る
              </Button>
            </form>
          )}
          {msg && (
            <Text size="sm" mt="md" c={msg.type === "ok" ? "green" : "red"}>
              {msg.text}
            </Text>
          )}
        </Paper>
      </main>
    );
  }

  // ---------- Logged-in: 3-column shell ----------
  const isCenterView = CENTER_NAVS.includes(activeNav);

  // First group's date key on the home feed — used to render the topmost date
  // separator ABOVE the "+" composer (order: 日付 → プラス), and to tell
  // TimelineFeed to skip its own duplicate of that first separator.
  const composerGroups = activeNav === "feed" ? feedGroups : [];
  const topDateKey = composerGroups.length > 0 ? composerGroups[0].dateKey : null;


  // チャットの中身。中央（チャットのタブ）か、新しいデザインの「横に並べる」右の列のどちらか一方にだけ出す
  // （同時に 2 つ出さない: chatListRef などは 1 つの表示を前提にしている）。
  const chatPaneEl = (
    <div
      key="chat-main"
      ref={chatViewportRef}
      className="bguru-chat-view bguru-main-fade"
      // Drag & drop photos anywhere on the chat to attach them.
      onDragOver={(e) => {
        if (!Array.from(e.dataTransfer.types).includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        if (!chatDragOver) setChatDragOver(true);
      }}
      onDragLeave={(e) => {
        const next = e.relatedTarget as Node | null;
        if (!next || !e.currentTarget.contains(next)) setChatDragOver(false);
      }}
      onDrop={(e) => {
        if (!Array.from(e.dataTransfer.types).includes("Files")) return;
        e.preventDefault();
        setChatDragOver(false);
        void addChatPhotos(Array.from(e.dataTransfer.files));
        void addChatVideo(Array.from(e.dataTransfer.files));
      }}
      style={{
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        // Kill the browser's native pull-to-refresh inside the chat.
        // The window is frozen at scrollY=0 here, so a downward drag
        // at the top of the message list is exactly the gesture
        // Android Chrome reads as "reload the page" — drikin
        // 2026-09-23. `contain` stops the overscroll from chaining to
        // the document, so the drag scrolls the list (or does
        // nothing) instead of reloading. The iOS custom gesture is
        // disabled separately via PullToRefresh's `active` prop.
        overscrollBehavior: "contain",
      }}
    >
      {/* Club room on: テキスト｜ルーム switch + map; off: the voice bar as before.
          ☗ 将棋 and 🎮 散財ダッシュ (icons only) sit next to the switch (their own line
          without the room); open = the board / the game above the chat log (one at a time). */}
      {featureTabs ? (
        <>
          {/* 機能はページへ移した。チャットの上には、部室にいる間の 1 行と読み上げだけ。 */}
          <OverlayVoiceFallback fallback={<VoiceBar />} />
          <RoomHereBar onOpen={() => navActivate("room")} onRoomPage={activeNav === "room"} extra={<ChatTtsToggle />} />
        </>
      ) : chatOverlay ? (
        <>
          {/* 新しい形: 2 段目はスイッチだけ、機能はログの上に重ねる（下の OverlayLayer）。 */}
          <OverlayVoiceFallback fallback={<VoiceBar />} />
          <OverlaySwitches />
        </>
      ) : (
        <>
          <RoomPanel fallback={<VoiceBar />} extra={(row) => <GameToggles row={row} />} />
          <ShogiPanel />
          <MinigamePanel />
          <WatchPanel />
          <OffkaiPanel />
        </>
      )}
      {chatCatchup && <ChatCatchup key={chatCatchup.afterId} offer={chatCatchup} onClose={() => setChatCatchup(null)} />}
      {/* Message list (the overlay's layer sits on top of it) */}
      <div style={{ position: "relative", flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      {chatOverlay && !featureTabs && <OverlayLayer />}
      <ScrollArea.Autosize
        type="auto"
        scrollbarSize={8}
        offsetScrollbars
        style={{ flex: 1, minHeight: 0 }}
        viewportRef={chatListRef}
      >
        <div style={{ padding: "8px 10px", display: "flex", flexDirection: "column", gap: 6 }}>
          {chatMessages.length === 0 && chatLoading ? (
            <Stack align="center" gap="xs" py="lg">
              <Loader size="sm" />
              <Text size="sm" c="dimmed" ta="center">
                チャットを読み込んでいます…
              </Text>
            </Stack>
          ) : chatMessages.length === 0 ? (
            <Text size="sm" c="dimmed" ta="center" py="lg">
              まだメッセージはありません。さっそく話しかけてみましょう。
            </Text>
          ) : (
            chatMessages.map((m) => {
              // A quiet note from B-guru (who came into / left the room): one small grey line.
              if (m.kind === "notice") {
                return (
                  <Text key={m.id} size="xs" c="dimmed" ta="center" py={2} style={{ lineHeight: 1.4 }}>
                    {m.body}
                  </Text>
                );
              }
              // ☗ 将棋の対局中カード（盤の小さな絵・観戦する）。
              if (m.kind === "shogi" && m.shogiGameId) {
                return <ShogiChatCard key={m.id} gameId={m.shogiGameId} body={m.body} />;
              }
              const mine = !!auth && m.isAuthor;
              const editing = chatEditingId === m.id;
              const name = m.authorName ?? "";
              // Slack-like: emoji-only messages render big.
              const emojiOnly = !editing && isEmojiOnly(m.body);
              const bubbleStyle = {
                background: mine ? "var(--bg-surface)" : "var(--bg-subtle)",
                border: mine ? "1px solid var(--border-green)" : "1px solid transparent",
                borderRadius: mine ? "14px 14px 2px 14px" : "14px 14px 14px 2px",
                padding: emojiOnly ? "2px 8px" : "6px 10px",
                fontSize: emojiOnly ? 38 : "0.8125rem",
                lineHeight: emojiOnly ? 1.15 : 1.45,
                whiteSpace: "pre-wrap" as const,
                wordBreak: "break-word",
              } as const;
              // Actions to the right of the bubble (drikin 2026-09-25).
              // Hidden until hover so the chat stays clean, but always
              // shown when the message already has reactions — those are
              // content, not chrome, and must not disappear.
              // ★ モバイルでは常時表示（hover が使えず出現条件が不明瞭という
              //   フィードバック 2026-10-11）。hover 有無の media query は
              //   iPhone Safari で不安定なので、JS でタッチ対応を検出して
              //   CSS の hover 非表示ルールが適用されないようにクラスを外す。
              const hasReactions = (chatReactions[m.id]?.length ?? 0) > 0;
              // タッチデバイス判定: maxTouchPoints > 0（実機 Mac は 0）。
              //   SSR 中は window が無いので false（デスクトップ扱い → hover 挙動）。
              const touchDevice =
                typeof window !== "undefined" &&
                (navigator.maxTouchPoints > 0 || matchMedia("(hover: none)").matches);
              const chatActions = m.id < 0 ? null : (
                <Box
                  data-cx="chat-actions"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 2,
                    // タッチデバイスでは常時表示（hover が使えないため）。
                    //   デスクトップは inline opacity を使わず CSS の hover
                    //   ルールに任せる（inline が勝つと hover 表示が壊れる）。
                    opacity: touchDevice ? 1 : hasReactions ? 1 : undefined,
                    transition: "opacity 0.12s ease",
                  }}
                  className={touchDevice ? undefined : "bguru-chat-actions"}
                >
                  {renderChatReactionBar(m.id)}
                  {!mine && name && (
                    <ActionIcon
                      size="xs"
                      variant="subtle"
                      color="gray"
                      aria-label={`${name} さんに返信`}
                      title={`${name} さんに返信（@メンション）`}
                      onClick={() => replyChatTo(name, m)}
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M9 14 4 9l5-5" />
                        <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
                      </svg>
                    </ActionIcon>
                  )}
                  {!mine && m.kind !== "beagle_ai" && m.authorId && (
                    <MoreButton target={{ kind: "chat", id: m.id, person: { userId: m.authorId, name: name || "会員" }, excerpt: m.body }} />
                  )}
                  {mine && (
                    <ActionIcon
                      size="xs"
                      variant="subtle"
                      color="gray"
                      aria-label="編集"
                      title="タイポを修正"
                      onClick={() => startEditChat(m.id, m.body)}
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                      </svg>
                    </ActionIcon>
                  )}
                </Box>
              );
              return (
                <div
                  key={m.clientId ?? m.id}
                  id={m.id > 0 ? `chat-msg-${m.id}` : undefined}
                  style={{
                    display: "flex",
                    justifyContent: mine ? "flex-end" : "flex-start",
                    // 送信中は少し薄く。確定したらすぐ通常表示（遅延の体感を出さない）。
                    opacity: m.pending ? 0.6 : 1,
                    transition: "opacity 0.15s ease",
                  }}
                >
                  <div style={{ maxWidth: "82%", display: "flex", flexDirection: "column", alignItems: mine ? "flex-end" : "flex-start" }}>
                    {!mine && (
                      <Group gap={5} align="center" wrap="nowrap" mb={2}>
                        {/* ✉️ 名前・アイコンを押すと「DM を送る」（DM が使える人だけ） */}
                        <DmNameMenu peer={m.authorId && m.id > 0 ? { user_id: m.authorId, name: name || null, avatar: m.avatar } : null}>
                          <Group gap={5} align="center" wrap="nowrap">
                            <SafeAvatar src={m.avatar} initial={name} size="xs" />
                            <Text size="xs" c="dimmed">{name}</Text>
                          </Group>
                        </DmNameMenu>
                        <Text size="xs" c="dimmed" style={{ opacity: 0.7 }}>{chatTimeStr(m.createdAt)}</Text>
                        {m.edited && <Text size="xs" c="green.7">編集済み</Text>}
                      </Group>
                    )}
                    {editing ? (
                      <Box
                        style={{
                          background: "var(--bg-surface)",
                          border: "1px solid var(--border-green)",
                          borderRadius: 14,
                          padding: 6,
                          width: "100%",
                        }}
                      >
                        {/* Editing changes the text only; the photos stay. */}
                        {m.images?.length ? (
                          <div style={{ marginBottom: 6 }}>
                            <ChatImageGrid urls={m.images} onOpen={openPreview} />
                          </div>
                        ) : null}
                        {m.video && (
                          <div style={{ marginBottom: 6 }}>
                            <ChatVideo url={m.video} />
                          </div>
                        )}
                        <FitTextarea
                          ref={chatEditInputRef}
                          value={chatEditText}
                          onChange={(e) => setChatEditText(e.currentTarget.value)}
                          maxLength={1000}
                          autosize
                          minRows={1}
                          maxRows={4}
                          placeholder={enterSends ? `編集内容（${EDIT_HINT}）` : "編集内容"}
                          onKeyDown={(e) => {
                            handleComposerKeyDown(e, {
                              onSend: () => void saveChatEdit(),
                              onCancel: cancelEditChat,
                            });
                          }}
                        />
                        <Group justify="flex-end" gap={6} mt={6} wrap="nowrap">
                          <Button size="xs" variant="subtle" color="gray" onClick={cancelEditChat}>
                            キャンセル
                          </Button>
                          <Button size="xs" onClick={saveChatEdit} disabled={!chatEditText.trim()}>
                            保存
                          </Button>
                        </Group>
                      </Box>
                    ) : (
                      <>
                        {mine && (
                          <Group gap={4} align="center" wrap="nowrap" mb={2}>
                            {m.failed && (
                              <>
                                <Text size="xs" c="red.7">送信できませんでした</Text>
                                <UnstyledButton onClick={() => retryChat(m)} style={{ fontSize: "0.75rem", color: "var(--mantine-color-green-7)" }}>
                                  再送
                                </UnstyledButton>
                                <UnstyledButton onClick={() => discardChat(m)} style={{ fontSize: "0.75rem", color: "var(--mantine-color-dimmed)" }}>
                                  取り消す
                                </UnstyledButton>
                              </>
                            )}
                            {m.edited && <Text size="xs" c="green.7">編集済み</Text>}
                            <Text size="xs" c="dimmed" style={{ opacity: 0.7 }}>{chatTimeStr(m.createdAt)}</Text>
                          </Group>
                        )}
                        {/* Bubble + actions. drikin 2026-09-25:
                         * 「チャットの場合はチャットバブルの右側にあった
                         * 方がスペース的に効率良さそうです。編集も同じかな？」
                         * So the reaction trigger and 編集 sit in a column to
                         * the RIGHT of the bubble, vertically centred, and
                         * only appear on hover (or when the message already
                         * has reactions, which must stay visible). */}
                        {m.replyTo && <ChatReplyQuote reply={m.replyTo} mine={mine} />}
                        <Group gap={4} align="center" wrap="nowrap" justify={mine ? "flex-end" : "flex-start"}>
                          {mine && chatActions}
                          {m.images?.length || m.video ? (
                            // Photo / video message: they sit inside the bubble above
                            // the text; with no text, only they are shown.
                            <div
                              style={
                                m.body
                                  ? { ...bubbleStyle, display: "flex", flexDirection: "column", gap: 6, alignItems: mine ? "flex-end" : "flex-start" }
                                  : { minWidth: 0 }
                              }
                            >
                              {m.images?.length ? <ChatImageGrid urls={m.images} onOpen={openPreview} /> : null}
                              {m.video && (
                                <div style={m.images?.length && !m.body ? { marginTop: 4 } : undefined}>
                                  <ChatVideo url={m.video} />
                                </div>
                              )}
                              {m.body && <div>{renderChatBody(m.body, mentionMembers, auth?.userId || "", openPostFromChat)}</div>}
                            </div>
                          ) : (
                            <div style={bubbleStyle}>
                              {renderChatBody(m.body, mentionMembers, auth?.userId || "", openPostFromChat)}
                            </div>
                          )}
                          {!mine && chatActions}
                        </Group>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </ScrollArea.Autosize>
      </div>
      {/* Composer */}
      <div
        style={{
          borderTop: chatDragOver ? "1px dashed var(--mantine-color-green-6)" : "1px solid var(--border-green)",
          flexShrink: 0,
          background: chatDragOver ? "var(--bg-subtle)" : "var(--bg-surface)",
          borderBottomLeftRadius: 12,
          borderBottomRightRadius: 12,
        }}
      >
      {chatReplyTarget && (
        <div style={{ padding: "8px 10px 0" }}>
          <div
            style={{ display: "flex", alignItems: "center", gap: 8, borderLeft: "3px solid var(--mantine-color-green-6)", background: "var(--bg-subtle)", borderRadius: 6, padding: "4px 6px 4px 8px" }}
          >
            <div style={{ flex: 1, minWidth: 0, fontSize: 12, lineHeight: 1.35 }}>
              <div style={{ color: "var(--mantine-color-green-7)", fontWeight: 600 }}>↩︎ {chatReplyTarget.authorName ?? ""} さんへの返信</div>
              <div style={{ color: "var(--mantine-color-dimmed)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{chatReplyTarget.excerpt}</div>
            </div>
            <ActionIcon size="sm" variant="subtle" color="gray" aria-label="返信をやめる" onMouseDown={(e) => e.preventDefault()} onClick={() => setChatReplyTarget(null)}>
              ×
            </ActionIcon>
          </div>
        </div>
      )}
      {(chatPhotos.length > 0 || chatPhotoBusy > 0 || chatVideo || chatVideoBusy || chatPhotoError || chatDragOver) && (
        <div style={{ padding: "8px 10px 0" }}>
          {chatDragOver && (
            <Text size="xs" c="green.7" mb={4}>ここにドロップして添付（写真{CHAT_MAX_PHOTOS}枚・動画1本まで）</Text>
          )}
          {(chatPhotos.length > 0 || chatPhotoBusy > 0 || chatVideo || chatVideoBusy) && (
            <Group gap={6} wrap="nowrap">
              {chatPhotos.map((p) => (
                <Box key={p.id} style={{ position: "relative", flexShrink: 0 }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={p.preview}
                    alt="添付する写真"
                    style={{ width: 52, height: 52, objectFit: "cover", borderRadius: 8, display: "block", border: "1px solid var(--border-green-soft)" }}
                  />
                  <ActionIcon
                    size={18}
                    variant="filled"
                    color="dark"
                    radius="xl"
                    aria-label="写真を外す"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => removeChatPhoto(p.id)}
                    style={{ position: "absolute", top: -6, right: -6, fontSize: 11 }}
                  >
                    ×
                  </ActionIcon>
                </Box>
              ))}
              {Array.from({ length: chatPhotoBusy }, (_, i) => (
                <Box
                  key={`busy-${i}`}
                  style={{ width: 52, height: 52, borderRadius: 8, border: "1px dashed var(--border-green)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}
                >
                  <Loader size="xs" />
                </Box>
              ))}
              {(chatVideo || chatVideoBusy) && (
                <Box style={{ position: "relative", flexShrink: 0 }} data-cx="chat-video-draft">
                  {chatVideo ? (
                    <video
                      src={chatVideo}
                      muted
                      playsInline
                      preload="metadata"
                      aria-label="添付する動画"
                      style={{ width: 92, height: 52, objectFit: "cover", borderRadius: 8, display: "block", background: "#000" }}
                    />
                  ) : (
                    <div style={{ width: 92, height: 52, borderRadius: 8, border: "1px dashed var(--border-green)", display: "flex", alignItems: "center", justifyContent: "center", gap: 6, fontSize: 12 }}>
                      🎬 <Loader size="xs" />
                    </div>
                  )}
                  <ActionIcon
                    size={18}
                    variant="filled"
                    color="dark"
                    radius="xl"
                    aria-label="動画を外す"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={removeChatVideo}
                    style={{ position: "absolute", top: -6, right: -6, fontSize: 11 }}
                  >
                    ×
                  </ActionIcon>
                </Box>
              )}
            </Group>
          )}
          {chatPhotoError && (
            <Text size="xs" c="red.7" mt={4}>{chatPhotoError}</Text>
          )}
        </div>
      )}
      <Group
        align="flex-end"
        gap={8}
        wrap="nowrap"
        p="xs"
      >
        <input
          ref={chatFileRef}
          type="file"
          accept={CHAT_MEDIA_ACCEPT}
          multiple
          hidden
          onChange={(e) => {
            const files = e.currentTarget.files ? Array.from(e.currentTarget.files) : null;
            void addChatPhotos(files);
            void addChatVideo(files);
            e.currentTarget.value = "";
          }}
        />
        <ActionIcon
          variant="subtle"
          color="gray"
          size="md"
          aria-label="写真・動画を添付"
          title={`写真・動画を添付（写真${CHAT_MAX_PHOTOS}枚・動画1本100MBまで、ドロップも可）`}
          disabled={chatPhotos.length + chatPhotoBusy >= CHAT_MAX_PHOTOS && (!!chatVideo || chatVideoBusy)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => chatFileRef.current?.click()}
          style={{ flexShrink: 0, marginBottom: 4 }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
            <circle cx="12" cy="13" r="4" />
          </svg>
        </ActionIcon>
        {/* 🐶 カメラの隣: 先頭に @ビーグル を入れる（1 回だけ）。サーバのビーグル（さくらの AI Engine）が答える
            （lib/beagle-server.ts、BEAGLE_SERVER_ENABLED。2026-10-24 全員に公開）。 */}
        <ActionIcon
          variant="subtle"
          color="gray"
          size="md"
          aria-label="ビーグルに聞く"
          title="ビーグルに聞く（AI が答えて、チャットの全員に見えます）"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setChatText((cur) => (/@ビーグル(?![\p{L}\p{N}])/u.test(cur) ? cur : `@ビーグル ${cur.trimStart()}`));
            requestAnimationFrame(() => {
              const ta = chatInputRef.current;
              if (ta) {
                ta.focus();
                ta.setSelectionRange(ta.value.length, ta.value.length);
              }
            });
          }}
          style={{ flexShrink: 0, marginBottom: 4, fontSize: 15 }}
        >
          🐶
        </ActionIcon>
        <ChatDraftInput
          draftRef={chatDraftRef}
          sinkRef={chatDraftSinkRef}
          onHasText={setChatHasText}
          inputRef={chatInputRef}
          maxLength={CHAT_BODY_LIMIT}
          initialMention={chatMention}
          onPaste={(e) => {
            // ⌘V / Ctrl+V of an image (e.g. a screenshot) attaches it.
            const files = imagesFromPaste(e);
            if (files) {
              e.preventDefault();
              void addChatPhotos(Array.from(files));
            }
          }}
          onSend={sendChat}
          placeholder={enterSends ? [`メッセージ（@名前 でメンション・${SEND_HINT}）`, "メッセージ（@名前 でメンション）", "メッセージ（@で呼ぶ）"] : "メッセージ（@で呼ぶ）"}
          autosize
          minRows={1}
          maxRows={4}
          suggestUp
          wrapperStyle={{ flex: 1 }}
          ariaLabel="チャットメッセージ"
        />
        <Popover
          opened={chatEmojiOpen}
          onChange={setChatEmojiOpen}
          position="top"
          withArrow
          offset={6}
        >
          <Popover.Target>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="md"
              aria-label="絵文字"
              title="絵文字"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setChatEmojiOpen((o) => !o)}
              style={{ flexShrink: 0, marginBottom: 4 }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <path d="M8 14s1.5 2 4 2 4-2 4-2" />
                <line x1="9" y1="9" x2="9.01" y2="9" />
                <line x1="15" y1="9" x2="15.01" y2="9" />
              </svg>
            </ActionIcon>
          </Popover.Target>
          <Popover.Dropdown>
            <ScrollArea type="auto" h={200} offsetScrollbars scrollbarSize={6}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(8, 28px)", gap: 2, padding: 6 }}>
                {CHAT_EMOJIS.map((em, i) => (
                  <UnstyledButton
                    key={i}
                    style={{ fontSize: 20, textAlign: "center", lineHeight: "28px", borderRadius: 6 }}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      insertEmoji(em);
                      setChatEmojiOpen(false);
                    }}
                  >
                    {em}
                  </UnstyledButton>
                ))}
              </div>
            </ScrollArea>
          </Popover.Dropdown>
        </Popover>
        <ActionIcon
          variant="filled"
          color="green"
          size="md"
          onClick={sendChat}
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={(e) => {
            if (e.pointerType !== "mouse") e.preventDefault();
          }}
          disabled={(!chatHasText && chatPhotos.length === 0 && !chatVideo) || chatPhotoBusy > 0 || chatVideoBusy}
          aria-label="送信"
          style={{ flexShrink: 0, marginBottom: 4 }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m22 2-7 20-4-9-9-4Z" />
            <path d="M22 2 11 13" />
          </svg>
        </ActionIcon>
      </Group>
      </div>
    </div>
  );

  return (
    <AppShell
      className="appshell-center"
      header={{ height: 56 }}
      navbar={{ width: { base: 220, lg: 250 }, breakpoint: "sm", collapsed: { mobile: !navOpened } }}
      // 新しいデザインでは右の列をどの幅でも引き出しにする（上の帯のボタンで開く）。
      aside={{ width: { base: 280, lg: 300 }, breakpoint: uiB ? "100000px" : "lg", collapsed: { mobile: !asideOpened } }}
      padding={0}
    >
      <VoiceMini hidden={showChatView || chatSideOn} onOpenChat={openChat} />
      {chatSideOn && (
        // 新しいデザイン: タイムラインの右にチャットの列（右上の「チャットを横に並べる」で入・切）
        <section className="ui-b-chat-side" data-cx="chat-side" aria-label="チャット">
          <div className="ui-b-chat-side-head">
            <span>チャット</span>
            <ActionIcon
              variant="subtle"
              color="gray"
              size="md"
              data-cx="chat-side-close"
              aria-label="横のチャットを閉じる"
              onClick={() => setChatSidePref(false)}
            >
              <NavIcon name="close" size={16} />
            </ActionIcon>
          </div>
          {chatPaneEl}
        </section>
      )}
      {/* 📺 みんなで見るのページの外で再生を続ける浮かぶ窓 */}
      {featureTabs && auth && activeNav !== "watch" && <FloatingWatch />}
      {uiB && auth && (
        // 新しいデザインのスマホの下のタブ（48em 未満だけ CSS で出す。入力中は隠す）。
        <nav className="ui-b-tabs" data-cx="ui-b-tabs" aria-label="よく使う画面">
          {tabKeys.map((k) => (
            <button
              key={k}
              type="button"
              data-tab={k}
              aria-current={navIsOn(k) ? "page" : undefined}
              onClick={() => navActivate(k)}
            >
              <span className="ui-b-tab-icon">
                <NavIcon name={k} size={22} />
                {k === "chat" && chatUnread > 0 && !chatView && (
                  <span className="ui-b-count" aria-hidden="true">{chatUnread > 9 ? "9+" : chatUnread}</span>
                )}
                {k === "dm" && <DmTabCount />}
              </span>
              <span className="ui-b-tab-label">{navLabels[k] ?? k}</span>
            </button>
          ))}
          <button type="button" data-tab="menu" aria-expanded={navOpened} onClick={() => { setAsideOpened(false); setNavOpened((o) => !o); }}>
            <span className="ui-b-tab-icon"><NavIcon name="menu" size={22} /></span>
            <span className="ui-b-tab-label">一覧</span>
          </button>
        </nav>
      )}
      {/* Header */}
      <AppShell.Header
        data-cx="header"
        data-hidden={headerHidden ? "true" : undefined}
        style={{
          background: "var(--bg-surface)",
          borderBottom: "1px solid var(--border-default)",
          // Auto-hide on scroll down (see the effect above). `transform` is
          // used rather than `display`/`height` so the header keeps its layout
          // box and the sticky offsets below it (tab bar, club bar) do not
          // jump. The transition is short enough to feel attached to the
          // finger but long enough not to flicker.
          transform: headerHidden ? "translateY(-100%)" : "translateY(0)",
          transition: "transform 180ms ease",
          willChange: "transform",
          // Keep the header (and its mobile menu buttons: beagle logo + burger)
          // ABOVE the AppShell navbar/aside drawers (z-index 101). Otherwise an
          // open drawer covers the header, so on narrow screens tapping the
          // beagle logo hits the drawer instead and both menus appear to close
          // (flaky on real devices/iOS — reported 2026-08-20). Header stays
          // below modals (9999), chat (2900) and bark (3200).
          zIndex: 200,
        }}
      >
        <div
          style={{
            height: "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 16px",
            position: "relative",
          }}
        >
          {/* Left: beagle logo on mobile — replaces the left hamburger (drikin 2026-08).
              The logo retains the left hamburger's role: tapping it opens the left menu.
              The center logo (back to timeline top) is dropped on mobile. */}
          <Group gap="xs" wrap="nowrap">
            <UnstyledButton
              onClick={() => {
                // The mobile beagle logo opens the LEFT menu. If the right
                // panel (header burger) is open, close it too — otherwise both
                // drawers stay open and, at the same z-index, the right one
                // (later in DOM order) always covers the left (reported bug,
                // 2026-08-19).
                setNavOpened((o) => !o);
                setAsideOpened(false);
                // Beagle logo (mobile, menu button): clears the live "新着"
                // badge (SSE pending). Timeline unread is untouched.
                clearPendingNew();
              }}
              aria-label="メニューを開く"
              hiddenFrom="sm"
              data-cx="header-menu-logo"
              style={{
                cursor: "pointer",
                background: "transparent",
                border: "none",
                padding: 0,
                lineHeight: 0,
                display: "flex",
                alignItems: "center",
                position: "relative",
              }}
            >
<Image
                src="/icon-192.png"
                alt="B-guru"
                w={28}
                h={28}
                fit="contain"
                style={{ display: "block", borderRadius: 6 }}
              />
              {auth && <FeedNewBadge />}
            </UnstyledButton>
            {uiB && (
              <Text component="h1" fw={700} size="lg" truncate data-cx="ui-b-title" style={{ margin: 0, color: "var(--text-heading)", maxWidth: "52vw" }}>
                {viewTitle}
              </Text>
            )}
          </Group>
          {/* Center: beagle logo on desktop */}
          <UnstyledButton
            onClick={() => {
              // Beagle logo (desktop, home button): clear the live "新着" badge
              // (SSE pending), then return to the timeline top. Timeline unread
              // is untouched.
              clearPendingNew();
              goHome();
            }}
            aria-label="タイムラインへ戻る"
            visibleFrom="sm"
            data-cx="header-logo"
            style={{
              cursor: "pointer",
              background: "transparent",
              border: "none",
              padding: 0,
              lineHeight: 0,
              position: "absolute",
              // Align to the horizontal center of the CENTER timeline column
              // (between the left navbar and right aside), not the window center.
              left: "calc(var(--app-shell-navbar-width, 220px) + (100% - var(--app-shell-navbar-width, 220px) - var(--app-shell-aside-width, 280px)) / 2)",
              top: "50%",
              transform: "translate(-50%, -50%)",
            }}
          >
<Image
                src="/icon-192.png"
                alt="B-guru"
                w={28}
                h={28}
                fit="contain"
                style={{ display: "block", borderRadius: 6 }}
              />
              {auth && <FeedNewBadge />}
            </UnstyledButton>
          {/* Right: hamburger (mobile/tablet) — opens the right sidebar + unread badge. Kept. */}
          <Group gap="sm" wrap="nowrap">
            {uiB ? (
              <>
                {/* 新しいデザイン: 右の列（さがす・通知・いまいる人・投票）はどの幅でも引き出し。
                    🔔 は自分あての通知の数を赤で出し、押すと引き出しを開く（閉じるのは右の列のボタンか外側）。 */}
                {/* 試作 B の右上: チャットを横に並べる（広い画面）。狭い画面では中央のチャットとの切り替え。 */}
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size="lg"
                  data-cx="ui-b-chat-side"
                  aria-label={chatSideWide ? (chatSideOn ? "横のチャットを閉じる" : "チャットを横に並べる") : chatView ? "タイムラインに戻る" : "チャットを開く"}
                  aria-pressed={chatSideWide ? chatSideOn : chatView}
                  onClick={() => {
                    if (!chatSideWide) {
                      if (chatView) switchFeedTab("timeline");
                      else {
                        if (dmCenter) switchFeedTab("chat"); // 中央の DM を閉じてチャットへ
                        openChat(); // ネタ帳などにいてもタイムラインの枠へ移って開く
                      }
                      return;
                    }
                    if (chatSideOn) {
                      setChatSidePref(false);
                      return;
                    }
                    if (chatView) showTimeline(); // 中央のチャットを横へ移す
                    setChatSidePref(true);
                  }}
                  style={{ position: "relative", color: (chatSideWide ? chatSideOn : chatView) ? "var(--text-green)" : "var(--text-secondary)" }}
                >
                  <NavIcon name="chatside" size={20} />
                  {!chatSideOn && !chatView && chatUnread > 0 && (
                    <span className="ui-b-count" aria-hidden="true">
                      {chatUnread > 9 ? "9+" : chatUnread}
                    </span>
                  )}
                </ActionIcon>
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size="lg"
                  data-cx="ui-b-bell"
                  aria-label={notifUnread > 0 ? `通知 ${notifUnread} 件` : "通知"}
                  onClick={() => {
                    setNavOpened(false);
                    setAsideOpened(true);
                  }}
                  style={{ position: "relative", color: "var(--text-secondary)" }}
                >
                  <NavIcon name="bell" size={20} />
                  {notifUnread > 0 && (
                    <span className="ui-b-count" aria-hidden="true">
                      {notifUnread > 9 ? "9+" : notifUnread}
                    </span>
                  )}
                </ActionIcon>
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size="lg"
                  data-cx="ui-b-panel"
                  aria-label={asideOpened ? "右の列を閉じる" : "右の列を開く（さがす・いまいる人）"}
                  aria-expanded={asideOpened}
                  onClick={() => {
                    setNavOpened(false);
                    setAsideOpened((o) => !o);
                  }}
                  style={{ color: asideOpened ? "var(--text-green)" : "var(--text-secondary)" }}
                >
                  <NavIcon name="panel" size={20} />
                </ActionIcon>
              </>
            ) : (
              <Burger
                opened={asideOpened}
                onClick={() => setAsideOpened((o) => !o)}
                size="sm"
                hiddenFrom="lg"
                aria-label="右パネルを開く"
              />
            )}
          </Group>
        </div>
      </AppShell.Header>

      {/* Drawer backdrop (mobile/tablet only).
          ★ Mantine 9's AppShell has no `overlayProps` — the navbar/aside
            drawers render with no backdrop at all, so a drawer opened by the
            edge swipe could only be dismissed by tapping the beagle logo
            again. That is a dead end for a gesture the user just discovered.
            This is a plain div: tap anywhere outside the drawer to close it.
            It sits below the drawers (z-index 100) and above the content, and
            only exists while a drawer is actually open. */}
      {(navOpened || asideOpened) && (
        <div
          data-cx="drawer-backdrop"
          onClick={() => {
            setNavOpened(false);
            setAsideOpened(false);
          }}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 100,
            background: "rgba(0, 0, 0, 0.35)",
            backdropFilter: "blur(2px)",
          }}
        />
      )}

      {/* Left sidebar */}
      <AppShell.Navbar data-cx="navbar" p="xs" style={{ background: "var(--bg-primary)", borderRight: "1px solid var(--border-default)" }}>
        <ScrollArea>
          <Stack gap={2}>
            {(() => {
              // 左の列の項目。並び順と表示・非表示は人ごとに変えられる（NavCustomizeModal）。
              // 既定の順は今までと同じ: タイムライン → ネタ帳 → 台本 → ☆・🔖・チャット・DM → ドリニュース。
              const navStyle = (on: boolean) => ({
                borderRadius: 8,
                marginBottom: 2,
                ...(on ? { background: "var(--bg-tinted)", color: "var(--text-green)", fontWeight: 600 } : {}),
              });
              const icon = (k: string, emoji: string) => (uiB ? <NavIcon name={k} /> : <span>{emoji}</span>);
              const go = (k: string) => {
                setProfileUserId(null);
                setAsideOpened(false);
                setActiveNav(k);
                setNavOpened(false);
              };
              const entries: Record<string, ReactNode> = {};
              const feedOn = activeNav === "feed" && feedTab === "timeline";
              entries.feed = (
                <NavLink
                  key="feed"
                  active={feedOn}
                  label="タイムライン"
                  leftSection={icon("feed", "🏠")}
                  data-cx="feedtab"
                  data-tab="timeline"
                  onClick={() => {
                    // Switching views from the sidebar must also close the
                    // profile / right panel — ProfileView takes render priority
                    // over the feed (reported bug, 2026-08-19). "タイムライン"
                    // always returns to the full timeline and scrolls to top.
                    setProfileUserId(null);
                    setAsideOpened(false);
                    goHome();
                    setNavOpened(false);
                  }}
                  style={navStyle(feedOn)}
                />
              );
              // 📝 ネタ帳・📜 台本は同じタブで開く（⌘クリックなどは新しいタブで。2026-11-14 オーナー）。
              for (const [k, label, emoji, href] of [
                ["neta", "ネタ帳", "📝", "/neta"],
                ["script", "台本", "📜", "/neta/script"],
              ] as const) {
                entries[k] = (
                  <NavLink
                    key={k}
                    component="a"
                    href={href}
                    active={activeNav === k}
                    label={label}
                    leftSection={icon(k, emoji)}
                    data-cx={`nav-${k}`}
                    onClick={(e: React.MouseEvent) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                      e.preventDefault();
                      go(k);
                    }}
                    style={navStyle(activeNav === k)}
                  />
                );
              }
              // ☆・🔖・チャット・✉️ DM（2026-11-08 オーナー: 上のタブをタイムラインの下に。スマホは上のタブのまま）。
              for (const t of feedTabRows) {
                const on = activeNav === "feed" && feedTab === t.value;
                entries[t.value] = (
                  <NavLink
                    key={t.value}
                    active={on}
                    label={t.label}
                    leftSection={icon(t.value, t.icon)}
                    rightSection={t.right}
                    data-cx="feedtab"
                    data-tab={t.value}
                    onClick={() => selectFeedTab(t.value)}
                    style={navStyle(on)}
                  />
                );
              }
              // 🏠 部室・☗ 将棋・🎮 ゲーム・🍻 オフ会・📺 みんなで見る（ページで開く。オレンジの点は今動いている）
              for (const k of features.available) {
                entries[k] = (
                  <NavLink
                    key={k}
                    active={activeNav === k}
                    label={navLabels[k]}
                    leftSection={icon(k, FEATURE_ICONS[k])}
                    rightSection={
                      features.live[k] ? (
                        <span aria-label="今動いています" style={{ width: 8, height: 8, borderRadius: 4, background: "#ea580c", display: "inline-block" }} />
                      ) : undefined
                    }
                    data-cx={`nav-${k}`}
                    onClick={() => navActivate(k)}
                    style={navStyle(activeNav === k)}
                  />
                );
              }
              for (const item of NAV_ITEMS) {
                if (item.key === "feed") continue;
                entries[item.key] = (
                  <NavLink
                    key={item.key}
                    active={activeNav === item.key}
                    label={item.label}
                    leftSection={icon(item.key, item.icon)}
                    onClick={() => go(item.key)}
                    style={navStyle(activeNav === item.key)}
                  />
                );
              }
              return visibleNavKeys(navDefaultKeys, navLayout).map((k) => entries[k] ?? null);
            })()}

            {/* 部活（左サイドバー・カテゴリアコーディオン + 検索） */}
            <Divider my="xs" />
            <Group justify="space-between" align="center" gap={4} style={{ padding: "4px 12px 6px" }}>
              <Text size="xs" fw={700} c="dimmed">
                部活
              </Text>
              {auth?.isAdmin && (
                <ActionIcon
                  variant="subtle"
                  size="sm"
                  color="gray"
                  aria-label="部活を管理"
                  title="部活を管理（追加・編集・削除）"
                  onClick={() => setClubManagerOpen(true)}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="3" />
                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
                  </svg>
                </ActionIcon>
              )}
            </Group>
            <ClubNavRow label="すべて" activity={clubActivityTotal} trend={clubTrendTotal} active={clubFilter === null} onClick={() => selectClub(null)} />
            {orderedClubKeys.map((k, i) => (
              <Fragment key={k}>
                <ClubNavRow label={clubLabel(k) ?? k} activity={clubActivity[k] ?? 0} trend={clubTrend[k] ?? "flat"} active={clubFilter === k} onClick={() => selectClub(k)} hidden={hiddenClubs.has(k)} onToggleHidden={() => toggleClubHidden(k)} pinned={pinnedClubSet.has(k)} onTogglePinned={() => toggleClubPinned(k)} />
                {/* ピン留め群と活性度順の境目に細い区切り線 */}
                {pinnedClubSet.has(k) && i + 1 < orderedClubKeys.length && !pinnedClubSet.has(orderedClubKeys[i + 1]) && (
                  <Divider my={4} mx={12} data-testid="club-pin-divider" />
                )}
              </Fragment>
            ))}
            <ClubNavRow label="未設定" activity={clubActivityUnset} trend={clubTrendUnset} active={clubFilter === CLUB_UNSET} dashed onClick={() => selectClub(CLUB_UNSET)} hidden={hiddenClubs.has(CLUB_UNSET)} onToggleHidden={() => toggleClubHidden(CLUB_UNSET)} />

            {/* Admin-managed external-link bookmarks */}
            {/* 昔のネタ帳（neta.backspace.fm）へのリンクは出さない — 📝 ネタ帳はタイムラインの下にある */}
            {menuLinks.filter((lk) => !isOldNetaLink(lk.href)).map((lk) => (
              <div
                key={lk.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  borderRadius: 8,
                  marginBottom: 2,
                }}
              >
                <a
                  href={lk.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    flex: 1,
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    padding: "10px 12px",
                    borderRadius: 8,
                    color: "var(--text-primary)",
                    textDecoration: "none",
                    fontSize: "0.875rem",
                    minWidth: 0,
                  }}
                >
                  <span style={{ fontSize: "1rem" }}>{lk.icon || "🔗"}</span>
                  <span
                    style={{
                      flex: 1,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {lk.label}
                  </span>
                  <span style={{ fontSize: "0.6875rem", color: "var(--text-muted)" }}>↗</span>
                </a>
                {isAdminAuth && (
                  <Group gap={2} wrap="nowrap" style={{ flexShrink: 0 }}>
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      size="sm"
                      aria-label="リンクを編集"
                      onClick={() => openEditLink(lk)}
                    >
                      <svg
                        width="15"
                        height="15"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                      </svg>
                    </ActionIcon>
                    {confirmDeleteId === lk.id ? (
                      <Group gap={2} wrap="nowrap">
                        <ActionIcon
                          variant="subtle"
                          color="green"
                          size="sm"
                          aria-label="削除を確定"
                          onClick={() => removeLink(lk.id)}
                        >
                          <svg
                            width="15"
                            height="15"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <path d="M20 6 9 17l-5-5" />
                          </svg>
                        </ActionIcon>
                        <ActionIcon
                          variant="subtle"
                          color="gray"
                          size="sm"
                          aria-label="削除をキャンセル"
                          onClick={() => setConfirmDeleteId(null)}
                        >
                          <svg
                            width="15"
                            height="15"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <path d="M18 6 6 18M6 6l12 12" />
                          </svg>
                        </ActionIcon>
                      </Group>
                    ) : (
                      <ActionIcon
                        variant="subtle"
                        color="red"
                        size="sm"
                        aria-label="リンクを削除"
                        onClick={() => setConfirmDeleteId(lk.id)}
                      >
                        <svg
                          width="15"
                          height="15"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M3 6h18" />
                          <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                          <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                        </svg>
                      </ActionIcon>
                    )}
                  </Group>
                )}
              </div>
            ))}
            {isAdminAuth && (
              <Button
                variant="subtle"
                size="xs"
                color="green"
                leftSection={<span style={{ fontSize: "1rem", lineHeight: 1 }}>+</span>}
                onClick={openAddLink}
                style={{ justifyContent: "flex-start", marginTop: 4, fontWeight: 500 }}
              >
                外部リンクを追加
              </Button>
            )}
          </Stack>
        </ScrollArea>
        {/* ⚙ 設定（2026-11-08 オーナー「左サイドバーがかなり雑多になってきているので、設定系は全部設定画面にまとめませんか？」）。
            以前は左サイドバーの下に並べていた表示・読み上げ・未読・通知・NG ワード・連携をここに集めた。 */}
        <NavCustomizeModal
          opened={navCustomOpen}
          onClose={() => setNavCustomOpen(false)}
          items={navDefaultKeys.map((k) => ({ key: k, label: navLabels[k] ?? k }))}
          layout={navLayout}
          onChange={changeNavLayout}
        />
        <Modal opened={settingsOpen} onClose={() => setSettingsOpen(false)} title="設定" size="md" centered data-cx="settings-modal">
          <Stack gap={0}>
          <Text size="xs" fw={700} c="dimmed" px={12} pt="sm" pb={2}>表示</Text>
          <Group wrap="nowrap" align="center" justify="space-between" style={{ padding: "10px 12px", borderRadius: 8 }}>
            <Group gap="sm" wrap="nowrap" align="center">
              <span style={{ lineHeight: 1 }}>🌙</span>
              <span style={{ color: "var(--text-primary)", fontSize: "0.875rem" }}>ダークモード</span>
            </Group>
            <Switch checked={isDark} onChange={() => toggleColorScheme()} aria-label="ダークモード" size="sm" />
          </Group>
          <Group wrap="nowrap" align="center" justify="space-between" style={{ padding: "10px 12px", borderRadius: 8 }}>
            <Group gap="sm" wrap="nowrap" align="center">
              <span style={{ lineHeight: 1 }}>🐶</span>
              <span style={{ color: "var(--text-primary)", fontSize: "0.875rem" }}>新しいデザイン</span>
            </Group>
            <Switch checked={uiB} onChange={(e) => setUiB(e.currentTarget.checked)} aria-label="新しいデザイン" size="sm" data-cx="ui-b-switch" />
          </Group>
          <UnstyledButton
            data-cx="nav-customize-open"
            onClick={() => {
              setSettingsOpen(false);
              setNavCustomOpen(true);
            }}
            style={{ padding: "10px 12px", borderRadius: 8, display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" }}
          >
            <Group gap="sm" wrap="nowrap" align="center">
              <span style={{ lineHeight: 1 }}>↕️</span>
              <span style={{ color: "var(--text-primary)", fontSize: "0.875rem" }}>メニューの並び順と表示</span>
            </Group>
            <span aria-hidden="true" style={{ color: "var(--text-muted)" }}>›</span>
          </UnstyledButton>
        {/* 文字サイズ（小・中・大・特大）— ダークモードの直下、区切り線なし。
            iOS の PWA で文字が小さく感じる問題への対策。
            2行レイアウト: 1行目にラベル、2行目にボタンを横いっぱいに等幅で並べる。
            1行にするとラベルとボタンが幅を奪い合って窮屈になるため。 */}
        <Box style={{ padding: "10px 12px", borderRadius: 8 }}>
          <Group gap="sm" wrap="nowrap" align="center" style={{ marginBottom: 8 }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, color: "var(--text-primary)" }}>
              <polyline points="4 7 4 4 20 4 20 7" />
              <line x1="9" y1="20" x2="15" y2="20" />
              <line x1="12" y1="4" x2="12" y2="20" />
            </svg>
            <span style={{ color: "var(--text-primary)", fontSize: "0.875rem", whiteSpace: "nowrap" }}>文字サイズ</span>
          </Group>
          <Group gap={6} wrap="nowrap" grow>
            {FONT_SIZE_OPTIONS.map((opt) => {
              const active = fontSize === opt.value;
              return (
                <UnstyledButton
                  key={opt.value}
                  onClick={() => changeFontSize(opt.value)}
                  aria-label={`文字サイズを${opt.label}にする`}
                  aria-pressed={active}
                  style={{
                    height: 30,
                    borderRadius: 6,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    // 「特大」が2行に折り返すとボタンだけ背が高くなり
                    // 横並びが不揃いになるため、折り返しを禁止する。
                    whiteSpace: "nowrap",
                    lineHeight: 1,
                    fontSize: "0.75rem",
                    fontWeight: active ? 700 : 500,
                    color: active ? "var(--text-on-green)" : "var(--text-secondary)",
                    background: active ? "var(--text-green)" : "var(--bg-subtle)",
                    border: `1px solid ${active ? "var(--text-green)" : "var(--border-default)"}`,
                    transition: "background 120ms, color 120ms",
                  }}
                >
                  {opt.label}
                </UnstyledButton>
              );
            })}
          </Group>
        </Box>
          <Text size="xs" fw={700} c="dimmed" px={12} pt="sm" pb={2}>読み上げ</Text>
        <TtsVoiceSetting />
          <Text size="xs" fw={700} c="dimmed" px={12} pt="sm" pb={2}>タイムライン</Text>
        {/* Auto unread management on/off — directly below dark mode, no separator */}
        <Group
          wrap="nowrap"
          align="center"
          justify="space-between"
          style={{ padding: "10px 12px", borderRadius: 8 }}
        >
          <Group gap="sm" wrap="nowrap" align="center">
            <span style={{ lineHeight: 1 }}>👁</span>
            <span style={{ color: "var(--text-primary)", fontSize: "0.875rem" }}>オート未読管理</span>
          </Group>
          <Switch
            checked={autoUnreadOn}
            onChange={(e) => setUnreadEnabled(e.currentTarget.checked)}
            aria-label="オート未読管理"
            size="sm"
          />
        </Group>
          <UnstyledButton
            onClick={() => { setSettingsOpen(false); setMutedWordsOpen(true); }}
            style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 12px", borderRadius: 8, color: "var(--text-primary)", fontSize: "0.875rem" }}
            title="この言葉を含む投稿をタイムラインに出さない"
          >
            <Group gap="sm" wrap="nowrap" align="center">
              <span style={{ lineHeight: 1 }}>🚫</span>
              <span>NG ワード・ミュート・ブロック…</span>
            </Group>
            <span style={{ color: "var(--text-muted)" }}>›</span>
          </UnstyledButton>
          <Text size="xs" fw={700} c="dimmed" px={12} pt="sm" pb={2}>通知</Text>
        {/* 自動新着通知 (Web Push) — below オート未読管理, no separator */}
        {pushSupported && (
          <Group
            wrap="nowrap"
            align="center"
            justify="space-between"
            style={{ padding: "10px 12px", borderRadius: 8 }}
          >
            <Group gap="sm" wrap="nowrap" align="center" style={{ minWidth: 0 }}>
              <span style={{ lineHeight: 1 }}>🔔</span>
              <div style={{ minWidth: 0, lineHeight: 1.3 }}>
                <div style={{ color: "var(--text-primary)", fontSize: "0.875rem", fontWeight: 500, whiteSpace: "nowrap" }}>
                  自動新着通知
                </div>
                {/iPad|iPhone|iPod/.test(navigator.userAgent) && !(window.matchMedia("(display-mode: standalone)").matches) && (
                  <div style={{ color: "var(--text-muted)", fontSize: "0.6875rem" }}>iOSはホーム画面に追加が必要</div>
                )}
              </div>
            </Group>
            <Switch
              checked={pushEnabled}
              disabled={pushBusy}
              onChange={(e) => onTogglePush(e.currentTarget.checked)}
              aria-label="自動新着通知"
              size="sm"
            />
          </Group>
        )}
          <Text size="xs" fw={700} c="dimmed" px={12} pt="sm" pb={2}>連携</Text>
          <UnstyledButton
            component="a"
            href="/connect"
            style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 12px", borderRadius: 8, color: "var(--text-primary)", fontSize: "0.875rem" }}
          >
            <Group gap="sm" wrap="nowrap" align="center">
              <span style={{ lineHeight: 1 }}>🔗</span>
              <span>Claude に接続</span>
            </Group>
            <span style={{ color: "var(--text-muted)" }}>›</span>
          </UnstyledButton>
          <UnstyledButton
            component="a"
            href="/settings/agent"
            style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 12px", borderRadius: 8, color: "var(--text-primary)", fontSize: "0.875rem" }}
          >
            <Group gap="sm" wrap="nowrap" align="center">
              <span style={{ lineHeight: 1 }}>🔑</span>
              <span>エージェント API 設定</span>
            </Group>
            <span style={{ color: "var(--text-muted)" }}>›</span>
          </UnstyledButton>
          </Stack>
        </Modal>
        {/* Account: profile + logout — moved from header to bottom of left sidebar.
            Tapping the avatar/name opens the viewer's own profile timeline. */}
        <Divider my="xs" />
        <Group wrap="nowrap" align="center" gap={10} style={{ padding: "10px 6px", borderRadius: 8 }}>
          <UnstyledButton
            display="flex"
            style={{ flex: 1, minWidth: 0, alignItems: "center", gap: 10, cursor: "pointer", textAlign: "left" }}
            onClick={() => {
              // Opening the own profile from inside the left drawer must close
              // the drawer — otherwise the menu stays open over the profile
              // (reported bug, 2026-08-19).
              setNavOpened(false);
              if (auth) openProfile(auth.userId);
            }}
            aria-label="自分のプロフィールを開く"
          >
            <Avatar src={avatarSrc} alt={displayName} radius="xl" size="md" color="green">
              {displayName.charAt(0).toUpperCase()}
            </Avatar>
            <div style={{ flex: 1, minWidth: 0, lineHeight: 1.2 }}>
              <Text size="sm" fw={600} c="inherit" truncate>
                {auth.name || auth.email.split("@")[0]}
              </Text>
              <Text size="xs" c="dimmed" truncate>
                {auth.name ? auth.email : ""}
              </Text>
            </div>
          </UnstyledButton>
          <Tooltip label="設定" withArrow>
            <ActionIcon
              variant="subtle"
              color="gray"
              onClick={() => { setNavOpened(false); setSettingsOpen(true); }}
              aria-label="設定"
              data-cx="settings-button"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </ActionIcon>
          </Tooltip>
          <Tooltip label="ログアウト" withArrow>
            <ActionIcon variant="subtle" color="gray" onClick={logout} aria-label="ログアウト">
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                <polyline points="16 17 21 12 16 7" />
                <line x1="21" y1="12" x2="9" y2="12" />
              </svg>
            </ActionIcon>
          </Tooltip>
        </Group>
      </AppShell.Navbar>

      {/* Right sidebar: visible only on very wide screens. Hosts the pinned-post
       *  summary cards (pins were moved here from the timeline). */}
      <AppShell.Aside data-cx="aside" data-open={asideOpened ? "true" : undefined} inert={uiB && !asideOpened ? true : undefined} p="md" style={{ background: "var(--bg-primary)", borderLeft: "1px solid var(--border-default)" }}>
        {/* offsetScrollbars: スクロールバー出現時もコンテンツがスクロールバーと重ならないよう、スクロールバー分を確保する（drikin 指摘 2026-08） */}
        <ScrollArea offsetScrollbars scrollbarSize={8}>
          <Stack pr="4" gap="sm">
          {/* ネイティブアプリ（ベータ）のダウンロード案内。Mac には Mac 版、Android には Android 版だけを、
           *  配布中の版があるときだけ表示（drikin 2026-10-16） */}
          <MacAppCard />
          <AndroidAppCard />
          {/* Search box */}
          <Paper p="sm" radius="md" withBorder shadow="xs">
            <SearchBox
              value={searchQuery}
              onCommit={(q) => setSearchQuery(q)}
              onClear={() => setSearchQuery("")}
              placeholder={favView ? "お気に入りから検索" : bmView ? "ブックマークから検索" : "タイムラインを検索"}
            />
            {searchActive && (
              <Text size="xs" c="green" mt={6}>
                「{searchQuery}」で検索中
              </Text>
            )}
          </Paper>

          {/* 部長カード: 部活フィルタ中のみ右SB検索の下に表示（クリックで部長のプロフィールへ・admin は編集可） */}
          {clubFilter &&
            (() => {
              const leader = clubLeaders[clubFilter];
              const clubTitle = clubLabel(clubFilter) ?? clubFilter;
              return (
                <Paper p="sm" radius="md" withBorder shadow="xs">
                  <Group justify="space-between" align="center" mb={4} wrap="nowrap">
                    <Text fw={700} size="sm">部長</Text>
                    {auth?.isAdmin && (
                      <Menu position="bottom-start" withinPortal shadow="md" width={240} onClose={() => setLeaderQ("")}>
                        <Menu.Target>
                          <UnstyledButton
                            aria-label="部長を編集"
                            title="部長を変更"
                            onClick={(e) => e.stopPropagation()}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              width: 26,
                              height: 26,
                              borderRadius: 6,
                              color: "var(--text-secondary)",
                              cursor: "pointer",
                            }}
                          >
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                            </svg>
                          </UnstyledButton>
                        </Menu.Target>
                        <Menu.Dropdown>
                          <Box p="xs" pb={0} style={{ minWidth: 0 }}>
                            <TextInput
                              size="xs"
                              placeholder="部長・メンバーを検索"
                              value={leaderQ}
                              onChange={(e) => setLeaderQ(e.currentTarget.value)}
                              autoFocus
                              rightSection={
                                leaderQ ? (
                                  <ActionIcon variant="subtle" size="xs" color="gray" aria-label="メンバー検索をクリア" onClick={() => setLeaderQ("")}>
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
                                  </ActionIcon>
                                ) : (
                                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" style={{ color: "var(--text-muted)" }}><circle cx="11" cy="11" r="8" /><path d="m21 21-4.35-4.35" /></svg>
                                )
                              }
                            />
                          </Box>
                          <Box style={{ maxHeight: "min(50vh, 360px)", overflowY: "auto", overscrollBehavior: "contain" }}>
                            {(() => {
                              const q = memberKey(leaderQ);
                              const list = q ? leaderSearch.members.filter((m) => memberKey(m.name).includes(q)) : [];
                              if (list.length === 0) {
                                return (
                                  <Text size="sm" c="dimmed" px="xs" py="sm">
                                    {!q ? "名前を入れて探してください" : leaderSearch.loading ? "読み込み中…" : "見つかりません"}
                                  </Text>
                                );
                              }
                              return list.map((m) => (
                                <Menu.Item key={m.userId} onClick={() => setClubLeader(clubFilter, m.userId)}>
                                  <Group gap={8} wrap="nowrap">
                                    <SafeAvatar src={m.avatar} initial={m.name} size="xs" />
                                    <Text size="sm" truncate style={{ flex: 1, minWidth: 0 }}>
                                      {m.name}
                                    </Text>
                                  </Group>
                                </Menu.Item>
                              ));
                            })()}
                          </Box>
                          <Menu.Divider />
                          <Menu.Item color="red" onClick={() => setClubLeader(clubFilter, null)}>
                            部長を外す
                          </Menu.Item>
                        </Menu.Dropdown>
                      </Menu>
                    )}
                  </Group>
                  {leader ? (
                    <UnstyledButton
                      // A leader whose email has no `users` row yet resolves to
                      // userId "" — opening that would 404 on an empty profile.
                      // Keep the card visible but inert until the row exists.
                      onClick={() => leader.userId && openProfile(leader.userId)}
                      disabled={!leader.userId}
                      style={{
                        display: "block",
                        width: "100%",
                        textAlign: "left",
                        borderRadius: 10,
                        cursor: leader.userId ? "pointer" : "default",
                        padding: 0,
                      }}
                    >
                      {leader.headerImage ? (
                        <Box
                          style={{
                            height: 64,
                            borderRadius: 8,
                            backgroundImage: `url(${leader.headerImage})`,
                            backgroundSize: "cover",
                            backgroundPosition: "center",
                            marginBottom: 8,
                          }}
                        />
                      ) : null}
                      <Group align="center" gap={10} wrap="nowrap">
                        <SafeAvatar src={leader.avatar} initial={leader.name || ""} size="md" />
                        <Box style={{ minWidth: 0, flex: 1 }}>
                          <Text size="sm" fw={600} truncate>
                            {leader.name || ""}
                          </Text>
                          <Text size="xs" c="dimmed">
                            {clubTitle} 部長
                          </Text>
                        </Box>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" color="var(--text-secondary)">
                          <path d="m9 18 6-6-6-6" />
                        </svg>
                      </Group>
                      {leader.bio ? (
                        <Text
                          size="xs"
                          c="dimmed"
                          mt={6}
                          style={{
                            display: "-webkit-box",
                            WebkitLineClamp: 3,
                            WebkitBoxOrient: "vertical",
                            overflow: "hidden",
                            lineHeight: 1.5,
                          }}
                        >
                          {leader.bio.replace(/[#*>`~\[\]()_]/g, " ").replace(/\s+/g, " ").trim()}
                        </Text>
                      ) : null}
                    </UnstyledButton>
                  ) : (
                    <Text size="xs" c="dimmed">
                      {clubTitle}の部長はまだ設定されていません
                    </Text>
                  )}
                </Paper>
              );
            })()}

          {/* 投票（アンケート）ウィジェット: 締切から+1日まで表示・リアルタイム更新 */}
          {pollWidget.length > 0 && (
            <Paper p="sm" radius="md" withBorder shadow="xs">
              <Group justify="space-between" align="center" mb={6} wrap="nowrap">
                <Group gap={6} align="center" wrap="nowrap">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" color="var(--text-green)" aria-hidden="true">
                    <line x1="12" y1="20" x2="12" y2="10" />
                    <line x1="18" y1="20" x2="18" y2="4" />
                    <line x1="6" y1="20" x2="6" y2="16" />
                  </svg>
                  <Text fw={700} size="sm">投票</Text>
                </Group>
              </Group>
              <Stack gap={8}>
                {pollWidget.map((w) => (
                  <Box key={w.postId} onClick={() => scrollToPinnedPost(w.postId)} style={{ cursor: "pointer" }}>
                    <Group gap={6} mb={2} wrap="nowrap" align="center">
                      <SafeAvatar src={w.authorAvatar} initial={w.authorName || ""} size="xs" />
                      <Text size="xs" fw={600} c="dimmed" truncate style={{ flex: 1, minWidth: 0 }}>
                        {w.authorName}
                      </Text>
                    </Group>
                    <PollCard compact poll={w.poll} onVote={(oid) => handleVotePoll({ id: w.postId } as FeedPost, oid)} />
                  </Box>
                ))}
              </Stack>
            </Paper>
          )}

          {/* トレンド: 直近24hの投稿/コメントからAI抽出した検索キーワード（6時間ごと更新・タップで検索） */}
          {SHOW_RIGHT_EXTRAS && (
          <Paper p="sm" radius="md" withBorder shadow="xs">
            <Group justify="space-between" align="center" mb={6} wrap="nowrap">
              <Group gap={6} align="center" wrap="nowrap">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" color="var(--text-green)" aria-hidden="true">
                  <polyline points="23 6 13.5 15.5 8.5 10.5 1 18" />
                  <polyline points="17 6 23 6 23 12" />
                </svg>
                <Text fw={700} size="sm">トレンド</Text>
              </Group>
            </Group>
            {trendKeywords.length === 0 ? (
              <Text size="xs" c="dimmed">トレンドキーワードはまだ生成されていません。</Text>
            ) : (
              <Stack gap={4}>
                {trendKeywords.map((t) => (
                  <UnstyledButton
                    key={t.keyword}
                    onClick={() => setSearchQuery(t.keyword)}
                    aria-label={`トレンドキーワード「${t.keyword}」で検索`}
                    style={{
                      display: "flex", alignItems: "center", gap: 8, width: "100%",
                      padding: "5px 8px", borderRadius: 8, textAlign: "left",
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = "var(--bg-subtle)"; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = "transparent"; }}
                  >
                    <Text size="xs" fw={700} c="green" style={{ width: 16, flexShrink: 0 }}>
                      {t.rank}
                    </Text>
                    <Text size="sm" c="inherit" style={{ flex: 1, minWidth: 0 }} truncate>
                      {t.keyword}
                    </Text>
                  </UnstyledButton>
                ))}
              </Stack>
            )}
          </Paper>

          )}
          {/* Notifications panel (moved here from header popover) */}
          <Paper p={0} radius="md" withBorder shadow="xs">
            <Group justify="space-between" p="sm" style={{ borderBottom: "1px solid var(--border-default)" }}>
              <Group gap={6} align="center" wrap="nowrap">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
                  <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
                </svg>
                <Text fw={700} size="sm" c="inherit">
                  通知
                </Text>
                {notifUnread > 0 && (
                  <Badge size="sm" color="red" variant="filled">
                    {notifUnread > 9 ? "9+" : notifUnread}
                  </Badge>
                )}
              </Group>
              <Group gap={4} wrap="nowrap" align="center">
                {notifUnread > 0 && (
                  <ActionIcon size="sm" variant="subtle" color="gray" onClick={markAllNotifRead} aria-label="すべて既読" title="すべて既読">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  </ActionIcon>
                )}
                {notifications.length > 0 && (
                  <ActionIcon size="sm" variant="subtle" color="red" onClick={clearAllNotif} aria-label="クリア" title="クリア">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M3 6h18" />
                      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                    </svg>
                  </ActionIcon>
                )}
              </Group>
            </Group>
            <ScrollArea.Autosize mah={360} type="auto">
              {notifications.length === 0 ? (
                <Text c="dimmed" size="sm" p="md">
                  通知はありません
                </Text>
              ) : (
                notifications.map((n) => (
                  <Box
                    key={n.id}
                    p="sm"
                    style={{
                      cursor: "pointer",
                      borderBottom: "1px solid var(--border-light)",
                      background: n.readAt ? "var(--bg-surface)" : "var(--bg-tinted)",
                    }}
                    onClick={() => {
                      setAsideOpened(false);
                      handleNotifClick(n);
                    }}
                  >
                    <Group gap="xs" align="flex-start" wrap="nowrap">
                      <Text size="lg" style={{ lineHeight: 1 }}>
                        {n.type === "voice_report" ? "🚩" : n.type === "reply" ? "💬" : n.type === "mention" ? "📢" : "🔔"}
                      </Text>
                      <div style={{ minWidth: 0 }}>
                        <Text size="sm" c="inherit" style={{ wordBreak: "break-word" }}>
                          <b>{n.actorName}</b>
                          {n.type === "voice_report" ? " が通報しました（ボイスルーム）" : n.type === "reply" ? (n.onOwnPost === false ? " が、あなたも返信した投稿に返信しました" : " があなたの投稿に返信しました") : n.type === "mention" ? " があなたをメンションしました" : " からのお知らせ"}
                        </Text>
                        {n.text ? (
                          <Text size="xs" c="dimmed" lineClamp={2}>
                            「{n.text}」
                          </Text>
                        ) : null}
                        <Text size="xs" c="gray">
                          {new Date(n.createdAt).toLocaleString("ja-JP")}
                        </Text>
                      </div>
                    </Group>
                  </Box>
                ))
              )}
            </ScrollArea.Autosize>
          </Paper>

          <Paper p="sm" radius="md" withBorder shadow="xs">
            <Group justify="space-between" align="center" mb={4} wrap="nowrap">
              <Group gap={6} align="center" wrap="nowrap">
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  stroke="none"
                  color="var(--text-green)"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="5" />
                </svg>
                <Text fw={700} size="sm">
                  オンライン
                </Text>
              </Group>
              {onlineMembers.length > 0 && (
                <Text size="xs" c="dimmed">
                  {onlineActive.length}人
                </Text>
              )}
            </Group>
            {onlineMembers.length === 0 ? (
              <Text size="xs" c="dimmed">
                現在オンラインのメンバーはいません。
              </Text>
            ) : (
              <Stack gap={4}>
                {onlineActive.length === 0 && (
                  <Text size="xs" c="dimmed">
                    いまアクティブな人はいません。
                  </Text>
                )}
                {/* アクティブ（緑のドット）の人だけ出し、離席中・状態不明の人は「ほか N 人」に畳む（既定は閉じる）。
                    2026-11-08 オーナー「アクティブな人以外は表示しないでいい気がします。もしくは折りたためるように」 */}
                {(onlineOthersOpen ? [...onlineActive, ...onlineOthers] : onlineActive).map((m) => {
                  const isSelf = !!auth && m.userId === auth.userId;
                  // Three states, because "we don't know" is not the same as
                  // "in front" (drikin 2026-09-23: 「僕以外全員アクティブとは
                  // 考えられない」 — the panel was claiming everyone was active
                  // because a client that never reports was rendered as active).
                  //
                  // Opacity alone was not readable enough (drikin: 「半透明と
                  // アクティブの人の見た目の差があんまりわからない」), so the
                  // states differ on two axes:
                  //   active (true)  → green filled dot + full opacity
                  //   unknown (null) → hollow grey dot + opacity 0.75
                  //   away (false)   → hollow grey dot + opacity 0.4
                  // The dot is the signal. Bold was tried as a second cue but
                  // drikin dropped it once the dot landed (「アクティブは緑の
                  // ドットがあるんで、太字でなくて通常文字で大丈夫そうです」) —
                  // the dot alone reads clearly, and uniform weight keeps the
                  // list calm.
                  const isActive = m.visible === true;
                  const isAway = m.visible === false;
                  const opacity = isActive ? 1 : isAway ? 0.4 : 0.75;
                  const title = isAway
                    ? "タブは開いていますが離席中"
                    : isActive
                    ? "オンラインでチャット"
                    : "オンライン（タブの状態は未取得）";
                  return (
                    <UnstyledButton
                      key={m.userId}
                      title={title}
                      onClick={() => openChatMention(m.name || "")}
                      style={{
                        display: "block",
                        width: "100%",
                        textAlign: "left",
                        borderRadius: 8,
                        padding: "3px 4px",
                        cursor: "pointer",
                        opacity,
                        transition: "opacity 0.2s ease",
                      }}
                    >
                      <Group
                        gap={8}
                        align="center"
                        wrap="nowrap"
                        style={{ minWidth: 0 }}
                      >
                        <SafeAvatar src={m.avatar} initial={m.name || ""} size="sm" />
                        {/* Presence dot: filled green when the tab is confirmed
                            in front, hollow grey otherwise. Fixed width so the
                            names stay aligned across all three states. */}
                        <Box
                          aria-hidden="true"
                          style={{
                            flex: "0 0 auto",
                            width: 8,
                            height: 8,
                            borderRadius: "50%",
                            background: isActive ? "var(--text-green)" : "transparent",
                            border: isActive
                              ? "none"
                              : "1.5px solid var(--mantine-color-gray-5)",
                          }}
                        />
                        <Text
                          size="sm"
                          truncate
                          style={{ minWidth: 0 }}
                        >
                          {m.name || ""}
                          {isSelf && (
                            <Text span c="green" fw={600}>
                              （あなた）
                            </Text>
                          )}
                        </Text>
                      </Group>
                    </UnstyledButton>
                  );
                })}
                {onlineOthers.length > 0 && (
                  <UnstyledButton
                    onClick={() => setOnlineOthersOpen((v) => !v)}
                    aria-expanded={onlineOthersOpen}
                    style={{ fontSize: "0.75rem", color: "var(--text-muted)", padding: "3px 4px", textAlign: "left" }}
                    data-cx="online-others-toggle"
                  >
                    {onlineOthersOpen ? "▾ 離席中などを隠す" : `▸ ほか ${onlineOthers.length} 人（離席中など）`}
                  </UnstyledButton>
                )}
              </Stack>
            )}
          </Paper>

          {/* ピン留め・ホットトピック: 一旦隠す（SHOW_RIGHT_EXTRAS） */}
          {SHOW_RIGHT_EXTRAS && (
          <>
          <Paper p="sm" radius="md" withBorder shadow="xs">
            <Group justify="space-between" align="center" mb={4} wrap="nowrap">
              <Group gap={6} align="center" wrap="nowrap">
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  stroke="none"
                  color="var(--text-green)"
                  aria-hidden="true"
                >
                  <path d="M12 17v5" />
                  <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z" />
                </svg>
                <Text fw={700} size="sm">
                  ピン留め
                </Text>
              </Group>
              {pinnedLoading && <Loader size="xs" color="green" />}
            </Group>
            {!pinnedLoading && pinnedPosts.length === 0 ? (
              <Text size="xs" c="dimmed">
                ピンはありません。自分の投稿の右上にあるピンアイコンから、その投稿を24時間ピン留めできます。
              </Text>
            ) : (
              <Stack gap={6}>
                {pinnedPosts.map((p) => (
                  <PinnedCard
                    key={p.id}
                    post={p}
                    onOpen={scrollToPinnedPost}
                    onUnpin={handlePin}
                    canUnpin={!!auth && p.isAuthor}
                    loading={scrollingPostId === p.id}
                  />
                ))}
              </Stack>
            )}
          </Paper>

          <Paper p="sm" radius="md" withBorder shadow="xs">
            <Group justify="space-between" align="center" mb={4} wrap="nowrap">
              <Group gap={6} align="center" wrap="nowrap">
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  stroke="none"
                  color="var(--text-green)"
                  aria-hidden="true"
                >
                  <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z" />
                </svg>
                <Text fw={700} size="sm">
                  ホットトピック
                </Text>
              </Group>
              {hotLoading && <Loader size="xs" color="green" />}
            </Group>
            {!hotLoading && hotPosts.length === 0 ? (
              <Text size="xs" c="dimmed">
                直近1週間で盛り上がっている投稿はまだありません。
              </Text>
            ) : (
              <Stack gap={6}>
                {hotPosts.map((p) => (
                  <HotTopicCard
                    key={p.id}
                    post={p}
                    onOpen={scrollToPinnedPost}
                    loading={scrollingPostId === p.id}
                  />
                ))}
              </Stack>
            )}
          </Paper>
          </>
          )}
          </Stack>
        </ScrollArea>
      </AppShell.Aside>

      {/* Main: feed or episodes */}
      <AppShell.Main
        data-cx="main"
        style={{ background: "var(--bg-primary)", minHeight: "100vh" }}
        onClick={(e) => {
          // In thread view, tapping the wide left/right margin (or any area
          // outside the post cards/controls) returns to the timeline.
          if (!threadPost) return;
          const t = e.target as HTMLElement;
          if (t.closest(".mantine-Card-root, button, a, input, textarea, img, label")) return;
          closeThread();
        }}
      >
        <PullToRefresh
          // Chat view is excluded: the chat list scrolls internally while the
          // window is frozen at scrollY=0 (see the freeze effect above), so the
          // gesture's `window.scrollY > 0` guard never trips and every attempt
          // to scroll the chat was read as a pull — drikin 2026-09-23: "チャットに
          // 切り替えたときにスクロールしようとすると引っ張りリロードになっちゃう".
          // There is nothing to refresh in the chat view anyway.
          active={
            !threadPost &&
            isCenterView &&
            !chatView &&
            !editingPost &&
            !deleteTarget &&
            !linkModal.open
          }
          onRefresh={pullRefresh}
        />
        <div
          className="mx-auto px-1 py-4 sm:px-6 sm:py-6"
          // ★ タイムライン列の幅（drikin 2026-09-25「タブレットとかである程度
          //   画面が広いけどそこまで大きくない時に文字サイズ拡大するとメイン
          //   タイムラインが狭くなりすぎるので適切にサイドバーを扱って
          //   タイムラインの幅を確保してほしい」／「縦長のときかなりひどい」）。
          //
          //   640px 固定だと、サイドバーが太った分だけ相対的に狭くなる。
          //   実測（1024px 幅・文字150%）: 列の右端が 997px まで押され、
          //   余白が 27px しか残らなかった。
          //
          //   ★ 縦長（820px 幅）では別の問題が出た。列が使える幅を全部使うので
          //     `mx-auto` に余白が残らず、**右端が画面に張り付く**（実測
          //     gapR=0）。左にはサイドバーがあるのに右には何もないので、
          //     見た目が大きく崩れる。
          //
          //   そこで「左右に最低限のガター」を確保する。ただし列自身が
          //   `px-6`（24px）の padding を持っているので、ガターを常に引くと
          //   **二重に引かれて列が狭くなる**（実測: 1440px で 690px 使えるのに
          //   658px になっていた）。
          //
          //   ガターが要るのは「列が使える幅をほぼ使い切る」ときだけ。
          //   使える幅が 720px + ガター以上あるなら、720px のまま中央に置けば
          //   自然に余白ができる。`min()` に 720px を先に書くことで、
          //   広い画面では 720px が勝ち、狭い画面ではガター付きの値が勝つ。
          // ★ スマホでは画面幅をほぼ使い切る（drikin 2026-09-28「全体にも
          //   スマホでは横幅いっぱい活かした方が情報密度上がる」）。
          //
          //   実測（390px、修正前）: main 390 → ラッパー `mx-auto` の左右
          //   16px ずつ + `px-3` の左右 12px ずつで、列は 334px。さらに
          //   グループの緑バー3px + paddingLeft 12px が乗って、カードは
          //   319px しか使えていなかった（画面の 82%）。
          //
          //   狭い画面ではガターを最小にする。`sm:` からは従来どおり
          //   720px 上限 + 32px ガターで、広い画面の見た目は変えない。
          //
          //   ★ ガターは CSS 変数で切り替える。固定値 8px にすると 820px の
          //     縦長タブレットでも 4px しか残らず、右端が画面に張り付く
          //     （実測: rightGap=4）。640px 未満だけ 8px にする。
          style={{ maxWidth: "min(720px, calc(100% - var(--bguru-col-gutter, 32px)))" }}
        >
          {isCenterView && (
            <Stack gap="md">
              {/* Tab switcher: タイムライン / チャット (home feed root only). */}
              {showNavTabs && (
                <Box
                  data-cx="navtabs"
                  // 左サイドバーが出る幅（sm 以上）では、同じ切り替えをサイドバーのタイムラインの下に並べるので出さない（2026-11-08 オーナー）。
                  hiddenFrom="sm"
                  style={{
                    // ★ スクロールで流れ去る（drikin 2026-09-27「いっそこれらも
                    //   スクロールアウトして良い」）。
                    //
                    //   これまで sticky でヘッダー直下に貼っていたが、ヘッダーが
                    //   自動的に隠れるようになると「ヘッダーだけ消えてタブが残る」
                    //   という中途半端な状態になり、レイアウトが破綻して見えた。
                    //   タブとフィルターも一緒に流れ去れば、その状態自体が
                    //   存在しなくなる。sticky の基準を追従させる複雑さも消える。
                    position: "relative",
                    // Pin the bar directly under the header (56px), with no gap.
                    //
                    // The bar used to rest at 80px (pushed down by the 16px
                    // `py-4` on the column wrapper) and snap to 56px on the first
                    // scroll — a 24px jump that made every tab switch look jittery
                    // (drikin 2026-09-23). Pinning it at 80px removed the jump but
                    // left a 24px strip above the bar where scrolled content
                    // showed through (drikin: 「スクロールしたコンテンツがタブの
                    // 裏側に見えて変」).
                    //
                    // 56px is the right anchor: flush against the header, so
                    // there is no gap, and the bar is already there before any
                    // scroll — so it never moves either. The negative margin
                    // cancels the wrapper's top padding so the bar starts at 56px
                    // instead of 80px; the padding is re-added below the bar so
                    // the content keeps its breathing room.
                    // Cancel the wrapper's top padding (24px at sm:py-6) so the
                    // bar starts flush at 56px instead of 80px. Measured: -16
                    // left it at 64px, so the full 24px is needed.
                    //
                    // ★ -24. The wrapper is `py-4` (16px) on mobile, so the
                    //   Stack starts at 56 + 16 = 72px; -24 lands the bar's top
                    //   at 48px. That is 8px above the header's bottom edge, so
                    //   the bar's own paddingTop (16px) is what puts the
                    //   SegmentedControl at the right visual distance — the
                    //   "flush" requirement is about the CONTROL, not the box.
                    marginTop: "calc(-1 * var(--bguru-col-pad-top, 24px))",
                    zIndex: 60,
                    background: "var(--bg-primary)",
                    // ★ 上下の余白を均等にする（drikin 2026-09-25「タイムラインの
                    //   タブと部活動のフィルターが近いので、タブをもう少し上に
                    //   あげて上下の余白を均等にする」）。
                    //
                    //   実測（390px 幅、修正前）: タブバー 56→120（高さ64）、
                    //   SegmentedControl 80→116（高さ36）。上 24px / 下 4px で
                    //   上が20px 広く、下は部活バーまで 4px しかなかった。
                    //
                    //   ★ 「上下の余白」は2つの意味がある。両方を揃える:
                    //     (1) タブバー自身の padding → 8px / 8px
                    //     (2) 見た目の間隔（ヘッダ罫線→タブ、タブ→部活チップ）
                    //         → どちらも 16px
                    //
                    //   (2) は padding だけでは決まらない。ヘッダの罫線は
                    //   ヘッダの下端（56px）にあり、タブバーの上端も 56px なので、
                    //   paddingTop がそのまま「罫線からの距離」になる。一方
                    //   下側はタブバーの paddingBottom に加えて部活バーの
                    //   marginTop も効く。実測で上 9px / 下 16px と非対称に
                    //   なったので、paddingTop を 16px にして揃えた。
                    //
                    //   ★ タブバーの高さは SegmentedControl の実寸（36px）で決まる。
                    //     padding から逆算できないので、変えたら必ず実測すること。
                    //
                    //   ★ tochi 2026-09-27 の j/k 重なり対策で paddingBottom を
                    //     8 → 16 にした。理由: 部活バーは `top: ヘッダ+60px` に
                    //     貼り付くので、**タブバーの下端がその 60px と一致して
                    //     いないと、休位置と貼付位置がずれる**。ずれると j/k の
                    //     オフセットがどちらか一方でしか合わない。
                    //     16px にするとタブバー下端 = 116px = 部活バーの sticky top
                    //     になり、位置が一意に決まる。見た目の間隔も 16px で揃う。
                    // ★ 21, with marginTop -24.
                    //
                    //   Measured on the live build (390px, 2026-09-27):
                    //     marginTop -24 + paddingTop 24 → bar top=56, above=24 / below=16
                    //     marginTop -24 + paddingTop 20 → bar top=56, above=12 / below=16
                    //     marginTop -24 + paddingTop 16 → bar top=56, above=8  / below=16
                    //     marginTop -28 + paddingTop 24 → bar top=52, above=12 / below=16
                    //     marginTop -32 + paddingTop 24 → bar top=48, above=8  / below=16
                    //
                    //   marginTop anchors the bar's top edge, and -24 is the ONLY
                    //   value that lands it at 56px (flush under the header).
                    //   paddingTop places the CONTROL inside the bar; above is
                    //   linear in it (slope 1.5): 16→8, 20→12, 24→24.
                    //
                    //   above=16 therefore needs paddingTop ≈ 21.
                    //
                    //   ★ These two knobs interact — never change one without
                    //     re-measuring on the live build.
                    //
                    //   ★★ marginTop must be RESPONSIVE. The column wrapper is
                    //     `py-4` (16px) on mobile and `sm:py-6` (24px) from
                    //     640px up, so the Stack starts at 56+16=72px on a phone
                    //     and 56+24=80px on a desktop. A single -24 anchors the
                    //     bar at 56px on desktop but at 48px on mobile — 8px
                    //     under the header (measured at 390px: tabBarTop=48,
                    //     gap=-8). Cancel exactly the wrapper's own padding.
                    //
                    //   ★★ paddingTop is simply the visual gap: above = paddingTop.
                    //     The earlier "above = paddingTop - 8" reading was an
                    //     artifact of marginTop being wrong — the bar's top edge
                    //     was 8px too high, so the control looked 8px closer to
                    //     the header than the padding said. With marginTop
                    //     anchoring the bar at 56px, 16 gives above=16 / below=16.
                    paddingTop: 16,
                    paddingBottom: 16,
                    display: "flex",
                    justifyContent: "center",
                  }}
                >
                  <SegmentedControl
                    size="sm"
                    fullWidth={false}
                    value={feedTab}
                    onChange={switchFeedTab}
                    data={[
                      { label: "タイムライン", value: "timeline" },
                      {
                        label: (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }} title="お気に入り">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-label="お気に入り">
                              <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                            </svg>
                            {favoriteIds.size > 0 && (
                              <span style={{ opacity: 0.6, fontSize: "0.6875rem", fontWeight: 500 }}>
                                {favoriteIds.size}
                              </span>
                            )}
                          </span>
                        ),
                        value: "fav",
                      },
                      {
                        label: (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }} title="ブックマーク">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-label="ブックマーク">
                              <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
                            </svg>
                            {bookmarkIds.size > 0 && (
                              <span style={{ opacity: 0.6, fontSize: "0.6875rem", fontWeight: 500 }}>
                                {bookmarkIds.size}
                              </span>
                            )}
                          </span>
                        ),
                        value: "bm",
                      },
                      {
                        label: (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                            チャット
                            {onlineMembers.length > 0 && (
                              <span style={{ opacity: 0.6, fontSize: "0.6875rem", fontWeight: 500 }}>
                                {onlineMembers.length}人在線
                              </span>
                            )}
                            {chatUnread > 0 && (
                              <span
                                style={{
                                  minWidth: 18,
                                  height: 18,
                                  borderRadius: 9,
                                  padding: "0 5px",
                                  background: "#e03131",
                                  color: "#fff",
                                  fontSize: "0.6875rem",
                                  fontWeight: 700,
                                  lineHeight: "18px",
                                  textAlign: "center",
                                  display: "inline-block",
                                }}
                              >
                                {chatUnread > 99 ? "99+" : chatUnread}
                              </span>
                            )}
                          </span>
                        ),
                        value: "chat",
                      },
                      ...(dmEnabled ? [{ label: <DmTabLabel />, value: "dm" }] : []),
                    ].filter((t) => !(macApp && t.value === "chat"))}
                  />
                </Box>
              )}

              {/* モバイル部活バー: タイムライン上部に常設する横スクロールの部活チップ。
                  drikin 2026-09-25「Discord の代替になるように、UX を含めて検討してほしい」
                  → 実測でモバイルは部活の切替に 2 タップ（メニューを開く→選ぶ）必要で、
                  しかもメニューが全画面を覆うため投稿を読みながら切り替えられなかった。
                  Discord はチャンネルリストが常時見えていて 1 タップ。ここでは lg 未満
                  （左サイドバーが出ない幅）でのみ表示し、1 タップで切り替えられるようにする。
                  左サイドバーがある幅では同じものが既に見えているので出さない（情報の重複を避ける）。 */}
              {/* ★ 2026-11-08 オーナー「一旦ウェブ上のタイムラインにある部活フィルターも非表示にしてみて、
                  みんなの反応を見ます」→ CLUB_BAR_ENABLED で隠す（戻すときは true に）。
                  部活で絞るのは左サイドバー（スマホはメニュー）の「部活」から、NG ワードは ⚙ 設定から。 */}
              {CLUB_BAR_ENABLED && showNavTabs && !chatView && !dmCenter && (
                <Box
                  data-cx="clubbars"
                  style={{
                    // タブバーの直下に貼る。タブバーは top:56px から始まり
                    // 高さ 68px（実測: 56→124）なので、その下端 124px に合わせる。
                    //
                    // ★ タブバーの高さは SegmentedControl の実寸（36px）+ 上下
                    //   padding（16+16）で決まる。padding から逆算できないので、
                    //   タブバーの余白を変えたらここも必ず実測して直すこと。
                    //   当初 `+40px` と書いて 24px 潜り込んだ（実測 gap=-24）。
                    //
                    //   ★ この `+68px` はタブバーの実寸と**必ず一致**させる。
                    //     一致していないと部活バーの休位置と貼付位置がずれ、
                    //     j/k ジャンプがどちらかで潜り込む（tochi 2026-09-27）。
                    //
                    //   ★ ヘッダーが自動的に隠れたら、タブバーごと上に詰める
                    //     （drikin 2026-09-27）。ヘッダーが 56px スライドする
                    //     ので、その分だけ sticky の基準も上げる。
                    // ★ タブバーと同じくスクロールで流れ去る（drikin 2026-09-27
                    //   「いっそこれらもスクロールアウトして良い」）。sticky を
                    //   やめたので、タブバーの高さに追従させる必要も消えた。
                    position: "relative",
                    zIndex: 59,
                    background: "var(--bg-primary)",
                    // ★ tochi 2026-09-27「jkのショートカットで投稿をジャンプ…投稿と、
                    //   タブが少し重なってしまう」の根本原因。
                    //
                    //   親の `Stack gap="md"` がタブバーと部活バーの間に **16px の
                    //   隙間**を作っていた。そのため部活バーは
                    //     貼り付く前: 132→165（隙間のぶん下にいる）
                    //     貼り付いた後: 116→150（top に張り付く）
                    //   と **15px 動く**。ジャンプのオフセットはどちらか一方しか
                    //   満たせないので、必ずどちらかで潜り込む。
                    //
                    //   隙間を消して「休んでいるとき = 貼り付いたとき」にすれば、
                    //   位置が一意に決まり、オフセットも1つの値で足りる。
                    //
                    //   ★ 親の `Stack gap="md"` は **margin では消えない**。
                    //     Mantine の Stack は子に `margin-top` を当てるのではなく
                    //     `gap` で間隔を作るので、`marginTop: 0` では詰まらない
                    //     （実測: 休位置 140 / 貼付位置 124 で 16px ずれたまま）。
                    //     負の margin で打ち消す。
                    marginTop: -16,
                    paddingBottom: 6,
                    // 横スクロールのみ。縦の引っ張りリロードに取られないようにする。
                    overflowX: "auto",
                    overflowY: "hidden",
                    overscrollBehaviorX: "contain",
                    WebkitOverflowScrolling: "touch",
                    scrollbarWidth: "none",
                    display: "flex",
                    gap: 6,
                    alignItems: "center",
                  }}
                >
                  <ClubChip label="すべて" active={clubFilter === null} onClick={() => selectClub(null)} />
                  {orderedClubKeys.map((k) => (
                    <ClubChip
                      key={k}
                      label={clubLabel(k) ?? k}
                      activity={clubActivity[k] ?? 0}
                      pinned={pinnedClubSet.has(k)}
                      active={clubFilter === k}
                      onClick={() => selectClub(k)}
                    />
                  ))}
                  <ClubChip label="未設定" active={clubFilter === CLUB_UNSET} onClick={() => selectClub(CLUB_UNSET)} />
                  <ClubChip label="NG ワード・ミュート・ブロック…" active={false} onClick={() => setMutedWordsOpen(true)} />
                </Box>
              )}

              {/* ✉️ DM はチャットと同じく中央に（2026-11-08 オーナー「DMもチャット欄と同様に、中央に表示してください」）。
                  ✕ で閉じると元の画面（タイムライン・チャット）に戻る。 */}
              {dmCenter ? (
                <div key="dm-main" data-cx="dm-main" className="bguru-chat-view bguru-main-fade" style={{ display: "flex", flexDirection: "column", overflow: "hidden" }}>
                  <DmChatKitProvider value={dmChatKit}>
                    <DmPane />
                  </DmChatKitProvider>
                </div>
              ) : showChatView ? (
                chatPaneEl
              ) : (
              <>
              {/* Topmost date separator — rendered above the "+" composer so the
                  timeline opens with 日付 → プラス (feed only). TimelineFeed skips
                  its own duplicate via skipFirstDate. */}
              {activeNav === "feed" && !threadPost && !searchActive && topDateKey && (
                /* mt=0: タブ直下をチャット表示時と同じ高さで開始する（タブ位置が
                   チャットより下に見える報告の修正）。Stack の gap md(16px) のみが上に残る */
                <Group align="center" mt={0} mb={4}>
                  <Divider style={{ flex: 1 }} />
                  <Badge
                    size="lg"
                    variant={topDateKey === jstDateKey(new Date().toISOString()) ? "filled" : "light"}
                    color={topDateKey === jstDateKey(new Date().toISOString()) ? "green" : "gray"}
                    radius="xl"
                    style={{ textTransform: "none", fontWeight: 600 }}
                  >
                    {jstDateLabel(topDateKey)}
                    {topDateKey === jstDateKey(new Date().toISOString()) ? "（今日）" : ""}
                  </Badge>
                  <Divider style={{ flex: 1 }} />
                </Group>
              )}
              {/* Composer (hidden on gallery/news? show only on home feed, and not during search).
                  Collapsed to a small "+" by default to keep the timeline clean; click expands into the full form. */}
              {activeNav === "feed" && !threadPost && !searchActive && (
                composerOpen ? (
                  <ComposerPaper
                    auth={auth}
                    avatarSrc={avatarSrc}
                    displayName={displayName}
                    mentionMembers={mentionMembers}
                    uploadImages={uploadImages}
                    uploadVideo={uploadVideo}
                    uploadAudio={uploadAudio}
                    onPublish={publishComposer}
                    defaultClub={clubFilter}
                    onClose={() => setComposerOpen(false)}
                    onPreviewImage={openPreview}
                    onReplyTo={(postId) => {
                      // 重複警告から「元の投稿に返信する」を選んだ場合。
                      // 既存の返信導線（openThreadReply）に乗せる — 返信の
                      // 経路を2本にすると片方だけ直す事故が起きる。
                      setComposerOpen(false);
                      openThreadReply(postId);
                    }}
                  />
                ) : (
                  // X のように入力欄を最初から出しておく（2026-11-08 オーナー「投稿：タイムラインの一番上に入力窓をもう出しちゃう」）。
                  // 押す・フォーカスすると、写真や部活の選べる今までの入力欄に広がる（入力欄は自動でフォーカスされる）。
                  <Paper
                    p="sm"
                    radius="md"
                    withBorder
                    shadow="xs"
                    data-cx="composer-collapsed"
                    style={{ cursor: "text" }}
                    onClick={() => setComposerOpen(true)}
                  >
                    <Group gap="sm" wrap="nowrap" align="center">
                      <Avatar src={avatarSrc} alt={displayName} radius="xl" size="md" color="green">
                        {displayName.charAt(0).toUpperCase()}
                      </Avatar>
                      <UnstyledButton
                        aria-label="新しい投稿を作成"
                        onFocus={() => setComposerOpen(true)}
                        style={{
                          flex: 1,
                          minWidth: 0,
                          textAlign: "left",
                          padding: "8px 12px",
                          borderRadius: 999,
                          border: "1px solid var(--border-default)",
                          background: "var(--bg-subtle)",
                          color: "var(--text-muted)",
                          fontSize: "0.9375rem",
                        }}
                      >
                        今なにしてる？
                      </UnstyledButton>
                      <Button color="green" radius="xl" size="sm" onClick={() => setComposerOpen(true)} leftSection={<BarkIcon size={14} color="currentColor" />}>
                        吠える
                      </Button>
                    </Group>
                  </Paper>
                )
              )}

              {/* Section title (hidden during search — search has its own header) */}
              {searchActive && !threadPost && (
                <Group justify="space-between" align="center">
                  <Text fw={700} size="sm" c="inherit">
                    検索結果: {feedPosts.length}件
                  </Text>
                  <Button
                    variant="subtle"
                    size="xs"
                    color="gray"
                    onClick={() => setSearchQuery("")}
                  >
                    検索をクリア
                  </Button>
                </Group>
              )}
              {activeNav !== "feed" && !searchActive && (
                <Title order={3} c="inherit">
                  {activeNav === "gallery"
                    ? "🖼️ ギャラリー"
                    : activeNav === "news"
                    ? "📰 記事"
                    : "🎧 エピソード"}
                </Title>
              )}

              {/* Profile timeline (avatar/name click) */}
              {profileUserId ? (
                <ProfileView
                  renderReactionBar={renderReactionBar}
                  profile={profileData}
                  posts={profilePosts}
                  loading={profileLoading}
                  hasMore={profileHasMore}
                  isOwn={!!profileData?.isSelf}
                  auth={auth}
                  avatarSrc={avatarSrc}
                  mentionMembers={mentionMembers}
                  searchQuery={searchActive ? searchQuery : undefined}
                  onClose={closeProfile}
                  onToggleMute={toggleProfileMute}
                  onUnblock={unblockProfile}
                  onLoadMore={loadMoreProfile}
                  onEdit={openEditProfile}
                  onOpenThread={openThread}
                  onOpenThreadReply={openThreadReply}
                  onReply={openThreadReply}
                  onWhisper={toggleWhisper}
                  onEditPost={openEdit}
                  onDelete={setDeleteTarget}
                  onPin={handlePin}
                  onPreview={openPreview}
                  onOpenProfile={openProfile}
                  onVotePoll={handleVotePoll}
                  onEditPoll={handleEditPoll}
                  onSetClub={handleSetClub}
                  onOpenClub={selectClub}
                  onToggleFavorite={auth ? toggleFavoriteFor : undefined}
                  onToggleBookmark={auth ? toggleBookmarkFor : undefined}
                  onQuoteToChat={auth ? quotePostToChat : undefined}
                  onSendToNeta={auth ? openNeta : undefined}
                />
              ) : feedLoading ? (
                <Text c="dimmed">読み込み中…</Text>
              ) : feedPosts.length === 0 ? (
                favView ? (
                  /* お気に入りタブの空状態: 機能の発見導線（どのタブから付けるか伝える） */
                  <Stack gap="sm" align="center" py="xl">
                    <Text c="dimmed" size="sm">
                      まだお気に入りがいません。
                    </Text>
                    <Text c="dimmed" size="xs">
                      タイムラインで気になる人を見つけたら、名前の横の ☆ をタップすると
                      その人だけの投稿がここに集まります。
                    </Text>
                    <Button
                      variant="light"
                      color="yellow"
                      size="xs"
                      onClick={() => {
                        // SegmentedControl の onChange と同じ処理を直接実行
                        favViewRef.current = false;
                        setFavView(false);
                        loadFeed();
                      }}
                    >
                      タイムラインへ
                    </Button>
                  </Stack>
                ) : bmView ? (
                  /* ブックマークタブの空状態 */
                  <Stack gap="sm" align="center" py="xl">
                    <Text c="dimmed" size="sm">
                      ブックマークはまだありません。
                    </Text>
                    <Text c="dimmed" size="xs">
                      気になった投稿の右上の 🔖 をタップすると保存でき、
                      あとでここから見返せます。
                    </Text>
                    <Button
                      variant="light"
                      color="blue"
                      size="xs"
                      onClick={() => {
                        bmViewRef.current = false;
                        setBmView(false);
                        loadFeed();
                      }}
                    >
                      タイムラインへ
                    </Button>
                  </Stack>
                ) : feedError ? (
                  <Stack gap="xs" align="flex-start">
                    <Text c="dimmed">投稿を読み込めませんでした。通信の状態を確かめて、もう一度お試しください。</Text>
                    <Button size="xs" variant="light" onClick={() => void pullRefresh()}>
                      再読み込み
                    </Button>
                  </Stack>
                ) : (
                <Text c="dimmed">
                  {searchActive
                    ? `「${searchQuery}」に一致する投稿は見つかりませんでした`
                    : activeNav === "gallery"
                    ? "画像付きの投稿がまだありません"
                    : activeNav === "news"
                    ? "リンク付きの記事がまだありません"
                    : activeNav === "episodes"
                    ? "エピソードの投稿がまだありません"
                    : "投稿がまだありません。最初の投稿をしてみましょう！"}
                </Text>
                )
              ) : threadPost ? (
                /* ---- Thread view: timeline filtered to one post + replies ---- */
                <Stack gap="md">
                  <Group justify="space-between" gap="xs" mb="xs">
                    <Button
                      variant="subtle"
                      size="xs"
                      onClick={closeThread}
                      leftSection={<span style={{ fontSize: "0.75rem" }}>←</span>}
                      color="gray"
                    >
                      タイムラインに戻る
                    </Button>
                    {threadNotify?.postId === threadPost.id && (
                      <ThreadMuteButton
                        postId={threadPost.id}
                        // 返信したばかりなら、もう知らせる側（次に開くまで待たせない）。
                        notify={{ ...threadNotify.n, following: threadNotify.n.following || threadReplies.some((r) => r.isAuthor && r.id > 0) }}
                        // 保存中に別の投稿へ移っていたら、そちらのボタンは変えない。
                        onChange={(n) => setThreadNotify((prev) => (prev?.postId === threadPost.id ? { postId: threadPost.id, n } : prev))}
                      />
                    )}
                  </Group>
                  {threadLoading ? (
                    <Text c="dimmed">読み込み中…</Text>
                  ) : (
                    <>
                      {/* Root post */}
                      {threadPost && (
                        <PostCard
                          post={threadPost}
                          auth={auth}
                          mentionMembers={mentionMembers}
                          avatarSrc={avatarSrc}
                          isThreadRoot
                          showReplyButton={false}
                          reactionBar={renderReactionBar(threadPost.id)}
                          onOpenThread={openThread}
                          onOpenThreadReply={openThreadReply}
                                  onReply={openThreadReply}
                          onWhisper={submitWhisperThread}
                          onEdit={openEdit}
                          onDelete={setDeleteTarget}
                          onPin={handlePin}
                          onPreview={openPreview}
                          onOpenProfile={openProfile}
                          onVotePoll={handleVotePoll}
                          onEditPoll={handleEditPoll}
                          onSetClub={handleSetClub}
                          onOpenClub={selectClub}
                          onToggleFavorite={auth ? toggleFavoriteFor : undefined}
                          onToggleBookmark={auth ? toggleBookmarkFor : undefined}
                          onQuoteToChat={auth ? quotePostToChat : undefined}
                          onSendToNeta={auth ? openNeta : undefined}
                        />
                      )}

                      {/* Replies in chronological order */}
                      {threadReplies.length > 0 && <Divider label="返信" labelPosition="left" />}
                      {threadReplies.map((rep) => (
                        <Box key={rep.id} data-reply-id={rep.id}>
                        <PostCard
                          post={rep}
                          auth={auth}
                          mentionMembers={mentionMembers}
                          avatarSrc={avatarSrc}
                          showReplyButton={false}
                          reactionBar={renderReactionBar(rep.id, true)}
                          onOpenThread={openThread}
                          onOpenThreadReply={openThread}
                                  onReply={openThread}
                          onEdit={openEdit}
                          onDelete={setDeleteTarget}
                          onPin={handlePin}
                          onPreview={openPreview}
                          onOpenProfile={openProfile}
                          onToggleFavorite={auth ? toggleFavoriteFor : undefined}
                          onToggleBookmark={auth ? toggleBookmarkFor : undefined}
                          onQuoteToChat={auth ? quotePostToChat : undefined}
                          onSendToNeta={auth ? openNeta : undefined}
                        />
                        </Box>
                      ))}
                      {threadReplies.length === 0 && (
                        <Text size="sm" c="dimmed">
                          まだ返信がありません。
                        </Text>
                      )}

                      {/* Reply box inside thread — always visible so a reply is
                          always possible without hunting for a button */}
                      <Paper p="sm" radius="md" withBorder>
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            submitThreadReply();
                          }}
                        >
                          <MentionTextarea
                            autosize
                            minRows={2}
                            placeholder={`${threadPost.authorName || "この投稿"} に返信…${enterSends ? `（${SEND_HINT}）` : ""}`}
                            value={replyText}
                            onChange={setReplyText}
                            mb="xs"
                            onPaste={(e) => {
                              const files = imagesFromPaste(e);
                              if (files) {
                                e.preventDefault();
                                onThreadReplyPick(files);
                              }
                            }}
                            onDropImages={onThreadReplyPick}
                            // Enter（物理キーボード）で吠える。うなるは「うなる」ボタン（docs/composer-keys.md）。
                            onSend={() => void submitThreadReply()}
                          />
                          {threadReplyImages.length > 0 && (
                            <Group gap="xs" mb="xs">
                              {threadReplyImages.map((src, i) => (
                                <Box key={i} style={{ position: "relative" }}>
                                  <Image
                                    src={mediaSized(src, 320)}
                                    width={56}
                                    height={56}
                                    fit="contain"
                                    radius="md"
                                    loading="lazy"
                                    decoding="async"
                                    style={{ cursor: "pointer" }}
                                    onClick={() => openPreview(src, threadReplyImages)}
                                  />
                                  <ActionIcon
                                    size="sm"
                                    variant="filled"
                                    color="red"
                                    radius="xl"
                                    style={{ position: "absolute", top: -6, right: -6 }}
                                    onClick={() => removeThreadReplyImage(i)}
                                  >
                                    ×
                                  </ActionIcon>
                                </Box>
                              ))}
                            </Group>
                          )}
                          {threadReplyAudio && (
                            <Box mb="xs" style={{ position: "relative", width: "100%", maxWidth: 320 }}>
                              <audio
                                src={threadReplyAudio}
                                controls
                                preload="metadata"
                                style={{ width: "100%", display: "block", borderRadius: 8 }}
                              />
                              <ActionIcon
                                size="sm"
                                variant="filled"
                                color="red"
                                radius="xl"
                                style={{ position: "absolute", top: -6, right: -6 }}
                                onClick={removeThreadReplyAudio}
                              >
                                ×
                              </ActionIcon>
                            </Box>
                          )}
                          {threadReplyVideo && (
                            <Box mb="xs" style={{ position: "relative", width: "100%", maxWidth: 320 }}>
                              <video
                                src={threadReplyVideo}
                                controls
                                playsInline
                                preload="metadata"
                                style={{ width: "100%", display: "block", borderRadius: 8, background: "#000" }}
                              />
                              <ActionIcon
                                size="sm"
                                variant="filled"
                                color="red"
                                radius="xl"
                                style={{ position: "absolute", top: -6, right: -6 }}
                                onClick={removeThreadReplyVideo}
                              >
                                ×
                              </ActionIcon>
                            </Box>
                          )}
                          <Group gap="xs" mb="xs">
                            <label style={{ cursor: "pointer", display: "inline-block" }}>
                              <input
                                type="file"
                                accept="image/*"
                                multiple
                                hidden
                                onChange={(e) => {
                                  onThreadReplyPick(e.target.files);
                                  e.target.value = "";
                                }}
                              />
                              <Button
                                size="xs"
                                variant="light"
                                color="gray"
                                component="span"
                                loading={threadUploading}
                                disabled={threadReplyImages.length >= 5}
                              >
                                📷 {threadReplyImages.length}/5
                              </Button>
                            </label>
                            <label style={{ cursor: "pointer", display: "inline-block" }}>
                              <input
                                type="file"
                                accept="video/mp4,video/webm,video/quicktime"
                                hidden
                                onChange={(e) => {
                                  onThreadReplyPickVideo(e.target.files);
                                  e.target.value = "";
                                }}
                              />
                              <Button
                                size="xs"
                                variant="light"
                                color="gray"
                                component="span"
                                loading={threadVideoUploading}
                                disabled={!!threadReplyVideo}
                              >
                                🎬 動画
                              </Button>
                            </label>
                            <label style={{ cursor: "pointer", display: "inline-block" }}>
                              <input
                                type="file"
                                accept="audio/*"
                                hidden
                                onChange={(e) => {
                                  onThreadReplyPickAudio(e.target.files);
                                  e.target.value = "";
                                }}
                              />
                              <Button
                                size="xs"
                                variant="light"
                                color="gray"
                                component="span"
                                loading={threadAudioUploading}
                                disabled={!!threadReplyAudio}
                              >
                                🎵 音声
                              </Button>
                            </label>
                          </Group>
                            {replyError && (
                              <Text size="sm" c="red" mb="xs">
                                {replyError}
                              </Text>
                            )}
                            <Group justify="space-between" align="center" gap="xs">
                              <Button
                                size="xs"
                                variant="subtle"
                                color="gray"
                                type="button"
                                onClick={() => {
                                  setThreadReplyBoxOpen(false);
                                  setReplyText("");
                                  setThreadReplyImages([]);
                                  setThreadReplyVideo(null);
                                  setReplyError(null);
                                  setThreadWhisper(false);
                                }}
                              >
                                キャンセル
                              </Button>
                              <Group gap="xs">
                                <Button
                                  size="xs"
                                  color="blue"
                                  variant="light"
                                  type="button"
                                  loading={replying === 'whisper'}
                                  disabled={(replyText.trim() === "" && threadReplyImages.length === 0 && !threadReplyVideo && !threadReplyAudio) || replying !== false}
                                  onClick={() => submitThreadReply(true)}
                                >
                                  うなる
                                </Button>
                                <Button
                                  size="xs"
                                  color="green"
                                  loading={replying === 'comment'}
                                  disabled={(!replyText.trim() && threadReplyImages.length === 0 && !threadReplyVideo && !threadReplyAudio) || replying !== false}
                                  type="submit"
                                >
                                  吠える
                                </Button>
                              </Group>
                            </Group>
                          </form>
                        </Paper>
                    </>
                  )}
                </Stack>
              ) : (
                <>
                <TimelineFeed
                  renderReactionBar={renderReactionBar}
                  catalogVersion={clubNames}
                  groups={feedGroups}
                  skipFirstDate={
                    activeNav === "feed" && !threadPost && !searchActive && !!topDateKey
                  }
                  auth={auth}
                  avatarSrc={avatarSrc}
                  mentionMembers={mentionMembers}
                  searchQuery={searchActive ? searchQuery : undefined}
                  inlineReplyFor={inlineReplyFor}
                  uploadImages={feedUploadImages}
                  uploadVideo={feedUploadVideo}
                  uploadAudio={feedUploadAudio}
                  onToggleInlineReply={feedToggleInlineReply}
                  onInlineReplySubmit={feedSubmitInlineReply}
                  onOpenThread={feedOpenThread}
                  onOpenThreadReply={feedOpenThreadReply}
                  onReply={feedOpenThreadReply}
                  onWhisper={feedWhisper}
                  onEdit={feedEdit}
                  onDelete={setDeleteTarget}
                  onPin={feedPin}
                  onPreview={feedPreview}
                  onOpenProfile={feedOpenProfile}
                  onToggleFavorite={auth ? feedToggleFavorite : undefined}
                  onToggleBookmark={auth ? feedToggleBookmark : undefined}
                  onQuoteToChat={auth ? feedQuoteToChat : undefined}
                  onSendToNeta={auth ? feedSendToNeta : undefined}
                  onVotePoll={feedVotePoll}
                  onEditPoll={feedEditPoll}
                  onSetClub={feedSetClub}
                  onOpenClub={feedOpenClub}
                />
                {/* Infinite scroll sentinel + load-more fallback */}
                {feedHasMore && feedPosts.length > 0 ? (
                  <Box mt="sm" ref={feedSentinelRef} style={{ minHeight: 1 }}>
                    {feedLoadingMore ? (
                      <Text size="sm" c="dimmed" ta="center">
                        過去の投稿を読み込み中…
                      </Text>
                    ) : (
                      <Button
                        variant="subtle"
                        color="gray"
                        size="xs"
                        fullWidth
                        onClick={loadMoreFeed}
                        rightSection={<span style={{ fontSize: "0.75rem" }}>↓</span>}
                      >
                        過去の投稿を読み込む
                      </Button>
                    )}
                  </Box>
                ) : feedPosts.length > 0 ? (
                  <Text size="sm" c="dimmed" ta="center" mt="md">
                    これより古い投稿はありません
                  </Text>
                ) : null}
                </>
              )}
              </>
              )}
            </Stack>
          )}

          {/* 🏠☗🎮🍻📺 機能のページ（メインの列に。2026-12-20 アプリと同じ形に） */}
          {featureTabs && isFeatureKey(activeNav) && <FeaturePage id={activeNav} />}

          {/* 📝 ネタ帳（メインの列に。2026-11-14 オーナー） */}
          {activeNav === "neta" && <NetaBoard />}

          {/* 📜 台本（メインの列に。2026-11-14 オーナー） */}
          {activeNav === "script" && <ScriptBoard />}

          {activeNav === "drinews" && (
            <Stack gap="md">
              {/* ---- Dori News: list | editor | detail ---- */}
              {dnEditing ? (
                /* ---------- Editor (drikin only) ---------- */
                <Paper p="md" radius="md" withBorder shadow="sm">
                  <Group justify="space-between" align="center" mb="sm">
                    <Text fw={700} size="lg" c="inherit">
                      {dnEditing.id ? "ドリ日記を編集" : "新しいドリ日記"}
                    </Text>
                    <Button variant="subtle" size="xs" color="gray" onClick={dnCloseEditor}>
                      ← 一覧へ戻る
                    </Button>
                  </Group>
                  <TextInput
                    label="タイトル"
                    placeholder="ドリ日記のタイトル"
                    value={dnEditorTitle}
                    onChange={(e) => setDnEditorTitle(e.currentTarget.value)}
                    mb="sm"
                  />
                  {/* Header image attachment */}
                  <Box mb="sm">
                    <Text size="sm" fw={500} mb={4}>ヘッダー画像</Text>
                    {dnEditorHeaderImage ? (
                      <Group align="flex-start" gap="sm">
                        <Box
                          style={{
                            position: "relative",
                            borderRadius: 8,
                            overflow: "hidden",
                            border: "1px solid var(--border-default)",
                            maxWidth: 320,
                          }}
                        >
                          <img
                            src={dnEditorHeaderImage}
                            alt="ヘッダー画像"
                            style={{ display: "block", width: "100%", height: "auto" }}
                          />
                        </Box>
                        <Button
                          size="xs"
                          variant="light"
                          color="red"
                          onClick={() => setDnEditorHeaderImage(null)}
                        >
                          画像を削除
                        </Button>
                      </Group>
                    ) : (
                      <Group gap="sm">
                        <label>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp,image/gif"
                            style={{ display: "none" }}
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) dnUploadHeaderImage(f);
                              e.target.value = "";
                            }}
                          />
                          <Button
                            component="span"
                            size="xs"
                            variant="light"
                            color="gray"
                            loading={dnUploadingHeader}
                            disabled={dnUploadingHeader}
                          >
                            🖼 画像を添付
                          </Button>
                        </label>
                        <Text size="xs" c="dimmed">
                          記事の先頭に表示されます（長辺2,048pxにリサイズ）
                        </Text>
                      </Group>
                    )}
                  </Box>
                  <FitTextarea
                    label="本文（マークダウン）"
                    placeholder="今日のドリ日記…（上限 5,000字）"
                    autosize
                    minRows={14}
                    maxRows={28}
                    maxLength={5000}
                    value={dnEditorMd}
                    onChange={(e) => setDnEditorMd(e.currentTarget.value)}
                    mb={4}
                    description={
                      <Text
                        component="span"
                        size="xs"
                        c={dnEditorMd.length > 2000 ? "orange" : "dimmed"}
                      >
                        {dnEditorMd.length} 字 / 目安 2,000字{dnEditorMd.length > 2000 ? "（やや長め）" : ""}
                      </Text>
                    }
                  />
                  <Text size="xs" c="dimmed" mb="sm">
                    #見出し / **太字** / - リスト / &gt;引用 / [リンク](URL) が使えます
                  </Text>
                  <Divider label="プレビュー" labelPosition="left" mb="sm" />
                  <div
                    className="drinews-body"
                    style={{ lineHeight: 1.8, wordBreak: "break-word" }}
                    dangerouslySetInnerHTML={{ __html: mdToHtml(dnEditorMd) }}
                  />
                  {dnError && (
                    <Text size="sm" mt="sm" c="green">
                      {dnError}
                    </Text>
                  )}
                  <Group mt="md">
                    <Button
                      size="sm"
                      color="violet"
                      variant="light"
                      onClick={dnProofread}
                      loading={dnProofreading}
                      disabled={dnProofreading || !dnEditorMd.trim()}
                    >
                      ✨ AI校正
                    </Button>
                    <Button size="sm" color="green" onClick={dnSaveDraft} loading={dnSaving} disabled={dnSaving}>
                      下書き保存
                    </Button>
                    {dnEditing.id ? (
                      <>
                        <Button size="sm" color="teal" variant="light" onClick={() => dnSchedule18(dnEditing!.id)}>
                          🕒 18:00に公開予約
                        </Button>
                        <Button size="sm" color="green" variant="filled" onClick={() => dnPublish(dnEditing!.id)}>
                          今すぐ公開
                        </Button>
                      </>
                    ) : (
                      <Text size="xs" c="dimmed">
                        下書きを保存してから予約・公開できます
                      </Text>
                    )}
                  </Group>
                </Paper>
              ) : dnSelected ? (
                /* ---------- Article detail + comments ---------- */
                <Paper p="md" radius="md" withBorder shadow="sm">
                  <Button variant="subtle" size="xs" color="gray" onClick={dnCloseView} mb="xs">
                    ← 一覧へ戻る
                  </Button>
                  <Title order={2} c="inherit" mb={4}>
                    {dnSelected.title || "（無題）"}
                  </Title>
                  <Text size="xs" c="dimmed" mb="sm">
                    {dnSelected.status === "published"
                      ? `公開: ${formatJSTPDT(dnSelected.publishedAt || dnSelected.createdAt)}`
                      : dnSelected.scheduledAt
                      ? `公開予約: ${formatJSTPDT(dnSelected.scheduledAt)}`
                      : "下書き"}
                  </Text>
                  {dnSelected.headerImage && (
                    <img
                      src={dnSelected.headerImage}
                      alt=""
                      style={{
                        width: "100%",
                        height: "auto",
                        borderRadius: 8,
                        marginBottom: 16,
                        display: "block",
                      }}
                    />
                  )}
                  <div
                    className="drinews-body"
                    style={{ lineHeight: 1.8, wordBreak: "break-word" }}
                    dangerouslySetInnerHTML={{ __html: dnSelected.bodyHtml }}
                  />
                  {/* drikin extra actions */}
                  {dnIsDrikin && (
                    <Group mt="md" gap="xs">
                      {dnSelected.status === "published" ? (
                        <>
                          <Button size="xs" variant="light" color="teal" onClick={() => dnSendEmail(dnSelected!.id)}>
                            📧 メール配信
                          </Button>
                          <Button size="xs" variant="light" color="orange" onClick={() => dnUnpublish(dnSelected!.id)}>
                            ↓ 下書きに戻す
                          </Button>
                          <Button size="xs" variant="light" color="red" onClick={() => dnDeleteArticle(dnSelected!.id)}>
                            🗑 削除
                          </Button>
                        </>
                      ) : (
                        <Button size="xs" variant="light" color="gray" onClick={() => dnStartEdit(dnSelected!)}>
                          ✏️ 編集
                        </Button>
                      )}
                    </Group>
                  )}
                  {dnError && (
                    <Text size="sm" mt="sm" role="status" style={{ whiteSpace: "pre-wrap" }}>
                      {dnError}
                    </Text>
                  )}
                  <Divider label={`コメント（${dnComments.length}）`} labelPosition="left" my="md" />
                  {dnComments.length === 0 && (
                    <Text size="sm" c="dimmed" mb="sm">
                      まだコメントがありません。
                    </Text>
                  )}
                  {dnComments.map((c) => (
                    <Box key={c.id} mb="sm">
                      <Group align="center" gap="xs" mb={2}>
                        <SafeAvatar
                          src={c.authorAvatar}
                          initial={c.authorName ?? ""}
                          size="sm"
                        />
                        <Text size="xs" fw={600} c="inherit">
                          {c.authorName}
                        </Text>
                        <Text size="xs" c="dimmed">
                          {formatJSTPDT(c.createdAt)}
                        </Text>
                        {c.canDelete && (
                          <ActionIcon
                            size="xs"
                            variant="subtle"
                            color="red"
                            ml="auto"
                            aria-label="コメントを削除"
                            onClick={() => dnDeleteComment(c.id)}
                          >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                              <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                            </svg>
                          </ActionIcon>
                        )}
                      </Group>
                      <Text size="sm" c="inherit" style={{ wordBreak: "break-word" }}>
                        {c.comment}
                      </Text>
                    </Box>
                  ))}
                  <Paper p="sm" radius="md" withBorder mt="sm">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        dnSubmitComment();
                      }}
                    >
                      <FitTextarea
                        placeholder={enterSends ? `コメントを書く…（${SEND_HINT}）` : "コメントを書く…"}
                        autosize
                        minRows={2}
                        value={dnCommentText}
                        onChange={(e) => setDnCommentText(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          handleComposerKeyDown(e, {
                            onSend: () => {
                              if (!dnPostingComment) void dnSubmitComment();
                            },
                          });
                        }}
                        mb="sm"
                      />
                      <Group justify="flex-end">
                        <Button
                          type="submit"
                          size="sm"
                          color="green"
                          loading={dnPostingComment}
                          disabled={!dnCommentText.trim()}
                        >
                          コメントする
                        </Button>
                      </Group>
                    </form>
                  </Paper>
                </Paper>
              ) : (
                /* ---------- Article list ---------- */
                <>
                  <Group justify="space-between" align="center">
                    <Title order={3} c="inherit">
                      📮 ドリ日記
                    </Title>
                    {dnIsDrikin && (
                      <Button size="sm" color="green" onClick={dnStartNew} leftSection={<span style={{ fontSize: "1rem" }}>＋</span>}>
                        新規作成
                      </Button>
                    )}
                  </Group>
                  {dnError && (
                    <Text size="sm" c="red">
                      {dnError}
                    </Text>
                  )}
                  {dnLoading ? (
                    <Text c="dimmed">読み込み中…</Text>
                  ) : dnArticles.length === 0 ? (
                    <Text c="dimmed">まだドリ日記がありません。</Text>
                  ) : (
                    dnArticles.map((a) => (
                      <Paper
                        key={a.id}
                        p="md"
                        radius="md"
                        withBorder
                        shadow="sm"
                        style={{ cursor: "pointer" }}
                        onClick={() => openDrinews(a.id)}
                      >
                        <Group justify="space-between" align="flex-start">
                          <Box style={{ flex: 1, minWidth: 0 }}>
                            <Text fw={600} size="md" c="inherit">
                              {a.title || "（無題）"}
                            </Text>
                            <Text size="xs" c="dimmed" mt={2}>
                              {a.status === "published"
                                ? `公開: ${formatJSTPDT(a.publishedAt || a.createdAt)}`
                                : a.scheduledAt
                                ? `公開予約: ${formatJSTPDT(a.scheduledAt)}`
                                : "下書き"}
                            </Text>
                            <Text size="xs" c="dimmed" mt={2} lineClamp={2}>
                              {a.bodyMd.replace(/[#>*`[\]]/g, "").slice(0, 120)}
                            </Text>
                          </Box>
                          <Stack gap={6} align="flex-end" style={{ flexShrink: 0 }}>
                            <Badge size="sm" color={a.status === "published" ? "green" : "gray"}>
                              {a.status === "published" ? "公開中" : "下書き"}
                            </Badge>
                            <Text size="xs" c="dimmed">
                              💬 {a.commentCount}
                            </Text>
                            {dnIsDrikin && a.status === "draft" && (
                              <Button
                                size="xs"
                                variant="light"
                                color="gray"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  dnStartEdit(a);
                                }}
                              >
                                編集
                              </Button>
                            )}
                          </Stack>
                        </Group>
                      </Paper>
                    ))
                  )}
                </>
              )}
            </Stack>
          )}
        </div>
      </AppShell.Main>

      {/* Full-screen image lightbox (arrow keys / swipe switch images, pinch zoom & pan) */}
      {previewImage && (
        <div
          data-cx="lightbox"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 9999,
            // Fades as the picture is pulled down.
            background: `rgba(0,0,0,${0.94 * (1 - Math.min(previewDrag / 400, 0.7))})`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            overflow: "hidden",
            touchAction: "none",
            userSelect: "none",
            WebkitUserSelect: "none",
            padding: 0,
            margin: 0,
          }}
          onPointerDown={(e) => {
            try {
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            } catch {}
            const x = e.clientX;
            const y = e.clientY;
            lbPointers.current.set(e.pointerId, { x, y });
            const g = lbGesture.current;
            if (lbPointers.current.size === 2) {
              const pts = [...lbPointers.current.values()];
              g.startDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
              g.startScale = previewScale;
              g.mode = "pinch";
            } else {
              g.startX = x;
              g.startY = y;
              g.startT = Date.now();
              g.startPan = previewPan;
              g.mode = previewScale > 1 ? "pan" : "tap";
            }
          }}
          onPointerMove={(e) => {
            const g = lbGesture.current;
            const prev = lbPointers.current.get(e.pointerId);
            if (!prev) return;
            const x = e.clientX;
            const y = e.clientY;
            lbPointers.current.set(e.pointerId, { x, y });
            if (g.mode === "pinch" && lbPointers.current.size === 2) {
              const pts = [...lbPointers.current.values()];
              const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
              const ns = Math.min(6, Math.max(1, (g.startScale * dist) / g.startDist));
              setPreviewScale(ns);
            } else if (g.mode === "tap" && lbPointers.current.size === 1) {
              // At 1×, a mostly-downward drag pulls the picture to close it.
              const dx = x - g.startX;
              const dy = y - g.startY;
              if (dy > 12 && dy > Math.abs(dx)) {
                g.mode = "dismiss";
                setPreviewDrag(dy);
              }
            } else if (g.mode === "dismiss") {
              setPreviewDrag(Math.max(0, y - g.startY));
            } else if (g.mode === "pan") {
              setPreviewPan({
                x: g.startPan.x + (x - g.startX),
                y: g.startPan.y + (y - g.startY),
              });
            }
          }}
          onPointerUp={(e) => {
            const g = lbGesture.current;
            const pt = lbPointers.current.get(e.pointerId);
            lbPointers.current.delete(e.pointerId);
            if (lbPointers.current.size === 0) {
              const dx = pt ? e.clientX - g.startX : 0;
              const dy = pt ? e.clientY - g.startY : 0;
              const dt = Date.now() - g.startT;
              if (g.mode === "tap") {
                if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) && dt < 400) {
                  navigatePreview(dx < 0 ? 1 : -1);
                } else if (Math.abs(dx) < 10 && Math.abs(dy) < 10 && dt < 350) {
                  setPreviewImage(null);
                }
              }
              if (g.mode === "dismiss") {
                // Far enough, or a quick flick: close. Otherwise it springs back.
                if (dy > 100 || (dy > 40 && dt < 300)) setPreviewImage(null);
                else setPreviewDrag(0);
              }
              if (g.mode === "pan") {
                const maxX = Math.max(0, ((previewScale - 1) * window.innerWidth) / 2);
                const maxY = Math.max(0, ((previewScale - 1) * window.innerHeight) / 2);
                setPreviewPan((p) => ({
                  x: Math.max(-maxX, Math.min(maxX, p.x)),
                  y: Math.max(-maxY, Math.min(maxY, p.y)),
                }));
              }
              if (g.mode === "pinch" && previewScale <= 1) setPreviewPan({ x: 0, y: 0 });
            }
            if (g.mode !== "pinch" && lbPointers.current.size < 2) g.mode = "none";
          }}
          onPointerCancel={() => {
            lbPointers.current.clear();
            lbGesture.current.mode = "none";
            setPreviewDrag(0);
          }}
        >
          {/* Close button */}
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setPreviewImage(null);
            }}
            style={{
              position: "fixed",
              top: 16,
              right: 16,
              zIndex: 10000,
              width: 44,
              height: 44,
              borderRadius: "50%",
              background: "rgba(255,255,255,0.15)",
              color: "var(--bg-surface)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 28,
              lineHeight: 1,
              cursor: "pointer",
              userSelect: "none",
              boxShadow: "0 2px 10px rgba(0,0,0,0.3)",
            }}
            role="button"
            aria-label="閉じる"
          >
            ✕
          </div>

          {/* Image counter */}
          {previewImages.length > 1 && (() => {
            const idx = previewImages.indexOf(previewImage);
            return (
              <div
                style={{
                  position: "fixed",
                  top: 22,
                  left: "50%",
                  transform: "translateX(-50%)",
                  zIndex: 10000,
                  color: "rgba(255,255,255,0.85)",
                  fontSize: "0.875rem",
                  pointerEvents: "none",
                  userSelect: "none",
                }}
              >
                {idx + 1} / {previewImages.length}
              </div>
            );
          })()}

          <img
            src={proxiedImage(previewImage)}
            alt="プレビュー"
            draggable={false}
            onDoubleClick={() => {
              if (previewScale > 1) {
                setPreviewScale(1);
                setPreviewPan({ x: 0, y: 0 });
              } else {
                setPreviewScale(2.5);
                setPreviewPan({ x: 0, y: 0 });
              }
            }}
            onWheel={(e) => {
              e.preventDefault();
              const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
              setPreviewScale((s) => Math.min(6, Math.max(1, s * factor)));
            }}
            style={{
              maxWidth: "100vw",
              maxHeight: "100vh",
              width: "auto",
              height: "auto",
              objectFit: "contain",
              display: "block",
              userSelect: "none",
              WebkitUserSelect: "none",
              transform: `translate(${previewPan.x}px, ${previewPan.y + previewDrag}px) scale(${previewScale * (1 - Math.min(previewDrag / 1500, 0.15))})`,
              transition: lbPointers.current.size > 0 ? "none" : "transform 0.18s ease",
              cursor: previewScale > 1 ? "grab" : "zoom-in",
            }}
          />

          {/* Prev / next buttons (shown when a group of images is open) */}
          {previewImages.length > 1 && (
            <>
              <button
                aria-label="前の画像"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  navigatePreview(-1);
                }}
                style={{
                  position: "fixed",
                  left: 14,
                  top: "50%",
                  transform: "translateY(-50%)",
                  zIndex: 10000,
                  width: 44,
                  height: 44,
                  borderRadius: "50%",
                  background: "rgba(255,255,255,0.14)",
                  color: "#fff",
                  border: "none",
                  fontSize: 30,
                  lineHeight: 1,
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  userSelect: "none",
                  boxShadow: "0 2px 10px rgba(0,0,0,0.3)",
                }}
              >
                ‹
              </button>
              <button
                aria-label="次の画像"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  navigatePreview(1);
                }}
                style={{
                  position: "fixed",
                  right: 14,
                  top: "50%",
                  transform: "translateY(-50%)",
                  zIndex: 10000,
                  width: 44,
                  height: 44,
                  borderRadius: "50%",
                  background: "rgba(255,255,255,0.14)",
                  color: "#fff",
                  border: "none",
                  fontSize: 30,
                  lineHeight: 1,
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  userSelect: "none",
                  boxShadow: "0 2px 10px rgba(0,0,0,0.3)",
                }}
              >
                ›
              </button>
            </>
          )}
        </div>
      )}

      {/* Edit post modal */}
      <Modal
        opened={!!editingPost}
        onClose={() => setEditingPost(null)}
        centered={!kbOpen}
        withCloseButton
        title="投稿を編集"
        styles={
          kbOpen
            ? {
                content: { marginTop: "6vh" },
              }
            : undefined
        }
      >
        {editingPost && (
          <Stack gap="sm">
            <MentionTextarea
              autosize
              minRows={3}
              placeholder={enterSends ? `本文（${SAVE_HINT}）` : "本文"}
              value={editText}
              onChange={setEditText}
              onSend={saveEdit}
              onPaste={(e) => {
                const files = imagesFromPaste(e);
                if (files) {
                  e.preventDefault();
                  onEditPickImages(files);
                }
              }}
              onDropImages={onEditPickImages}
            />
            {editImages.length > 0 && (
              <Group gap="xs">
                {editImages.map((src, i) => (
                  <Box key={i} style={{ position: "relative" }}>
                    <Image
                      src={src}
                      width={60}
                      height={60}
                      fit="contain"
                      radius="md"
                      loading="lazy"
                      decoding="async"
                      onClick={() => openPreview(src, editImages)}
                      style={{ cursor: "pointer" }}
                    />
                    <ActionIcon
                      size="sm"
                      variant="filled"
                      color="red"
                      radius="xl"
                      style={{ position: "absolute", top: -6, right: -6 }}
                      onClick={() => setEditImages((prev) => prev.filter((_, idx) => idx !== i))}
                    >
                      ×
                    </ActionIcon>
                  </Box>
                ))}
              </Group>
            )}
            {editAudio && (
              <Box style={{ position: "relative", width: "100%", maxWidth: 360 }}>
                <audio
                  src={editAudio}
                  controls
                  preload="metadata"
                  style={{ width: "100%", display: "block", borderRadius: 8 }}
                />
                <ActionIcon
                  size="sm"
                  variant="filled"
                  color="red"
                  radius="xl"
                  style={{ position: "absolute", top: -6, right: -6 }}
                  onClick={() => setEditAudio(null)}
                >
                  ×
                </ActionIcon>
              </Box>
            )}
            <Group justify="space-between">
              <Group gap="xs">
                <Button
                  size="xs"
                  variant="light"
                  color="gray"
                  disabled={editImages.length >= 5}
                  onClick={() => editFileRef.current?.click()}
                >
                  📷 {editImages.length}/5
                </Button>
                <Button
                  size="xs"
                  variant="light"
                  color="gray"
                  loading={editAudioUploading}
                  disabled={!!editAudio}
                  onClick={() => editAudioRef.current?.click()}
                >
                  🎵 音声
                </Button>
              </Group>
              <input
                ref={editFileRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  onEditPickImages(e.target.files);
                  e.target.value = "";
                }}
              />
              <input
                ref={editAudioRef}
                type="file"
                accept="audio/*"
                hidden
                onChange={(e) => {
                  onEditPickAudio(e.target.files);
                  e.target.value = "";
                }}
              />
            </Group>
            {actionError && (
              <Text size="sm" c="red">
                {actionError}
              </Text>
            )}
            <Group justify="flex-end">
              <Button variant="default" size="xs" onClick={() => setEditingPost(null)}>
                キャンセル
              </Button>
              <Button size="xs" color="green" loading={savingEdit} onClick={saveEdit}>
                保存
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>

      {/* Delete confirmation modal */}
      <Modal
        opened={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        centered
        withCloseButton
        title="投稿を削除"
      >
        <Text size="sm" c="inherit" mb="md">
          この投稿を削除しますか？この操作は取り消せません。
        </Text>
        {actionError && (
          <Text size="sm" c="red" mb="sm">
            {actionError}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" size="xs" onClick={() => setDeleteTarget(null)}>
            キャンセル
          </Button>
          <Button size="xs" color="red" loading={deleting} onClick={confirmDelete}>
            削除する
          </Button>
        </Group>
      </Modal>

      {/* 「ネタ帳に送る」確認 — ネタ帳は公開サイト（送り先は B-guru の中のネタ帳、2026-11-14） */}
      <Modal
        opened={!!netaPost}
        onClose={closeNeta}
        centered
        withCloseButton
        closeOnClickOutside={!netaSending}
        closeOnEscape={!netaSending}
        title="ネタ帳に送る"
      >
        {netaDone ? (
          <Stack gap="sm">
            <Text size="sm" c="inherit">ネタ帳に送りました</Text>
            <Group justify="space-between">
              <Button
                component="a"
                href={netaSentSite}
                target={netaSentSite.startsWith("https://bsm.") ? undefined : "_blank"}
                rel="noopener"
                variant="light"
                size="xs"
              >
                ネタ帳を開く
              </Button>
              <Button variant="default" size="xs" onClick={closeNeta}>
                閉じる
              </Button>
            </Group>
          </Stack>
        ) : (
          <Stack gap="sm">
            {netaUrls.length > 1 ? (
              <Select
                label="URL"
                data={netaUrls}
                value={netaUrl}
                onChange={(v) => v && changeNetaUrl(v)}
                allowDeselect={false}
                disabled={netaSending}
                comboboxProps={{ withinPortal: true }}
              />
            ) : (
              <Box>
                <Text size="sm" fw={500}>URL</Text>
                <Text size="sm" c="dimmed" style={{ wordBreak: "break-all" }}>{netaUrl}</Text>
              </Box>
            )}
            {(netaAuto.loading || netaAuto.note) && (
              <Text size="xs" c={netaAuto.note ? "red" : "dimmed"}>{netaAuto.loading ? "題名と一言を読み込んでいます…" : netaAuto.note}</Text>
            )}
            <TextInput
              label="題名"
              required
              value={netaTitle}
              maxLength={200}
              disabled={netaSending}
              onChange={(e) => { const v = e.currentTarget.value; setNetaTitle(v); }}
            />
            <FitTextarea
              label="説明（任意）"
              value={netaDesc}
              maxLength={1000}
              autosize
              minRows={2}
              maxRows={6}
              disabled={netaSending}
              onChange={(e) => { const v = e.currentTarget.value; setNetaDesc(v); }}
            />
            <Text size="xs" c="dimmed">
              ネタ帳は公開サイトです。B-guru の表示名{displayName ? `（${displayName}）` : ""}で投稿されます。
            </Text>
            {netaError && (
              <Text size="sm" c="red">
                {netaError}
              </Text>
            )}
            <Group justify="flex-end">
              <Button variant="default" size="xs" onClick={closeNeta} disabled={netaSending}>
                キャンセル
              </Button>
              <Button size="xs" loading={netaSending} disabled={!netaTitle.trim() || netaSending} onClick={sendNeta}>
                送る
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>

      {/* Poll (survey) edit modal — author only, within 1h of posting.
          Question = the post body (edited via the normal post edit); here only
          the answer choices are edited. */}
      <Modal
        opened={!!editPollPost}
        onClose={() => setEditPollPost(null)}
        centered
        withCloseButton
        title="アンケートの回答を編集"
      >
        {pollEditDraft && (
          <Stack gap="xs">
            <Text size="xs" c="dimmed">
              回答の編集は投稿後1時間以内のみです。投票が付いた回答は削除できません。
            </Text>
            <Stack gap={4}>
              {pollEditDraft.options.map((opt, i) => {
                const hasVotes = opt.votes > 0;
                return (
                  <Group key={opt.id ?? i} gap={6} wrap="nowrap">
                    <TextInput
                      size="xs"
                      flex={1}
                      placeholder={`回答 ${i + 1}`}
                      maxLength={POLL_LABEL_MAX}
                      value={opt.label}
                      onChange={(e) => {
                        const v = e.currentTarget.value; // 関数型更新の中で e.currentTarget を読まない（null クラッシュ防止）
                        setPollEditDraft((p) => {
                          if (!p) return p;
                          const o = [...p.options];
                          o[i] = { ...o[i], label: v };
                          return { ...p, options: o };
                        });
                      }}
                      aria-label={`回答 ${i + 1}`}
                    />
                    <ActionIcon
                      size="sm"
                      variant="subtle"
                      color="gray"
                      disabled={hasVotes || pollEditDraft.options.length <= POLL_MIN_OPTIONS}
                      title={hasVotes ? "投票が付いているため削除できません" : "回答を削除"}
                      onClick={() =>
                        setPollEditDraft((p) =>
                          p
                            ? {
                                ...p,
                                options: p.options.filter((_, idx) => idx !== i),
                              }
                            : p
                        )
                      }
                    >
                      ✕
                    </ActionIcon>
                  </Group>
                );
              })}
            </Stack>
            <Button
              size="compact-xs"
              variant="subtle"
              color="green"
              disabled={pollEditDraft.options.length >= POLL_MAX_OPTIONS}
              onClick={() =>
                setPollEditDraft((p) =>
                  p
                    ? {
                        ...p,
                        options: [
                          ...p.options,
                          { id: null, label: "", votes: 0 },
                        ],
                      }
                    : p
                )
              }
            >
              ＋ 回答を追加（{pollEditDraft.options.length}/{POLL_MAX_OPTIONS}）
            </Button>
            {actionError && (
              <Text size="sm" c="red">
                {actionError}
              </Text>
            )}
            <Group justify="flex-end">
              <Button variant="default" size="xs" onClick={() => setEditPollPost(null)}>
                キャンセル
              </Button>
              <Button
                size="xs"
                color="green"
                loading={savingPollEdit}
                disabled={
                  pollEditDraft.options.filter((o) => o.label.trim()).length < POLL_MIN_OPTIONS
                }
                onClick={submitPollEdit}
              >
                保存する
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>

      {/* Profile edit modal (own profile only) */}
      <Modal
        opened={editingProfile}
        onClose={() => setEditingProfile(false)}
        centered={!kbOpen}
        withCloseButton
        title="プロフィールを編集"
      >
        {/* An explicit form with a no-op submit handler so the Enter key never
         * triggers Mantine Modal's implicit-submit behavior (which unmounts the
         * modal and loses the user's input, or navigates). */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
          }}
        >
          <Stack gap="sm">
          <TextInput
            label="表示名"
            value={profileForm.displayName}
            onChange={(e) => { const v = e.currentTarget.value; setProfileForm((f) => ({ ...f, displayName: v })); }}
            placeholder="タイムラインに表示する名前（未設定なら投稿名）"
          />
          <FitTextarea
            label="自己紹介"
            value={profileForm.bio}
            onChange={(e) => { const v = e.currentTarget.value; setProfileForm((f) => ({ ...f, bio: v })); }}
            minRows={3}
            placeholder="自己紹介（Markdown 可）"
          />
          {profileData?.isSelf ? (
            <Box>
              <Text size="xs" c="dimmed" mb={4}>
                アイコン
              </Text>
              <Group gap="sm" wrap="nowrap">
                <SafeAvatar src={profileData.avatar} initial={profileData.name || "?"} size="lg" />
                <Stack gap={4} style={{ minWidth: 0 }}>
                  <Group gap="xs">
                    <Button
                      size="xs"
                      variant="light"
                      color="gray"
                      loading={avatarUploading}
                      disabled={avatarUploading}
                      onClick={() => profileAvatarRef.current?.click()}
                    >
                      画像をアップロード
                    </Button>
                    {avatarCustom ? (
                      <Button size="xs" variant="subtle" color="red" disabled={avatarUploading} onClick={resetAvatar}>
                        Gravatar に戻す
                      </Button>
                    ) : null}
                  </Group>
                  <Text size="xs" c="dimmed">
                    {avatarCustom
                      ? "アップロードした画像を使っています。保存を押さなくてもすぐ変わります。"
                      : "今は Gravatar の画像です。画像を選ぶと B-guru だけのアイコンにできます。"}
                  </Text>
                </Stack>
              </Group>
              <input
                ref={profileAvatarRef}
                type="file"
                accept="image/*"
                style={{ display: "none" }}
                onChange={(e) => {
                  onProfileAvatarPick(e.currentTarget.files);
                  e.currentTarget.value = "";
                }}
              />
            </Box>
          ) : null}
          <Box>
            <Text size="xs" c="dimmed" mb={4}>
              ヘッダー画像
            </Text>
            <Group gap="xs">
              {profileForm.headerImage ? (
                <Image src={profileForm.headerImage} width={150} height={70} fit="cover" radius="md" />
              ) : null}
              <Button
                size="xs"
                variant="light"
                color="gray"
                loading={profileUploading}
                disabled={profileUploading}
                onClick={() => profileHeaderRef.current?.click()}
              >
                {profileForm.headerImage ? "ヘッダー画像を変更" : "ヘッダー画像を追加"}
              </Button>
              {profileForm.headerImage ? (
                <Button
                  size="xs"
                  variant="subtle"
                  color="red"
                  onClick={() => setProfileForm((f) => ({ ...f, headerImage: "" }))}
                >
                  解除
                </Button>
              ) : null}
            </Group>
            <input
              ref={profileHeaderRef}
              type="file"
              accept="image/*"
              style={{ display: "none" }}
              onChange={(e) => onProfileHeaderPick(e.currentTarget.files)}
            />
          </Box>
          <Box>
            <Text size="xs" c="dimmed" mb={4}>
              関連リンク
            </Text>
            <Stack gap={6}>
              {profileLinks.map((l, i) => (
                <Group key={i} gap="xs" align="center" wrap="nowrap">
                  <TextInput
                    placeholder="名前（例: X / ブログ）"
                    value={l.label}
                    style={{ flex: 1 }}
                    onKeyDown={(e) => {
                      // Never let Enter in a link field commit the modal /
                      // trigger any form-submit navigation (which would reload
                      // the page at the current #/user/<email> URL).
                      if (e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                      }
                    }}
                    onChange={(e) => {
                      // Capture the value BEFORE the functional updater: React runs
                      // updaters on the next render, by which time e.currentTarget
                      // is null. Reading it inside the updater throws a TypeError
                      // that crashes/unmounts the modal (the "link can't be set" bug).
                      const v = e.currentTarget.value;
                      setProfileLinks((prev) =>
                        prev.map((x, j) => (j === i ? { ...x, label: v } : x))
                      );
                    }}
                  />
                  <TextInput
                    placeholder="https://…"
                    value={l.href}
                    style={{ flex: 2 }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                      }
                    }}
                    onChange={(e) => {
                      const v = e.currentTarget.value;
                      setProfileLinks((prev) =>
                        prev.map((x, j) => (j === i ? { ...x, href: v } : x))
                      );
                    }}
                  />
                  <ActionIcon
                    size="sm"
                    variant="subtle"
                    color="red"
                    onClick={() => setProfileLinks((prev) => prev.filter((_, j) => j !== i))}
                  >
                    ×
                  </ActionIcon>
                </Group>
              ))}
            </Stack>
            <Button
              size="xs"
              variant="subtle"
              color="green"
              mt={6}
              onClick={() => setProfileLinks((p) => [...p, { label: "", href: "" }])}
            >
              + リンクを追加
            </Button>
          </Box>
          {actionError && (
            <Text size="xs" c="red">
              {actionError}
            </Text>
          )}
          <Group justify="flex-end" mt="xs">
            <Button size="xs" variant="subtle" color="gray" onClick={() => setEditingProfile(false)}>
              キャンセル
            </Button>
            <Button size="xs" color="green" loading={profileSaving} onClick={saveProfile}>
              保存
            </Button>
          </Group>
          </Stack>
        </form>
      </Modal>

      {/* Header-image banner crop modal */}
      <Modal
        opened={cropModalOpen}
        onClose={() => {
          if (profileUploading) return;
          setCropModalOpen(false);
          setCropSource((cs) => {
            if (cs) URL.revokeObjectURL(cs.url);
            return null;
          });
        }}
        centered={!kbOpen}
        withCloseButton
        title="ヘッダー画像をクロップ"
        size="md"
      >
        {cropSource ? (
          <BannerCropper
            src={cropSource.url}
            uploading={profileUploading}
            onApply={onBannerApply}
            onCancel={() => {
              setCropModalOpen(false);
              setCropSource((cs) => {
                if (cs) URL.revokeObjectURL(cs.url);
                return null;
              });
            }}
          />
        ) : null}
      </Modal>

      {/* アイコンの切り抜き */}
      <Modal
        opened={!!avatarCrop}
        onClose={() => {
          if (!avatarUploading) closeAvatarCrop();
        }}
        centered={!kbOpen}
        withCloseButton
        title="アイコンを切り抜く"
        size="md"
      >
        {avatarCrop ? (
          <BannerCropper
            src={avatarCrop.url}
            aspect={1}
            outW={1024}
            round
            uploading={avatarUploading}
            onApply={onAvatarApply}
            onCancel={closeAvatarCrop}
          />
        ) : null}
      </Modal>

      {/* External-link menu add/edit modal (admin only) */}
      <Modal
        opened={linkModal.open}
        onClose={() => setLinkModal((m) => ({ ...m, open: false }))}
        centered
        withCloseButton
        title={linkModal.editingId ? "外部リンクを編集" : "外部リンクを追加"}
      >
        <Stack>
          <TextInput
            label="ラベル"
            value={linkModal.label}
            onChange={(e) => {
              const v = e.currentTarget.value;
              setLinkModal((m) => ({ ...m, label: v }));
            }}
            placeholder="例: ネタ帳"
          />
          <TextInput
            label="URL"
            value={linkModal.href}
            onChange={(e) => {
              const v = e.currentTarget.value;
              setLinkModal((m) => ({ ...m, href: v }));
            }}
            placeholder="https://..."
          />
          <TextInput
            label="アイコン（絵文字）"
            value={linkModal.icon}
            onChange={(e) => {
              const v = e.currentTarget.value;
              setLinkModal((m) => ({ ...m, icon: v }));
            }}
            placeholder="例: 🔖"
          />
          {linkError && (
            <Text size="sm" c="red">
              {linkError}
            </Text>
          )}
          <Group justify="flex-end">
            <Button
              variant="default"
              size="xs"
              onClick={() => setLinkModal((m) => ({ ...m, open: false }))}
            >
              キャンセル
            </Button>
            <Button size="xs" color="green" loading={linkSaving} onClick={saveLink}>
              保存
            </Button>
          </Group>
        </Stack>
      </Modal>

      {/* Realtime chat moved into the main-column チャット tab (SegmentedControl
          next to タイムライン). The bottom-right floating bubble was removed;
          chat is now a first-class tab with its own unread badge on the tab. */}

      {/* Beagle bark: when the chat window is closed and someone @mentions the
          current user, the beagle icon barks in the center of the screen for
          extra attention (on top of the unread badge below). Remounts on each
          new mention via `key={barkKey}` so the CSS animation restarts. */}
      {barkKey > 0 && (
        <div key={barkKey} className="bguru-bark-overlay" aria-hidden="true">
          <div className="bguru-bark-ring" style={{ animationDelay: "0.00s" }} />
          <div className="bguru-bark-ring" style={{ animationDelay: "0.18s" }} />
          <div className="bguru-bark-ring" style={{ animationDelay: "0.36s" }} />
          <div className="bguru-bark-beagle">
            <img src="/icon-chat.png" alt="" draggable={false} />
            <span className="bguru-bark-woof">ワン！</span>
          </div>
          {barkFrom && (
            <div className="bguru-bark-caption">
              {barkFrom} さんがあなたに吠えました
            </div>
          )}
        </div>
      )}

      {/* TEMP diagnostic: client JS error badge (bottom-left). Remove with the
          GlobalError listeners above after root cause is found. */}
      {clientErr && (
        <div
          onClick={() => setClientErr(null)}
          title="クリックで閉じる（一時診断用）"
          style={{
            position: "fixed",
            left: 12,
            bottom: 12,
            zIndex: 9999,
            maxWidth: "72vw",
            background: "#c0392b",
            color: "#fff",
            padding: "8px 12px",
            borderRadius: 8,
            fontSize: "0.75rem",
            lineHeight: 1.4,
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
            cursor: "pointer",
            boxShadow: "0 2px 10px rgba(0,0,0,.35)",
            pointerEvents: "auto",
          }}
        >
          <b>JSエラー:</b> {clientErr.msg}{" "}
          <span style={{ opacity: 0.75 }}>({clientErr.at})</span>
        </div>
      )}
          <style>{`
        .bguru-bark-btn {
          background: var(--bg-surface);
          border: 1px solid var(--border-green);
          box-shadow: 0 2px 4px rgba(0,0,0,0.18);
          transition: box-shadow 0.12s ease, transform 0.08s ease;
        }
        .bguru-bark-btn:hover {
          box-shadow: 0 3px 7px rgba(0,0,0,0.26);
        }
        .bguru-bark-btn:active {
          transform: translateY(1px);
          box-shadow: 0 1px 2px rgba(0,0,0,0.16);
        }
        /* Beagle "bark" overlay — the bubble icon barks in the center of the
           screen when the user is @mentioned while the chat is closed. */
        .bguru-bark-overlay {
          position: fixed;
          inset: 0;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          z-index: 3200;
          pointer-events: none;
          animation: bguruBarkFade 2.6s ease forwards;
        }
        @keyframes bguruBarkFade {
          0%, 68% { opacity: 1; }
          100% { opacity: 0; }
        }
        .bguru-bark-beagle {
          position: relative;
          width: 96px;
          height: 96px;
          animation: bguruBarkBounce 0.9s cubic-bezier(.18,.89,.32,1.2) both;
        }
        .bguru-bark-beagle img {
          width: 100%;
          height: 100%;
          object-fit: contain;
          filter: drop-shadow(0 5px 12px rgba(0,0,0,0.32));
        }
        @keyframes bguruBarkBounce {
          0% { transform: scale(0); opacity: 0; }
          40% { transform: scale(1.18); opacity: 1; }
          62% { transform: scale(0.96); }
          80% { transform: scale(1.04); }
          100% { transform: scale(1); }
        }
        .bguru-bark-woof {
          position: absolute;
          top: -34px;
          left: 50%;
          transform: translateX(-50%);
          font-size: 21px;
          font-weight: 800;
          color: #1F90FF;
          white-space: nowrap;
          text-shadow: 0 2px 6px rgba(255,255,255,0.92);
        }
        .bguru-bark-ring {
          position: absolute;
          width: 120px;
          height: 120px;
          border-radius: 50%;
          border: 3px solid rgba(31,144,255,0.65);
          opacity: 0;
          animation: bguruBarkRing 1.5s ease-out forwards;
        }
        @keyframes bguruBarkRing {
          0% { transform: scale(0.4); opacity: 0.95; }
          100% { transform: scale(2.6); opacity: 0; }
        }
        .bguru-bark-caption {
          margin-top: 14px;
          font-size: 0.875rem;
          font-weight: 600;
          color: var(--text-body);
          background: var(--bg-surface);
          border: 1px solid var(--border-green);
          padding: 6px 12px;
          border-radius: 999px;
          box-shadow: 0 2px 8px rgba(0,0,0,0.12);
        }
      `}</style>
      {/* admin「部活管理」モーダル（左SBの歯車から。追加/編集/削除＝非表示化/復元） */}
      <ClubManagerModal
        opened={clubManagerOpen}
        onClose={() => setClubManagerOpen(false)}
        clubs={clubCatalogState.clubs}
        onChanged={loadClubCatalog}
      />
      <MutedWordsModal
        opened={mutedWordsOpen}
        onClose={() => setMutedWordsOpen(false)}
        onChanged={() => {
          loadFeed(undefined, searchQueryRef.current.trim() || undefined);
          loadersRef.current?.loadHot();
        }}
        onUnblocked={(id) => afterBlock(id, false)}
      />
      <SafetyHost onBlocked={(id) => afterBlock(id, true)} />
</AppShell>
  );
}

/** 左サイドバー「部活」の1行（クラブ or すべて/未設定）。アクティブは緑。
 *  アクティビティ数 > 0 のときだけニュートラル（グレー）バッジを表示。数字は直近7日の投稿+コメント数。 */
/** タイムライン上部の部活チップの列（2026-11-08 から試しに隠している）。 */
const CLUB_BAR_ENABLED = false;

function ClubNavRow({
  label,
  activity,
  trend,
  active,
  dashed,
  onClick,
  hidden,
  onToggleHidden,
  pinned,
  onTogglePinned,
}: {
  label: string;
  activity?: number;
  trend?: "up" | "flat" | "down";
  active: boolean;
  dashed?: boolean;
  onClick: () => void;
  /** Per-user visibility toggle (drikin 2026-10-02). Undefined = don't render
   *  the eye (「すべて」/「未設定」 don't get one). */
  hidden?: boolean;
  onToggleHidden?: () => void;
  /** Per-user pin (snize 2026-10-17). Undefined = no pin button. */
  pinned?: boolean;
  onTogglePinned?: () => void;
}) {
  const activityCount = activity ?? 0;
  return (
    <UnstyledButton
      onClick={onClick}
      aria-pressed={active}
      className="club-nav-row"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        width: "100%",
        padding: "7px 12px",
        borderRadius: 8,
        fontSize: "0.8438rem",
        color: "var(--text-primary)",
        background: active ? "var(--bg-tinted)" : "transparent",
        fontWeight: active ? 600 : 500,
        marginTop: 2,
        marginBottom: 2,
        opacity: hidden ? 0.45 : undefined,
        ...(dashed ? { border: "1px dashed var(--border-default)", borderLeft: "3px solid var(--border-default)" } : {}),
      }}
    >
      {onToggleHidden && (
        <Box
          component="button"
          aria-label={hidden ? `${label} を表示` : `${label} を非表示`}
          aria-pressed={!!hidden}
          title={hidden ? `${label} の投稿をタイムラインに表示する` : `${label} の投稿をタイムラインから隠す`}
          onClick={(e: React.MouseEvent) => {
            e.stopPropagation(); // 行クリック（部活選択）と競合させない
            onToggleHidden();
          }}
          style={{
            background: "none",
            border: "none",
            padding: 0,
            cursor: "pointer",
            color: hidden ? "var(--text-secondary)" : "var(--text-primary)",
            display: "inline-flex",
            flexShrink: 0,
            // 固定幅で目玉をラベルの左に揃える（drikin 2026-10-03「部活ラベルの
            // 左側に置く」）。ラベル長が違っても目玉が縦に並ぶ。
            width: 17,
            justifyContent: "center",
          }}
        >
          {/* 単色インラインSVG目玉（drikin嗜好: 絵文字ではなくモノクロアイコン）。
              hidden は目玉に斜線を引いた closed-eye。 */}
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
            <circle cx="12" cy="12" r="3" />
            {hidden && <line x1="3" y1="3" x2="21" y2="21" />}
          </svg>
        </Box>
      )}
      <span
        style={{
          flex: 1,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          color: active ? "var(--text-green)" : undefined,
        }}
      >
        {label}
      </span>
      {(trend === "up" || trend === "down") && (
        <span
          aria-hidden
          title={trend === "up" ? "直近24hの投稿数が前日より増加" : "直近24hの投稿数が前日より減少"}
          style={{
            fontSize: "0.75rem",
            lineHeight: 1,
            color: trend === "up" ? "#2f9e44" : "#e03131",
            flexShrink: 0,
          }}
        >
          {trend === "up" ? "↑" : "↓"}
        </span>
      )}
      {activityCount > 0 && (
        <Badge
          size="xs"
          radius="xl"
          variant="light"
          color="gray"
          title="直近7日の投稿・コメント数（アクティビティ）"
          style={{ minWidth: 24, textAlign: "center" }}
        >
          {activityCount}
        </Badge>
      )}
      {onTogglePinned && (
        <Box
          component="button"
          className="club-pin-btn"
          // aria-label は必須: 選択行への自動スクロールが
          // `button[aria-pressed="true"]:not([aria-label])` で行を探すため、
          // 無いとピン済みボタンが選択行と誤認される。
          aria-label={pinned ? `${label} のピン留めを外す` : `${label} をピン留め`}
          aria-pressed={!!pinned}
          title={pinned ? "ピン留めを外す（活性度順に戻す）" : "ピン留め（一覧の先頭に固定）"}
          onClick={(e: React.MouseEvent) => {
            e.stopPropagation(); // 行クリック（部活選択）と競合させない
            onTogglePinned();
          }}
          style={{
            background: "none",
            border: "none",
            padding: 0,
            cursor: "pointer",
            color: pinned ? "var(--text-green)" : "var(--text-secondary)",
            display: "inline-flex",
            flexShrink: 0,
            width: 17,
            justifyContent: "center",
          }}
        >
          <PinIcon size={14} filled={!!pinned} />
        </Box>
      )}
    </UnstyledButton>
  );
}

/** 単色インラインSVGのピン（drikin嗜好: 絵文字ではなくモノクロアイコン）。 */
function PinIcon({ size, filled }: { size: number; filled?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <line x1="12" y1="17" x2="12" y2="22" />
      <path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z" />
    </svg>
  );
}

/** モバイル部活バーの1チップ。横スクロールで並べる前提なので、幅は内容に任せて
 *  折り返さない（`flexShrink: 0`）。選択中は緑の塗りで、左サイドバーの
 *  `ClubNavRow` と同じ「緑 = 選択中」の語彙を保つ。 */
function ClubChip({
  label,
  activity,
  pinned,
  active,
  onClick,
}: {
  label: string;
  activity?: number;
  /** ピン留め中は先頭に並び、小さなピンを添える（ピン操作はサイドバーで）。 */
  pinned?: boolean;
  active: boolean;
  onClick: () => void;
}) {
  const activityCount = activity ?? 0;
  return (
    <UnstyledButton
      onClick={onClick}
      aria-pressed={active}
      data-club-chip={active ? "active" : "idle"}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        flexShrink: 0,
        padding: "5px 11px",
        borderRadius: 999,
        fontSize: "0.8125rem",
        lineHeight: 1.2,
        whiteSpace: "nowrap",
        border: `1px solid ${active ? "transparent" : "var(--border-default)"}`,
        background: active ? "var(--text-green)" : "transparent",
        color: active ? "#fff" : "var(--text-primary)",
        fontWeight: active ? 600 : 500,
      }}
    >
      {pinned && <PinIcon size={11} filled />}
      {label}
      {activityCount > 0 && (
        <span
          aria-hidden
          style={{
            fontSize: "0.6875rem",
            opacity: active ? 0.85 : 0.55,
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {activityCount}
        </span>
      )}
    </UnstyledButton>
  );
}

/* admin「部活管理」モーダル: 部活ラベルの追加/編集/削除（＝非表示化）/復元。
 * DB(clubs)管理。削除は active=false（既存投稿のラベルは維持）・システム予約(manual)は削除不可。 */
function ClubManagerModal({
  opened,
  onClose,
  clubs,
  onChanged,
}: {
  opened: boolean;
  onClose: () => void;
  clubs: {
    key: string;
    name: string;
    category: string;
    definition: string;
    active: boolean;
    manual: boolean;
    sort: number;
  }[];
  onChanged: () => void;
}) {
  const [addKey, setAddKey] = useState("");
  const [addName, setAddName] = useState("");
  const [addCat, setAddCat] = useState("");
  const [addDef, setAddDef] = useState("");
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editCat, setEditCat] = useState("");
  const [editDef, setEditDef] = useState("");
  const [busy, setBusy] = useState(false);
  const [genBusy, setGenBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const api = async (url: string, init?: RequestInit) => {
    const r = await fetch(url, { cache: "no-store", ...init });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d?.error || "エラー");
    return d;
  };

  // 名前（+キー/カテゴリ）から「AI判定定義」をさくらのAIで自動生成して欄に反映する
  const generateDef = async (target: "add" | "edit") => {
    const name = (target === "add" ? addName : editName).trim();
    if (!name) {
      setError("名前を入力してから「AIで生成」してください");
      return;
    }
    setGenBusy(true);
    setError("");
    setNotice("AIが判定定義を考えています…");
    try {
      const d = await api("/api/clubs/catalog/generate-definition", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: (target === "add" ? addKey : editingKey ?? "").trim(),
          name,
          category: (target === "add" ? addCat : editCat).trim(),
        }),
      });
      if (target === "add") setAddDef(d.definition);
      else setEditDef(d.definition);
      setNotice("AI判定定義を生成しました（確認して追加/保存してください）");
    } catch (e: any) {
      setError(e.message);
    } finally {
      setGenBusy(false);
    }
  };

  const addClub = async () => {
    const key = addKey.trim();
    const name = addName.trim();
    if (!key || !name) {
      setError("キーと名前は必須です");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api("/api/clubs/catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, name, category: addCat.trim(), definition: addDef.trim() }),
      });
      setAddKey("");
      setAddName("");
      setAddCat("");
      setAddDef("");
      setNotice("追加しました");
      onChanged();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (c: {
    key: string;
    name: string;
    category: string;
    definition: string;
  }) => {
    setEditingKey(c.key);
    setEditName(c.name);
    setEditCat(c.category);
    setEditDef(c.definition);
    setError("");
  };

  const saveEdit = async () => {
    if (!editingKey) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(`/api/clubs/catalog/${encodeURIComponent(editingKey)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: editName.trim(), category: editCat.trim(), definition: editDef.trim() }),
      });
      setEditingKey(null);
      setNotice("保存しました");
      onChanged();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async (c: { key: string; active: boolean; manual: boolean }) => {
    if (c.active && c.manual) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(`/api/clubs/catalog/${encodeURIComponent(c.key)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active: !c.active }),
      });
      setNotice(c.active ? "非表示にしました（既存ラベルは維持）" : "表示に戻しました");
      onChanged();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const sorted = [...clubs].sort((a, b) => a.sort - b.sort || a.key.localeCompare(b.key));

  return (
    <Modal opened={opened} onClose={onClose} title="部活管理" size="lg" centered withinPortal>
      <Stack gap="xs">
        {error && (
          <Text size="sm" c="red">
            {error}
          </Text>
        )}
        {notice && (
          <Text size="sm" c="green">
            {notice}
          </Text>
        )}

        <Paper p="xs" radius="md" withBorder>
          <Text fw={700} size="sm" mb={6}>
            部活を追加
          </Text>
          <Group gap="xs" grow wrap="wrap">
            <TextInput
              label="キー(小文字英数)"
              value={addKey}
              onChange={(e) => setAddKey(e.currentTarget.value)}
              placeholder="例: space"
            />
            <TextInput
              label="名前"
              value={addName}
              onChange={(e) => setAddName(e.currentTarget.value)}
              placeholder="例: 宇宙部"
            />
          </Group>
          <TextInput
            label="カテゴリ"
            mt={6}
            value={addCat}
            onChange={(e) => setAddCat(e.currentTarget.value)}
            placeholder="例: テック（空なら「その他」）"
          />
          <FitTextarea
            label="AI判定定義"
            mt={6}
            value={addDef}
            onChange={(e) => setAddDef(e.currentTarget.value)}
            placeholder="例: 宇宙・天体・惑星・宇宙開発の話"
            autosize
            minRows={1}
          />
          <Group gap="xs" mt={8} wrap="wrap">
            <Button size="xs" onClick={addClub} loading={busy}>
              追加
            </Button>
            <Button
              size="xs"
              variant="light"
              color="indigo"
              onClick={() => generateDef("add")}
              loading={genBusy}
              disabled={!addName.trim()}
            >
              ✨ AIで生成（判定定義）
            </Button>
          </Group>
        </Paper>

        <Divider label="一覧" labelPosition="left" />

        <Box style={{ maxHeight: "min(50vh, 420px)", overflowY: "auto", overscrollBehavior: "contain" }}>
          <Stack gap={6}>
            {sorted.map((c) => {
              if (editingKey === c.key) {
                return (
                  <Paper key={c.key} p="xs" radius="md" withBorder>
                    <TextInput label="名前" size="xs" value={editName} onChange={(e) => setEditName(e.currentTarget.value)} />
                    <TextInput label="カテゴリ" size="xs" mt={4} value={editCat} onChange={(e) => setEditCat(e.currentTarget.value)} />
                    <FitTextarea label="AI判定定義" size="xs" mt={4} value={editDef} onChange={(e) => setEditDef(e.currentTarget.value)} autosize minRows={1} />
                    <Group gap="xs" mt={6} wrap="wrap">
                      <Button size="xs" onClick={saveEdit} loading={busy}>
                        保存
                      </Button>
                      <Button size="xs" variant="light" color="indigo" onClick={() => generateDef("edit")} loading={genBusy} disabled={!editName.trim()}>
                        ✨ AIで生成（判定定義）
                      </Button>
                      <Button size="xs" variant="subtle" color="gray" onClick={() => setEditingKey(null)}>
                        キャンセル
                      </Button>
                    </Group>
                  </Paper>
                );
              }
              return (
                <Group
                  key={c.key}
                  gap="xs"
                  align="center"
                  wrap="wrap"
                  style={{ borderBottom: "1px solid var(--border-default)", paddingBottom: 6 }}
                >
                  <Text
                    size="sm"
                    fw={600}
                    style={{
                      width: 150,
                      textDecoration: c.active ? undefined : "line-through",
                      color: c.active ? undefined : "var(--text-secondary)",
                    }}
                  >
                    {c.name}
                  </Text>
                  <Badge size="xs" variant="light" color="gray">
                    {c.key}
                  </Badge>
                  <Badge size="xs" variant="light" color="blue">
                    {c.category}
                  </Badge>
                  {!c.active && (
                    <Badge size="xs" color="gray">
                      非表示
                    </Badge>
                  )}
                  {c.manual && (
                    <Badge size="xs" color="indigo">
                      予約
                    </Badge>
                  )}
                  <Group gap={4} style={{ marginLeft: "auto" }}>
                    <ActionIcon size="sm" variant="subtle" color="blue" title="編集" aria-label="編集" onClick={() => startEdit(c)}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                      </svg>
                    </ActionIcon>
                    <ActionIcon
                      size="sm"
                      variant="subtle"
                      color={c.active ? "red" : "green"}
                      disabled={c.active && c.manual}
                      title={c.active ? "非表示にする（削除）" : "表示に戻す"}
                      aria-label={c.active ? "削除" : "復元"}
                      onClick={() => toggleActive(c)}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        {c.active ? (
                          <>
                            <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m2 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                            <line x1="10" y1="11" x2="10" y2="17" />
                            <line x1="14" y1="11" x2="14" y2="17" />
                          </>
                        ) : (
                          <path d="M4 12v2a6 6 0 0 0 12 0v-2M12 4v6" />
                        )}
                      </svg>
                    </ActionIcon>
                  </Group>
                </Group>
              );
            })}
          </Stack>
        </Box>
      </Stack>
    </Modal>
  );
}

/** 左サイドバーの行の右の数（☆・🔖 の件数、チャットの在線）。 */
function NavCount({ n, suffix }: { n: number; suffix?: string }) {
  return (
    <span style={{ opacity: 0.6, fontSize: "0.6875rem", fontWeight: 500 }}>
      {n}
      {suffix}
    </span>
  );
}

/** 未読の赤い丸（上のタブと同じ見た目）。 */
function NavUnread({ n }: { n: number }) {
  return (
    <span
      style={{
        minWidth: 18,
        height: 18,
        borderRadius: 9,
        padding: "0 5px",
        background: "#e03131",
        color: "#fff",
        fontSize: "0.6875rem",
        fontWeight: 700,
        lineHeight: "18px",
        textAlign: "center",
        display: "inline-block",
      }}
    >
      {n > 99 ? "99+" : n}
    </span>
  );
}

/** 下のタブの ✉️ DM の未読数（赤い丸）。 */
function DmTabCount() {
  const n = useDmUnread();
  return n > 0 ? <span className="ui-b-count" aria-hidden="true">{n > 9 ? "9+" : n}</span> : null;
}

function DmNavUnread() {
  const n = useDmUnread();
  return n > 0 ? <NavUnread n={n} /> : null;
}


/** ↩️ The message a chat reply answers, above the reply's bubble: who and its first words.
 *  Click → scroll to it and flash it (2026-11-12 フィードバック「どのコメントへの返信なのかわかりやすく」). */
function ChatReplyQuote({ reply, mine }: { reply: { id: number; authorName: string | null; excerpt: string }; mine: boolean }) {
  const gone = !reply.authorName && !reply.excerpt;
  const jump = () => {
    const el = typeof document !== "undefined" ? document.getElementById(`chat-msg-${reply.id}`) : null;
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.animate?.([{ background: "rgba(22,163,74,0.18)" }, { background: "transparent" }], { duration: 1400, easing: "ease-out" });
  };
  return (
    <button
      type="button"
      onClick={jump}
      disabled={gone}
      title={gone ? undefined : "元のメッセージへ"}
      style={{
        all: "unset",
        cursor: gone ? "default" : "pointer",
        display: "flex",
        maxWidth: "100%",
        minWidth: 0,
        boxSizing: "border-box",
        marginBottom: 3,
        marginLeft: mine ? 0 : 4,
        padding: "2px 8px",
        borderLeft: "3px solid var(--mantine-color-green-6)",
        borderRadius: 4,
        background: "var(--bg-subtle)",
        fontSize: 11.5,
        lineHeight: 1.35,
        color: "var(--mantine-color-dimmed)",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        alignSelf: mine ? "flex-end" : "flex-start",
      }}
    >
      {gone ? (
        "↩︎ 元のメッセージは消えました"
      ) : (
        <>
          <span style={{ color: "var(--mantine-color-green-7)", fontWeight: 600, flexShrink: 0 }}>↩︎ {reply.authorName ?? ""}</span>
          {/* 冒頭は自分の幅で切る（中の span が枠の外へ伸びて、チャットが横にはみ出したと数えられないように）。 */}
          <span
            style={{
              flex: "1 1 auto",
              minWidth: 0,
              paddingLeft: 6,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {reply.excerpt}
          </span>
        </>
      )}
    </button>
  );
}
