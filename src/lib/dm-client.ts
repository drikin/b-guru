"use client";
/* ✉️ 簡易 DM の Web クライアントの状態（React の外。minigame-client.ts と同じ形で useSyncExternalStore から読む）。
 *
 *   loadDm()         GET /api/dm — 200 = 使える（一覧・未読）、404 = 出していない（DM の部品を出さない）
 *   openDmList() / openDm(peer) / closeDm()   一覧・1 つの会話を開く（チャットの上に重ねる）
 *   sendDmMessage()  楽観的に出して POST、client_id で突き合わせる（チャットと同じ考え方）
 *   applyDmEvent()   /api/posts/stream の `event: dm`（受け取る人ごとの DTO）
 * DM は 30 日で消える: 期限を過ぎたものはここでも隠す。 */
import { newChatClientId } from "./chat-optimistic";
import { toggleReactionOptimistic, type OptimisticReaction } from "./reaction-optimistic";
import {
  dropDmPhotoJob,
  dropUnsentPhotoJobs,
  permanentUploadFailure,
  photoUploadError,
  setDmPhotoJob,
  takeDmPhotoJob,
  uploadDmPhotoJob,
  type PickedPhoto,
} from "./dm-photos-client";

export type DmPeer = { user_id: string; name: string | null; avatar: string | null };
export type DmMessage = {
  id: number;
  from_id: string;
  to_id: string;
  peer_id: string;
  body: string;
  /** 付けた写真（/api/media/dm-…。送信中はプレビューの blob: URL）。 */
  images?: string[];
  created_at: string;
  is_author: boolean;
  /** 送った本人が直した（「編集済み」）。古いサーバには無い。 */
  edited?: boolean;
  edited_at?: string | null;
  /** リアクション（チャットと同じ形）。古いサーバ・一覧の last_message には無い／空。 */
  reactions?: OptimisticReaction[];
  client_id?: string;
  /** 送信中（まだサーバの ID が無い: 負の ID）・失敗。 */
  pending?: boolean;
  failed?: boolean;
};
export type DmConversation = { peer: DmPeer; last_message: DmMessage; unread_count: number };

export const DM_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface DmSnapshot {
  status: "unknown" | "enabled" | "disabled";
  unread: number;
  conversations: DmConversation[];
  /** 開いているか。peer が null なら一覧、あれば会話。 */
  open: boolean;
  peer: DmPeer | null;
  messages: DmMessage[];
  canSend: boolean;
  /** ⃠ 自分がこの人をブロック中（会話は出ない）。 */
  blocked?: boolean;
  loadingThread: boolean;
  error: string | null;
}

const INITIAL: DmSnapshot = {
  status: "unknown",
  unread: 0,
  conversations: [],
  open: false,
  peer: null,
  messages: [],
  canSend: true,
  loadingThread: false,
  error: null,
};
let snap: DmSnapshot = INITIAL;
const listeners = new Set<() => void>();

function set(patch: Partial<DmSnapshot>): void {
  snap = { ...snap, ...patch };
  for (const l of listeners) l();
}
export function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}
export const getSnapshot = (): DmSnapshot => snap;
export const getServerSnapshot = (): DmSnapshot => INITIAL;

// ---- 純粋な部分（テストする） ----

/** 期限を過ぎたものを落とす（送信中のものは残す）。 */
export function pruneExpired<T extends { created_at: string; pending?: boolean }>(list: T[], now = Date.now()): T[] {
  return list.filter((m) => m.pending || now - new Date(m.created_at).getTime() < DM_TTL_MS);
}

/** 届いた 1 件を会話に入れる: 同じ ID か同じ client_id（自分の楽観的な吹き出し）なら置き換え、無ければ足す。ID 順。 */
export function reconcileDm(list: DmMessage[], m: DmMessage): DmMessage[] {
  const i = list.findIndex((x) => x.id === m.id || (!!m.client_id && x.client_id === m.client_id));
  const next = i >= 0 ? list.map((x, j) => (j === i ? { ...m, pending: false, failed: false } : x)) : [...list, m];
  return next.sort((a, b) => (a.id < 0 ? Infinity : a.id) - (b.id < 0 ? Infinity : b.id));
}

