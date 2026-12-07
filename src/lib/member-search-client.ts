"use client";
/* 会員を名前で探す（Web）。GET /api/members は全員の一覧を返さない（2026-12-07 オーナー決定
 * 「全員の一覧を最初から出さない（補完は可）」）ので、画面は入力に合わせて聞く。
 *
 *   useMemberSearch(q)     @ 補完・✉️ 新規 DM・👥 足す人・部長の選択。打つたびに 150 ms 待ってから ?q= を聞く
 *                          （古い問い合わせは中断、最近の問い合わせは 60 秒覚える）。q が null / 空なら聞かない。
 *   useKnownMembers()      本文の @名前 のうち会員だと分かった人（メンションの見た目に使う）。
 *   noteMentions(text)     本文の @名前 を覚えておき、まだ分からない名前はまとめて ?names= で聞く。
 *   rememberMyself(id)     自分（?ids=）— 自分へのメンションを見分けるため。
 *   memberSelfId()         /api/members の me（自分の user_id）。
 */
import { useEffect, useState, useSyncExternalStore } from "react";

export type SearchMember = { userId: string; name: string; avatar: string | null };

/** 照合の形（サーバの memberSearchKey と同じ: NFKC・小文字・空白を除く）。 */
export function memberKey(s: string | null | undefined): string {
  return String(s ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s　]/g, "");
}

export const MEMBER_SEARCH_DEBOUNCE_MS = 150;
const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 50;
const NAMES_BATCH = 100;

/* ---------------------------------------------------------------- 検索 */

const cache = new Map<string, { at: number; list: SearchMember[] }>();
let selfId: string | null = null;

export function memberSelfId(): string | null {
  return selfId;
}

function cached(key: string): SearchMember[] | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  // 最近使ったものを後ろへ（古いものから捨てる）
  cache.delete(key);
  cache.set(key, hit);
  return hit.list;
}

function store(key: string, list: SearchMember[]) {
  cache.set(key, { at: Date.now(), list });
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
}

async function getMembers(qs: string, signal?: AbortSignal): Promise<SearchMember[]> {
  const r = await fetch(`/api/members?${qs}`, { cache: "no-store", signal });
  if (!r.ok) throw new Error(`members ${r.status}`);
  const j = (await r.json()) as { members?: SearchMember[]; me?: unknown };
  if (typeof j?.me === "string") selfId = j.me;
  return (j?.members ?? []).filter((m) => m && typeof m.userId === "string" && typeof m.name === "string");
}

/** q（名前の一部）に合う会員。覚えていればすぐ、無ければ聞く（中断できる）。 */
export async function searchMembers(q: string, opts: { limit?: number; signal?: AbortSignal } = {}): Promise<SearchMember[]> {
  const key = memberKey(q);
  if (!key) return [];
  const limit = opts.limit ?? 20;
  const ck = `${limit}|${key}`;
  const hit = cached(ck);
  if (hit) return hit;
  const list = await getMembers(`q=${encodeURIComponent(q.trim())}&limit=${limit}`, opts.signal);
  store(ck, list);
  rememberMembers(list);
  return list;
}

/**
 * 入力中の q に合う会員。150 ms 打つのが止まってから聞き、新しい q が来たら古い問い合わせは中断する。
 * 答えが来るまでは前の答えを返す（候補がちらつかない — 呼ぶ側が手元で絞る）。
 */
