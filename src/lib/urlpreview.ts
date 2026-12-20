/* URL / OpenGraph metadata fetching for feed link previews */
export interface UrlPreview {
  url: string;
  title?: string;
  description?: string;
  image?: string;
  siteName?: string;
  /** YouTube video id, when the link is a watch/shorts/youtu.be URL */
  videoId?: string;
  /** Spotify 埋め込み情報（album/track/playlist/artist/episode のとき） */
  spotify?: {
    /** 埋め込み iframe の URL（https://open.spotify.com/embed/...） */
    embedUrl: string;
    /** 埋め込みの高さ（px）。track は 152、album/playlist 等は 352。 */
    height: number;
    /** コンテンツ種別 */
    kind: string;
  };
}

/**
 * Extract a YouTube video id from common link shapes:
 *   https://www.youtube.com/watch?v=ID, shorts/ID, youtu.be/ID,
 *   youtube.com/embed/ID, live/ID
 */
export function extractYoutubeId(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl.trim());
    if (/(^|\.)youtube\.com$|(^|\.)youtube\.com\//.test(u.hostname) || u.hostname === "youtu.be") {
      // youtu.be/ID
      if (u.hostname === "youtu.be") {
        const id = u.pathname.split("/").filter(Boolean)[0];
        return id || null;
      }
      // watch?v=ID
      const v = u.searchParams.get("v");
      if (v) return v;
      // /shorts/ID, /embed/ID, /live/ID
      const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{6,})/);
      if (m) return m[1];
    }
  } catch {
    /* fallthrough */
  }
  return null;
}

/**
 * Spotify のリンクから埋め込み情報を取り出す。
 *
 * 対応: album / track / playlist / artist / episode / show
 *   https://open.spotify.com/album/ID
 *   https://open.spotify.com/intl-ja/track/ID   ← ロケール付きも多い
 *   https://open.spotify.com/playlist/ID?si=... ← クエリ付きも多い
 *
 * 埋め込みは Spotify 公式の oEmbed API を使う（iframe の URL と高さが返る）。
 * 自前で iframe を組むより、公式が返す値をそのまま使う方が安全
 * （高さは track=152 / album・playlist 等=352 と種別で変わる）。
 */
export function extractSpotify(rawUrl: string): { kind: string; id: string } | null {
  try {
    const u = new URL(rawUrl.trim());
    if (!/(^|\.)spotify\.com$/.test(u.hostname)) return null;
    // /intl-ja/album/ID のようなロケール接頭辞を除去
    const parts = u.pathname.split("/").filter(Boolean);
    const i = parts.findIndex((p) => p === "intl-ja" || /^intl-/.test(p));
    const rest = i >= 0 ? parts.slice(i + 1) : parts;
    const kind = rest[0];
    const id = rest[1];
    if (!kind || !id) return null;
    if (!["album", "track", "playlist", "artist", "episode", "show"].includes(kind)) return null;
    // ID は英数字のみ（不正なパスを弾く）
    if (!/^[A-Za-z0-9]+$/.test(id)) return null;
    return { kind, id };
  } catch {
    return null;
  }
}