/** 一覧に 1 件を反映（その相手の会話を先頭に、相手からなら未読 +1。開いて見ているなら増やさない）。 */
export function applyToConversations(
  list: DmConversation[],
  m: DmMessage,
  peer: DmPeer,
  viewing: boolean
): DmConversation[] {
  const prev = list.find((c) => c.peer.user_id === peer.user_id);
  const before = prev?.unread_count ?? 0;
  const unread = m.is_author ? before : viewing ? 0 : before + 1;
  const conv: DmConversation = { peer, last_message: m, unread_count: unread };
  return [conv, ...list.filter((c) => c.peer.user_id !== peer.user_id)];
}

/** 同じ ID の発言を直したものに差し替える（リアクションは届いたものを優先、無ければ今のまま）。 */
export function replaceEditedDm(list: DmMessage[], m: DmMessage): DmMessage[] {
  return list.map((x) => (x.id === m.id ? { ...x, ...m, reactions: m.reactions ?? x.reactions, pending: false, failed: false } : x));
}

/** 1 件のリアクションを差し替える。 */
export function setDmReactions(list: DmMessage[], id: number, reactions: OptimisticReaction[]): DmMessage[] {
  return list.map((x) => (x.id === id ? { ...x, reactions } : x));
}

// ---- ネットワーク ----

