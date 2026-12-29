/* Paid-member list for @mention suggestions — shared by the web
 * (GET /api/members) and the native apps (GET /api/agent/members).
 * Opaque user ids only: this list goes to every signed-in member, so it must
 * never carry email addresses. Cached in-process for 60 s (Ghost API). */
import { cleanDisplayName } from "./display-name";
import { avatarPathForMd5 } from "./custom-avatar";
import { listMembers } from "./ghost";
import { gravatarUrl } from "./posts";
import { resolveDisplayNames } from "./display-name";
import { ensureUserId } from "./user";

export interface MentionMember {
  userId: string;
  name: string;
  avatar: string | null;
}

let cache: { data: MentionMember[]; ts: number } | null = null;
const CACHE_TTL = 60_000;

/** Ghost returns `avatar_image` as a full https://www.gravatar.com/avatar/<md5>
 * URL. Passing that through to the client made the member list render 30+
 * cross-origin avatar requests (measured 900-2,500ms each, and it leaks every
 * member's email hash to Automattic). Rewrite it to our same-origin proxy.
 * Anything that is not a gravatar URL (a custom upload, or null) is left as-is. */
export function toProxiedAvatar(avatar: string | null | undefined): string | null {
  if (!avatar) return null;
  const m = avatar.match(/gravatar\.com\/avatar\/([a-f0-9]+)/i);
  // Ghost の更新で番号が md5（32 桁）から SHA-256（64 桁）になった（2026-12-28、頭の 32 桁だけを取って
  // 自分のアイコンが頭文字になった）。md5 でなければ null を返し、呼ぶ側がメールから作る（gravatarUrl）。
  if (m) return m[1].length === 32 ? avatarPathForMd5(m[1].toLowerCase()) : null;
  return avatar;
}

/** 失敗したらこの間は Ghost に取りに行かない（応答しない Ghost を毎回待たない）。 */
export const MENTION_FAIL_BACKOFF_MS = 30_000;
let refreshing: Promise<void> | null = null;
let failedAt = 0;