/** Spotify oEmbed を叩いて埋め込み URL と高さを得る。失敗したら null。 */
async function fetchSpotifyEmbed(
  kind: string,
  id: string
): Promise<{ embedUrl: string; height: number; kind: string } | null> {
  const canonical = `https://open.spotify.com/${kind}/${id}`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const r = await fetch(
      `https://open.spotify.com/oembed?url=${encodeURIComponent(canonical)}`,
      { signal: controller.signal }
    );
    clearTimeout(timer);
    if (!r.ok) return null;
    const d = (await r.json()) as { iframe_url?: unknown; height?: unknown };
    if (typeof d.iframe_url !== "string") return null;

    // ⚠️ oEmbed のレスポンスは外部データ。iframe の src に直接流す前に
    // ホストとスキームを検証する（信頼境界をここで明示する）。
    // 公式 API を信頼するのではなく、検証してから使う。
    let parsed: URL;
    try {
      parsed = new URL(d.iframe_url);
    } catch {
      return null;
    }
    if (parsed.protocol !== "https:") return null;
    if (!/(^|\.)spotify\.com$/.test(parsed.hostname)) return null;

    // utm_source=oembed は不要なので落とす。正規表現だと
    // 「utm_source=oembedX」のような別パラメータの接頭辞に誤マッチして
    // URL を壊すため、URL API で正確に削除する。
    parsed.searchParams.delete("utm_source");
    const embedUrl = parsed.toString();

    // height も外部データ。数値化して妥当な範囲にクランプする
    // （文字列・負値・巨大値がそのまま iframe の高さになるのを防ぐ）。
    const h = Number(d.height);
    const height = Number.isFinite(h) && h > 0 && h <= 1000 ? Math.round(h) : 352;

    return { embedUrl, height, kind };
  } catch {
    return null;
  }
}

/* ── Charset handling ────────────────────────────────────────────────────
 * 日本語サイト（itmedia 等）は Content-Type ヘッダに charset を付けず、
 * HTML の <meta http-equiv="content-type" content="text/html;charset=shift_jis">
 * で宣言していることがある。fetch の res.text() は常に UTF-8 でデコードするため、
 * Shift-JIS ページは文字化け（U+FFFD 菱形）になる。ここでは生のバイト列を
 * 取得し、ヘッダ→HTML内metaの順に宣言された charset でデコードする。 */