type Body = Record<string, unknown> & { error?: string; code?: string };
async function api(path: string, init?: RequestInit): Promise<{ status: number; body: Body | null }> {
  try {
    const r = await fetch(path, {
      cache: "no-store",
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    let body: Body | null = null;
    try {
      body = (await r.json()) as Body;
    } catch {
      body = null;
    }
    return { status: r.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

let loading: Promise<void> | null = null;
export function loadDm(): Promise<void> {
  loading ??= (async () => {
    try {
      const r = await api("/api/dm");
      if (r.status === 404 || r.status === 401) {
        set({ status: "disabled" });
        return;
      }
      if (r.status !== 200 || !r.body) return;
      set({
        status: "enabled",
        conversations: pruneConversations((r.body.conversations as DmConversation[]) ?? []),
        unread: Number(r.body.unread_count ?? 0),
      });
    } finally {
      loading = null;
    }
  })();
  return loading;
}

function pruneConversations(list: DmConversation[]): DmConversation[] {
  const now = Date.now();
  return list.filter((c) => now - new Date(c.last_message.created_at).getTime() < DM_TTL_MS);
}

export function openDmList(): void {
  dropUnsentPhotoJobs(snap.messages);
  set({ open: true, peer: null, messages: [], error: null });
  void loadDm();
}

export function closeDm(): void {
  dropUnsentPhotoJobs(snap.messages);
  set({ open: false, peer: null, messages: [], error: null });
}

/** 会話を開く（チャットの名前から: 名前とアイコンは分かっている）。 */
export async function openDm(peer: DmPeer): Promise<void> {
  dropUnsentPhotoJobs(snap.messages);
  set({ open: true, peer, messages: [], loadingThread: true, error: null, canSend: true, blocked: false });
  const r = await api(`/api/dm/${encodeURIComponent(peer.user_id)}`);
  if (snap.peer?.user_id !== peer.user_id) return; // 別の会話へ移った
  if (r.status !== 200 || !r.body) {
    set({ loadingThread: false, error: r.body?.error ?? "読み込めませんでした" });
    return;
  }
  const messages = pruneExpired((r.body.messages as DmMessage[]) ?? []);
  set({
    peer: (r.body.peer as DmPeer) ?? peer,
    messages,
    canSend: r.body.can_send !== false,
    blocked: r.body.blocked === true,
    loadingThread: false,
  });
  markSeen();
}

/** ⃠ ブロックを変えたあと: 一覧と、開いている会話を読み直す（グループの発言も「ブロック中の人の発言です」に変わる）。 */
export function refreshAfterBlock(): void {
  void loadDm();
  if (snap.open && snap.peer) void openDm(snap.peer);
  void import("./gdm-client").then((g) => {
    const cur = g.getGdmSnapshot().current;
    if (cur) void g.openGroup(cur.id);
  });
}

let readTimer: ReturnType<typeof setTimeout> | null = null;
/** 開いている会話を最後まで読んだことにする（少しまとめて送る）。 */
function markSeen(): void {
  const peer = snap.peer;
  if (!peer) return;
  const last = [...snap.messages].reverse().find((m) => m.id > 0 && !m.is_author);
  // 一覧の未読はすぐ消す
  const conv = snap.conversations.find((c) => c.peer.user_id === peer.user_id);
  if (conv && conv.unread_count > 0) {
    set({
      conversations: snap.conversations.map((c) => (c.peer.user_id === peer.user_id ? { ...c, unread_count: 0 } : c)),
      unread: Math.max(0, snap.unread - conv.unread_count),
    });
  }
  if (!last) return;
  if (readTimer) clearTimeout(readTimer);
  readTimer = setTimeout(async () => {
    const r = await api(`/api/dm/${encodeURIComponent(peer.user_id)}/read`, {
      method: "POST",
      body: JSON.stringify({ last_read_id: last.id }),
    });
    if (r.status === 200 && r.body) set({ unread: Number(r.body.unread_count ?? snap.unread) });
  }, 400);
}

let tempSeq = 0;
export async function sendDmMessage(text: string, photos: PickedPhoto[] = []): Promise<boolean> {
  const peer = snap.peer;
  const body = text.trim();
  if (!peer || (!body && photos.length === 0)) return false;
  const clientId = newChatClientId();
  const previews = setDmPhotoJob(clientId, photos);
  const temp: DmMessage = {
    id: -++tempSeq,
    from_id: "",
    to_id: peer.user_id,
    peer_id: peer.user_id,
    body,
    images: previews,
    created_at: new Date().toISOString(),
    is_author: true,
    client_id: clientId,
    pending: true,
  };
  set({ messages: [...snap.messages, temp], error: null });
  return deliver(peer, temp);
}

async function deliver(peer: DmPeer, temp: DmMessage): Promise<boolean> {
  let images: string[] | undefined;
  try {
    images = await uploadDmPhotoJob(temp.client_id);
  } catch (e) {
    if (!(snap.peer?.user_id === peer.user_id)) {
      dropDmPhotoJob(temp.client_id); // 会話を離れた後の失敗: 写真を残さない
      return false;
    }
    if (permanentUploadFailure(e)) {
      // 再送しても通らない: 吹き出しを消して、本文と写真を入力欄へ戻す（チャットと同じ）。
      const back = { body: temp.body, photos: takeDmPhotoJob(temp.client_id) };
      if (restoreHandler) restoreHandler(back);
      else back.photos.forEach((ph) => URL.revokeObjectURL(ph.preview));
      set({
        messages: snap.messages.filter((x) => !(x.client_id === temp.client_id && x.id < 0)),
        error: photoUploadError(e),
      });
    } else {
      set({
        messages: snap.messages.map((x) => (x.client_id === temp.client_id && x.id < 0 ? { ...x, pending: false, failed: true } : x)),
        error: photoUploadError(e),
      });
    }
    return false;
  }
  const r = await api(`/api/dm/${encodeURIComponent(peer.user_id)}`, {
    method: "POST",
    body: JSON.stringify({ body: temp.body, client_id: temp.client_id, ...(images ? { images } : {}) }),
  });
  if (r.status === 201 && r.body?.message) {
    dropDmPhotoJob(temp.client_id);
    const m = r.body.message as DmMessage;
    if (snap.peer?.user_id === peer.user_id) set({ messages: reconcileDm(snap.messages, m) });
    set({ conversations: applyToConversations(snap.conversations, m, peer, true) });
    return true;
  }
  if (snap.peer?.user_id === peer.user_id) {
    set({
      messages: snap.messages.map((x) => (x.client_id === temp.client_id ? { ...x, pending: false, failed: true } : x)),
      error: r.body?.error ?? "送れませんでした",
    });
  }
  return false;
}

export function retryDm(m: DmMessage): void {
  const peer = snap.peer;
  if (!peer || !m.failed) return;
  set({ messages: snap.messages.map((x) => (x.client_id === m.client_id ? { ...x, failed: false, pending: true } : x)), error: null });
  void deliver(peer, { ...m, failed: false, pending: true });
}

export function discardDm(m: DmMessage): void {
  dropDmPhotoJob(m.client_id);
  set({ messages: snap.messages.filter((x) => x.client_id !== m.client_id || x.id > 0) });
}

/** /api/posts/stream の `event: dm`。 */
export function applyDmEvent(data: unknown): void {
  if (!data || typeof data !== "object") return;
  const d = data as Record<string, unknown>;
  if (snap.status !== "enabled") {
    // 開いていなかったタブ: 一覧を読み直せば未読も揃う
    void loadDm();
    return;
  }
  if (d.action === "create" && d.message && d.peer) {
    const m = d.message as DmMessage;
    const peer = d.peer as DmPeer;
    const viewing = snap.open && snap.peer?.user_id === peer.user_id && typeof document !== "undefined" && document.visibilityState === "visible";
    if (snap.peer?.user_id === peer.user_id) set({ messages: reconcileDm(snap.messages, m) });
    set({
      conversations: applyToConversations(snap.conversations, m, peer, viewing),
      unread: typeof d.unread_count === "number" && !viewing ? d.unread_count : m.is_author || viewing ? snap.unread : snap.unread + 1,
    });
    if (viewing && !m.is_author) markSeen();
  } else if (d.action === "edit" && d.message && typeof d.message === "object") {
    applyEdited(d.message as DmMessage);
  } else if (d.action === "reaction" && typeof d.message_id === "number" && Array.isArray(d.reactions)) {
    if (snap.peer?.user_id === d.peer_id) set({ messages: setDmReactions(snap.messages, d.message_id, d.reactions as OptimisticReaction[]) });
  } else if (d.action === "read" && typeof d.peer_id === "string") {
    set({
      conversations: snap.conversations.map((c) => (c.peer.user_id === d.peer_id ? { ...c, unread_count: 0 } : c)),
      unread: typeof d.unread_count === "number" ? d.unread_count : snap.unread,
    });
  }
}

/** ✏️ 自分の DM を直す。失敗はエラー文を返す（成功は null）。 */
export async function editDmMessage(id: number, text: string): Promise<string | null> {
  const r = await api(`/api/dm/messages/${id}`, { method: "PATCH", body: JSON.stringify({ body: text.trim() }) });
  if (r.status !== 200 || !r.body?.message) return r.body?.error ?? "直せませんでした";
  applyEdited(r.body.message as DmMessage);
  return null;
}

function applyEdited(m: DmMessage): void {
  if (snap.peer?.user_id === m.peer_id) set({ messages: replaceEditedDm(snap.messages, m) });
  set({
    conversations: snap.conversations.map((c) =>
      c.last_message.id === m.id ? { ...c, last_message: { ...c.last_message, body: m.body, edited: m.edited, edited_at: m.edited_at } } : c
    ),
  });
}

/** 😀 リアクションを付ける・外す（楽観的に出して、サーバの返事で置き換える。失敗したら戻す）。 */
export async function toggleDmReaction(id: number, emoji: string, myName: string): Promise<void> {
  const peerId = snap.peer?.user_id;
  const before = snap.messages.find((x) => x.id === id)?.reactions ?? [];
  set({ messages: setDmReactions(snap.messages, id, toggleReactionOptimistic(before, emoji, myName)), error: null });
  const r = await api(`/api/dm/messages/${id}/reactions`, { method: "POST", body: JSON.stringify({ emoji }) });
  if (snap.peer?.user_id !== peerId) return;
  if (r.status === 200 && Array.isArray(r.body?.reactions)) {
    set({ messages: setDmReactions(snap.messages, id, r.body.reactions as OptimisticReaction[]) });
  } else {
    set({ messages: setDmReactions(snap.messages, id, before), error: r.body?.error ?? "リアクションできませんでした" });
  }
}

/** 期限切れを隠す（開いている間、1 分ごと）。 */
export function pruneNow(): void {
  const messages = pruneExpired(snap.messages);
  const conversations = pruneConversations(snap.conversations);
  if (messages.length !== snap.messages.length || conversations.length !== snap.conversations.length) set({ messages, conversations });
}

/** テスト用。 */
export function _resetDmClientForTest(): void {
  snap = INITIAL;
  listeners.clear();
  loading = null;
}

type Restore = { body: string; photos: PickedPhoto[] };
let restoreHandler: ((r: Restore) => void) | null = null;
/** 入力欄が、送れなかった本文と写真を受け取る（開いている会話の入力欄だけ）。戻り値で外す。 */
export function onDmRestore(fn: (r: Restore) => void): () => void {
  restoreHandler = fn;
  return () => {
    if (restoreHandler === fn) restoreHandler = null;
  };
}