export function useMemberSearch(q: string | null, opts: { limit?: number } = {}): { members: SearchMember[]; loading: boolean } {
  const limit = opts.limit ?? 20;
  const key = q === null ? "" : memberKey(q);
  // 答えが来た問い合わせ（key）とその答え。失敗も「来た」に数える（読み込み中のままにしない）。
  const [done, setDone] = useState<{ key: string; members: SearchMember[] }>({ key: "", members: [] });
  useEffect(() => {
    if (!key || cached(`${limit}|${key}`)) return;
    const ac = new AbortController();
    const t = setTimeout(() => {
      searchMembers(q ?? "", { limit, signal: ac.signal })
        .then((members) => {
          if (!ac.signal.aborted) setDone({ key, members });
        })
        .catch(() => {
          if (!ac.signal.aborted) setDone((d) => ({ key, members: d.members }));
        });
    }, MEMBER_SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [q, key, limit]);
  if (!key) return { members: [], loading: false };
  // 描くときは覚えた答えを見るだけ（期限切れの取り直しは上の effect）
  const hit = cache.get(`${limit}|${key}`)?.list;
  if (hit) return { members: hit, loading: false };
  return { members: done.members, loading: done.key !== key };
}

/* ------------------------------------------------- 会員だと分かった人（メンションの見た目） */

/** memberKey(name) → 会員。 */
const known = new Map<string, SearchMember>();
/** 聞いた名前（会員でなかったものも — もう聞かない）。 */
const asked = new Set<string>();
const pending = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let knownSnapshot: SearchMember[] = [];
const listeners = new Set<() => void>();

function publish() {
  knownSnapshot = [...known.values()];
  for (const l of listeners) l();
}

/** 検索の答え・自分などを「会員だと分かった人」に足す。 */
export function rememberMembers(list: readonly SearchMember[]) {
  let changed = false;
  for (const m of list) {
    const k = memberKey(m.name);
    if (!k) continue;
    asked.add(k);
    const old = known.get(k);
    if (!old || old.userId !== m.userId || old.avatar !== m.avatar) {
      known.set(k, m);
      changed = true;
    }
  }
  if (changed) publish();
}

const MENTION_RES = [/@\[([^\]]+)\]/g, /@([^\s@<\[\]]+)/g];

/** 本文の @名前（`@[名前 空白]` と `@名前`）。 */
export function mentionTokens(text: string): string[] {
  const out = new Set<string>();
  if (!text || !text.includes("@")) return [];
  for (const re of MENTION_RES) {
    for (const m of text.matchAll(re)) {
      const n = m[1].trim();
      if (n && n.length <= 64) out.add(n);
    }
  }
  return [...out];
}

/** 本文の @名前 のうちまだ分からないものを、少し待ってまとめて聞く（描く途中で呼んでよい — 覚えるだけ）。 */
export function noteMentions(text: string | null | undefined) {
  if (typeof window === "undefined" || !text) return;
  for (const n of mentionTokens(text)) {
    const k = memberKey(n);
    if (!k || asked.has(k) || pending.has(n)) continue;
    pending.add(n);
  }
  if (pending.size && !flushTimer) flushTimer = setTimeout(flushNames, 60);
}

async function flushNames() {
  flushTimer = null;
  const names = [...pending];
  pending.clear();
  for (const n of names) asked.add(memberKey(n));
  for (let i = 0; i < names.length; i += NAMES_BATCH) {
    const chunk = names.slice(i, i + NAMES_BATCH);
    try {
      rememberMembers(await getMembers(`names=${encodeURIComponent(chunk.join("\n"))}`));
    } catch {
      // 届かなかった名前はまた聞けるように
      for (const n of chunk) asked.delete(memberKey(n));
    }
  }
}

/** 自分（?ids=）。自分へのメンションの見分けと、自分の名前の補完に。 */
export async function rememberMyself(userId: string): Promise<SearchMember | null> {
  if (!userId) return null;
  try {
    const list = await getMembers(`ids=${encodeURIComponent(userId)}`);
    rememberMembers(list);
    return list.find((m) => m.userId === userId) ?? null;
  } catch {
    return null;
  }
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
const getKnown = () => knownSnapshot;
const getKnownServer = () => [] as SearchMember[];

/** 会員だと分かった人（本文に出てきた @名前・検索の答え・自分）。増えると描き直す。 */
export function useKnownMembers(): SearchMember[] {
  return useSyncExternalStore(subscribe, getKnown, getKnownServer);
}

/** テスト用: 今分かっている人。 */
export function _knownMembersForTest(): SearchMember[] {
  return knownSnapshot;
}

/** テスト用。 */
export function _resetMemberSearchForTest() {
  cache.clear();
  known.clear();
  asked.clear();
  pending.clear();
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  knownSnapshot = [];
  selfId = null;
}