/** Content-Type ヘッダ内の charset 宣言を取り出す（例: "text/html; charset=Shift_JIS"）。無いなら undefined。 */
export function charsetFromContentType(contentType: string | null | undefined): string | undefined {
  if (!contentType) return undefined;
  const m = contentType.match(/charset\s*=\s*["']?\s*([\w-]+)/i);
  return m ? m[1] : undefined;
}

/**
 * 生の HTML バイトから <head> 領域の charset 宣言を探す。
 * 対象: <meta http-equiv="content-type" content="...;charset=X">
 *       <meta charset="X">
 * 宣言が見つからない（または UTF-8）なら "utf-8" を返す。
 * バイト列の先頭を ASCII/Shift-JIS 両方で解読できる（meta タグ自体は ASCII なので
 * どのcharsetでも meta 探査は安全）。
 */
export function charsetFromHead(headBytes: Uint8Array): string {
  const ascii = new TextDecoder("ascii", { fatal: false }).decode(
    headBytes.slice(0, Math.min(4096, headBytes.length))
  );
  const m1 = ascii.match(/<meta[^>]+http-equiv\s*=\s*["']?content-type["']?[^>]*content\s*=\s*["'][^"']*charset\s*=\s*([\w-]+)["']/i)
    || ascii.match(/<meta[^>]+content\s*=\s*["'][^"']*charset\s*=\s*([\w-]+)["'][^>]+http-equiv\s*=\s*["']?content-type["']?/i);
  const m2 = m1 || ascii.match(/<meta[^>]+charset\s*=\s*["']([\w-]+)["']/i);
  if (m2 && m2[1]) {
    const label = m2[1].toLowerCase();
    if (label === "utf-8" || label === "us-ascii") return "utf-8";
    return label;
  }
  return "utf-8";
}

/** TextDecoder が実際にそのラベルを支持するか（cp932 等は環境により不可）。 */
export function canDecode(label: string): boolean {
  try {
    new TextDecoder(label);
    return true;
  } catch {
    return false;
  }
}

/**
 * HTML のバイト列を宣言された charset でデコードする（純関数・テスト対象）。
 * 解決順序: contentType 指定 → HTML 内 meta 指定 → utf-8。
 * 指定されたラベルが TextDecoder で使えない場合（cp932 等）は utf-8 にフォールバック。
 */
export function decodeHtmlBytes(bytes: Uint8Array, contentType?: string | null): string {
  const candidates: string[] = [];
  const ct = charsetFromContentType(contentType);
  if (ct) candidates.push(ct.toLowerCase());
  candidates.push(charsetFromHead(bytes));
  for (const label of candidates) {
    if (label === "utf-8" || label === "us-ascii") {
      return new TextDecoder("utf-8").decode(bytes);
    }
    if (canDecode(label)) {
      try {
        return new TextDecoder(label).decode(bytes);
      } catch {
        /* fallthrough to next candidate */
      }
    }
  }
  return new TextDecoder("utf-8").decode(bytes);
}

/**
 * Fetch a URL's <head> and extract OG / basic meta.
 * Returns minimal info; never throws (returns the url alone on failure).
 */
export async function fetchUrlPreview(rawUrl: string): Promise<UrlPreview> {
  const url = rawUrl.trim();

  // YouTube: build a richer preview from the video id (thumbnail + title)
  // without needing the full og: fetch, and prefer the high-res thumbnail.
  const ytId = extractYoutubeId(url);
  if (ytId) {
    const parsed = new URL(url);
    const res = {
      url,
      videoId: ytId,
      image: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
    };
    // Try to enrich with og:title/description by fetching the watch page,
    // but never block on it.
    try {
      const r = await guardedGet(url, { "Accept-Language": "ja,en;q=0.8" }, 6000);
      if (r.ok && r.contentType.includes("text/html")) {
        const html = decodeHtmlBytes(r.body, r.contentType);
        const m = parseMeta(url, html);
        return {
          url,
          videoId: ytId,
          title: m.title || parsed.hostname,
          description: m.description,
          image: res.image,
          siteName: "YouTube",
        };
      }
    } catch {
      /* fallback to thumbnail-only */
    }
    return { ...res, siteName: "YouTube" };
  }

  // Spotify: 公式 oEmbed から埋め込み URL と高さを得る。OGP より優先する
  // （Spotify の og:image は 300x300 のジャケットで、埋め込みの方が情報量が多い）。
  const sp = extractSpotify(url);
  if (sp) {
    const embed = await fetchSpotifyEmbed(sp.kind, sp.id);
    if (embed) {
      // ⚠️ OGP の title/siteName は意図的に保存しない。Spotify の og:title は
      // 「Spotify – Web Player」という汎用文字列で情報価値が無く、UI で
      // 埋め込みと重複表示になる（drikin 指摘）。description と image も
      // 埋め込みプレイヤーが表示する内容と重複するため落とす。
      // 埋め込みが本体なので、余計なメタ情報は持たない。
      return { url, spotify: embed };
    }
    // oEmbed が失敗しても OGP フォールバックへ進む
  }

  // X（x.com / twitter.com）のポスト: ページは JS で組み立てるので OGP に中身がなく、題名が「X」だけになる
  // （2026-12-20 オーナー「X のリンクが正しくパースできてない」）。ネタ帳と同じく FxTwitter の API、
  // だめなら公式の oEmbed から、名前・本文・写真を取る。
  const xs = parseXStatusUrl(url);
  if (xs) {
    const xp = await fetchXPreview(url, xs).catch(() => null);
    // X のページそのものからは「X」しか取れないので、読めなければリンクだけにする（編集で待たせない）。
    return xp ?? { url, siteName: "X" };
  }

  try {
    const parsed = new URL(url);
    // Only HTTP(S)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { url };
    }

    const res = await guardedGet(url, { Accept: "text/html" }, 8000);
    if (!res.ok) return { url };
    const ct = res.contentType;
    if (!ct.includes("text/html")) return { url };

    const html = decodeHtmlBytes(res.body, ct);
    return parseMeta(url, html);
  } catch {
    return { url };
  }
}

/** GET for link cards: every hop's address is checked (no loopback / private / the VPS itself) and the
 *  body is capped — a member's post must not make the server fetch from inside (security review
 *  2026-12-07). The ネタ帳 URL info already went through this; imported lazily (it imports this file). */
async function guardedGet(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<{ ok: boolean; contentType: string; body: Buffer }> {
  const { safeGet } = await import("./neta-urlinfo");
  const r = await safeGet(url, headers, Date.now() + timeoutMs);
  const ct = r.headers["content-type"];
  return {
    ok: r.status >= 200 && r.status < 300,
    contentType: (Array.isArray(ct) ? ct[0] : ct) || "",
    body: r.body,
  };
}

function parseMeta(url: string, html: string): UrlPreview {
  const get = (attr: string, name: string): string | undefined => {
    // content from <meta name/attr="name" content="...">
    const re = new RegExp(
      `<meta[^>]+${attr}=["']?${name}["']?[^>]*content=["']([^"']+)["']`,
      "i"
    );
    const m = html.match(re);
    return m ? decodeEntities(m[1]).trim() : undefined;
  };
  const getProp = (prop: string) => get("property", prop);

  const title =
    getProp("og:title") || get("name", "twitter:title") || html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim();
  const description =
    getProp("og:description") || get("name", "description");
  const image =
    getProp("og:image") || get("name", "twitter:image");
  const siteName = getProp("og:site_name");

  function resolve(u?: string): string | undefined {
    if (!u) return undefined;
    try {
      return new URL(u, url).toString();
    } catch {
      return u;
    }
  }

  return {
    url,
    title,
    description,
    image: resolve(image),
    siteName,
  };
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/** x.com / twitter.com のポストの URL なら投稿者と ID。 */
export function parseXStatusUrl(raw: string): { user: string; id: string } | null {
  try {
    const u = new URL(raw.trim());
    if (!/^(www\.|mobile\.)?(x|twitter)\.com$/i.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/([A-Za-z0-9_]{1,30})\/status(?:es)?\/(\d{1,25})/);
    return m ? { user: m[1], id: m[2] } : null;
  } catch {
    return null;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 外部 API の JSON をその場で読む
async function getJsonGuarded(url: string, timeoutMs: number): Promise<any> {
  const r = await guardedGet(url, { Accept: "application/json" }, timeoutMs);
  if (!r.ok) return null;
  try {
    return JSON.parse(r.body.toString("utf8"));
  } catch {
    return null;
  }
}

/** 本文から t.co の短縮 URL を落とし、長すぎれば切る。 */
function xText(raw: string): string {
  const t = raw.replace(/https?:\/\/t\.co\/\S+/g, "").replace(/\s+\n/g, "\n").trim();
  return t.length > 300 ? t.slice(0, 299) + "…" : t;
}

async function fetchXPreview(url: string, st: { user: string; id: string }): Promise<UrlPreview | null> {
  const d = await getJsonGuarded(`https://api.fxtwitter.com/${st.user}/status/${st.id}`, 5000).catch(() => null);
  const tw = d?.tweet;
  if (tw) {
    const name = String(tw.author?.name || tw.author?.screen_name || st.user);
    const handle = String(tw.author?.screen_name || st.user);
    const text = tw.article?.title
      ? xText(`${tw.article.title}\n${tw.article.preview_text || ""}`)
      : xText(String(tw.raw_text?.text || tw.text || ""));
    const photo = tw.media?.photos?.[0]?.url || tw.media?.videos?.[0]?.thumbnail_url || tw.article?.cover_media?.media_info?.original_img_url;
    const image = typeof photo === "string" && /^https:\/\//.test(photo) ? photo : undefined;
    return { url, title: `${name}（@${handle}）`, description: text || undefined, image, siteName: "X" };
  }
  const o = await getJsonGuarded(
    // 追跡用のクエリ（?s= など）は送らない
    `https://publish.twitter.com/oembed?url=${encodeURIComponent(`https://x.com/${st.user}/status/${st.id}`)}&omit_script=true`,
    4000
  ).catch(() => null);
  if (o?.author_name) {
    const p = String(o.html || "").match(/<p[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? "";
    const text = xText(decodeEntities(p.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")));
    return { url, title: `${o.author_name}（@${st.user}）`, description: text || undefined, siteName: "X" };
  }
  return null;
}