/** 取り直しは同時に 1 本だけ。失敗は覚えて MENTION_FAIL_BACKOFF_MS の間は取り直さない。 */
function refreshMembers(): Promise<void> {
  if (refreshing) return refreshing;
  if (Date.now() - failedAt < MENTION_FAIL_BACKOFF_MS) return Promise.resolve();
  refreshing = loadMentionMembers()
    .then((data) => {
      cache = { data, ts: Date.now() };
      failedAt = 0;
    })
    .catch((e) => {
      // Ghost に届かない・応答しない（4 秒で打ち切り）・GHOST_ADMIN_API_KEY が無い。画面は止めない。
      failedAt = Date.now();
      console.error("mentionMembers:", (e as Error)?.message, cache ? "(古い一覧を使う)" : "(空の一覧を使う)");
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

/**
 * @メンションの候補（会員の一覧）。
 *  - 新しい一覧（60 秒以内）があればそれ。
 *  - 古い一覧があれば**すぐ返し**、取り直しは裏で 1 本だけ。
 *  - 一覧がまだ無いとき: wait=true（既定・/api/members と /api/agent/members）は取り直しを待つ（Ghost の
 *    問い合わせは 4 秒で打ち切り）。wait=false（タイムラインの include=display）は待たずに空を返し、裏で取りに行く。
 *  - 失敗した直後（30 秒）は取りに行かず、古い一覧か空。
 */
export async function mentionMembers(opts: { wait?: boolean } = {}): Promise<MentionMember[]> {
  if (cache && Date.now() - cache.ts < CACHE_TTL) return cache.data;
  if (cache) {
    void refreshMembers();
    return cache.data;
  }
  if (opts.wait === false) {
    void refreshMembers();
    return [];
  }
  await refreshMembers();
  return currentCache()?.data ?? [];
}

// 関数越しに読む（await の後に cache が埋まるのを TypeScript の絞り込みが知らないため）。
function currentCache(): { data: MentionMember[]; ts: number } | null {
  return cache;
}

/** テスト用: 覚えている一覧と失敗の記録を消す。 */
export function _resetMentionMembersForTest(): void {
  cache = null;
  refreshing = null;
  failedAt = 0;
}

async function loadMentionMembers(): Promise<MentionMember[]> {
  // GHOST_ADMIN_API_KEY が無いときは listMembers（makeToken）が投げる → 上で空の一覧。
  const members = (await listMembers()).filter((m) => m.status === "paid" || m.status === "comped");
  // The name a member is shown (and matched for mentions) as on B-guru: the
  // profile display name first — the same name the chat's 返信 button inserts.
  // Ghost's account name only when there is no B-guru name yet (riyu 2026-10-17:
  // 「返信」と @ 補完で宛先の表示が違う).
  const shown = await resolveDisplayNames(members.map((m) => m.email));
  const data: MentionMember[] = [
    // ビーグル（システムアカウント）を先頭に → @ビーグル で明示的にメンション可能に
    { userId: await ensureUserId("system@backspace.fm"), name: "ビーグル", avatar: "/icon-192.png" },
    ...(await Promise.all(
      members
        .map(async (m) => ({
          // The club-leader picker PATCHes the userId and the server resolves
          // it (club_leaders stays email-keyed internally); the mention
          // highlighter compares userId with the viewer's own.
          userId: await ensureUserId(m.email),
          name: shown.get(m.email) || cleanDisplayName(m.name) || m.email.split("@")[0],
          avatar: toProxiedAvatar(m.avatar_image) || gravatarUrl(m.email),
        }))
    )),
  ];
  cache = { data, ts: Date.now() };
  return data;
}

/* ------------------------------------------------------------------ 検索（2026-12-07）
 * 会員の総数は出さない（オーナー決定「全員の一覧を最初から出さない（補完は可）」）。
 * /api/members と /api/agent/members は ?q=（名前の一部）・?ids=・?names= で必要な分だけ返す。
 *
 * 照合の決まりはクライアントの @ 補完（page.tsx の MentionTextarea・Swift / Kotlin の Mention.candidates）と同じ:
 *   小文字にして空白（全角空白も）を取り除き、名前に q が「含まれる」もの。先頭一致を先に並べる。
 *   全角・半角の違い（ＡＢＣ / ｶﾀｶﾅ）も同じに扱う（NFKC。クライアントより少し広いだけ）。
 *   照らすのは表示名だけ（メールの @ の前などは使わない — メールは外に出さないので）。
 *
 * 一覧の正本は Ghost（有料会員かどうか）で、プロセスに 60 秒覚えた一覧（mentionMembers）を絞る。
 * DB の表には「今の有料会員」の一覧がないので SQL では引けない（引いても Ghost の状態と合わない）。 */

export const MEMBER_SEARCH_DEFAULT_LIMIT = 20;
export const MEMBER_SEARCH_MAX_LIMIT = 50;
/** ?ids= / ?names= で一度に引ける数。 */
export const MEMBER_LOOKUP_MAX = 100;
/** q の長さの上限（それ以上は切る）。 */
const MEMBER_QUERY_MAX_CHARS = 64;

/** 照合のための形: NFKC → 小文字 → 空白（半角・全角）を除く。 */
export function memberSearchKey(s: string | null | undefined): string {
  return String(s ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s　]/g, "");
}

/** q に合う会員（先頭一致 → 含む、同じなら名前順）を limit 件まで。q が空なら空（全員は返さない）。 */
export function matchMembers<T extends { name: string }>(list: readonly T[], q: string, limit: number): T[] {
  const key = memberSearchKey(q);
  if (!key) return [];
  const n = Math.max(0, Math.min(limit, MEMBER_SEARCH_MAX_LIMIT));
  const hits: { m: T; prefix: boolean }[] = [];
  for (const m of list) {
    const i = memberSearchKey(m.name).indexOf(key);
    if (i < 0) continue;
    hits.push({ m, prefix: i === 0 });
  }
  hits.sort((a, b) => {
    if (a.prefix !== b.prefix) return a.prefix ? -1 : 1;
    return a.m.name < b.m.name ? -1 : a.m.name > b.m.name ? 1 : 0;
  });
  return hits.slice(0, n).map((h) => h.m);
}

export type MemberQuery =
  | { kind: "search"; q: string; limit: number }
  | { kind: "ids"; ids: string[] }
  | { kind: "names"; names: string[] }
  | { kind: "all" }
  | { kind: "bad"; error: string };

function uniqueNonEmpty(parts: string[]): string[] {
  return [...new Set(parts.map((s) => s.trim()).filter(Boolean))];
}

/** クエリ文字列の読み取り。q があれば検索（空の q は「0 件」— 全員にはしない）、次に ids、names。
 *  どれもなければ all（古いアプリの呼び方。呼ぶ側が誰かで通すか断るかを決める）。 */
export function parseMemberQuery(sp: URLSearchParams): MemberQuery {
  if (sp.has("q")) {
    const q = (sp.get("q") ?? "").slice(0, MEMBER_QUERY_MAX_CHARS);
    const rawLimit = sp.get("limit");
    let limit = MEMBER_SEARCH_DEFAULT_LIMIT;
    if (rawLimit !== null && rawLimit !== "") {
      const n = Number(rawLimit);
      if (!Number.isFinite(n)) return { kind: "bad", error: "limit は数で指定してください" };
      limit = Math.min(Math.max(Math.trunc(n), 1), MEMBER_SEARCH_MAX_LIMIT);
    }
    return { kind: "search", q, limit };
  }
  if (sp.has("ids")) {
    const ids = uniqueNonEmpty((sp.get("ids") ?? "").split(","));
    if (ids.length > MEMBER_LOOKUP_MAX) return { kind: "bad", error: `ids は ${MEMBER_LOOKUP_MAX} 件までです` };
    return { kind: "ids", ids };
  }
  if (sp.has("names")) {
    // 名前は「,」を含みうるので改行区切り（クライアントはこちらで送る）。改行が無ければ「,」でも分ける。
    const raw = sp.get("names") ?? "";
    const names = uniqueNonEmpty(raw.split(raw.includes("\n") ? "\n" : ","));
    if (names.length > MEMBER_LOOKUP_MAX) return { kind: "bad", error: `names は ${MEMBER_LOOKUP_MAX} 件までです` };
    return { kind: "names", names };
  }
  return { kind: "all" };
}

export type MemberLookup = Exclude<MemberQuery, { kind: "all" } | { kind: "bad" }>;

/** 検索・ids・names の答え（all と bad は呼ぶ側で扱う）。どれも MEMBER_LOOKUP_MAX 件を超えない。 */
export async function lookupMentionMembers(query: MemberLookup): Promise<MentionMember[]> {
  if (query.kind === "search") {
    if (!memberSearchKey(query.q)) return [];
    return matchMembers(await mentionMembers(), query.q, query.limit);
  }
  if (query.kind === "ids") {
    if (!query.ids.length) return [];
    const want = new Set(query.ids);
    return (await mentionMembers()).filter((m) => want.has(m.userId)).slice(0, MEMBER_LOOKUP_MAX);
  }
  // names: 本文の @名前 が会員かどうか（メンションの見た目用）。完全一致（大文字小文字・空白・全角半角は無視）。
  const want = new Set(query.names.map(memberSearchKey).filter(Boolean));
  if (!want.size) return [];
  return (await mentionMembers()).filter((m) => want.has(memberSearchKey(m.name))).slice(0, MEMBER_LOOKUP_MAX);
}
