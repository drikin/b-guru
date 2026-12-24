/* 計測の項目と、良し悪しの決め方（perf/run.mjs と、そのテストが使う）。どれも小さいほどよい。 */

/** 名前・単位・気にしない差・見方。
 *  "time": 混み具合で揺れるので、差と 15% の両方を超えたら悪化。
 *  "size": 揺れが小さいので、差だけで見る（少しずつの悪化を見逃さない）。
 *  "left": 使った後の残り。0 が正しく、マイナスにもなるので差だけで見る。 */
export const META = {
  api_feed_ms: ["API タイムライン", "ms", 25, "time"],
  api_search_ms: ["API 検索", "ms", 30, "time"],
  api_chat_ms: ["API チャット", "ms", 5, "time"],
  api_notifications_ms: ["API 通知", "ms", 5, "time"],
  api_me_ms: ["API ログインの確認", "ms", 3, "time"],
  pc_first_post_ms: ["最初の投稿が出るまで（PC）", "ms", 60, "time"],
  pc_blocked_ms: ["読み込み中に固まる時間（PC）", "ms", 60, "time"],
  phone_first_post_ms: ["最初の投稿が出るまで（スマホ相当）", "ms", 200, "time"],
  phone_blocked_ms: ["読み込み中に固まる時間（スマホ相当）", "ms", 200, "time"],
  js_kb: ["読み込む JS", "KB", 5, "size"],
  scroll_slow_pct: ["スクロールで 30 コマ/秒を割った時間", "%", 5, "time"],
  scroll_longest_ms: ["スクロール中にいちばん長く止まった", "ms", 60, "time"],
  chat_typing_ms: ["長いチャットで 1 文字打つ", "ms", 5, "time"],
  chat_kb_per_message: ["チャット 1 件ごとに増えるメモリ", "KB", 8, "size"],
  page_heap_mb: ["チャットを長く開いた後の画面のメモリ", "MB", 6, "size"],
  trip_kb_left: ["投稿を開いて戻るたびに残るメモリ", "KB", 30, "left"],
  trip_nodes_left: ["投稿を開いて戻るたびに残る要素", "個", 20, "left"],
  trip_listeners_left: ["投稿を開いて戻るたびに残る聞き手", "個", 3, "left"],
  server_heap_mb: ["サーバのメモリ（heap）", "MB", 8, "size"],
  server_rss_mb: ["サーバのメモリ（全体）", "MB", 60, "time"],
  server_kb_left_per_1000: ["1000 回使って残るサーバのメモリ", "KB", 1500, "left"],
  stream_left: ["途中で切れた配信の残り", "本", 2, "left"],
  files_left: ["途中で切れた写真の残り", "個", 5, "left"],
};

export const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

/** 何周かの結果 → 項目ごとの { mid, min, max }。1 つでも数字が欠けていたら throw（「悪化なし」にしない）。 */
export function summarize(rows) {
  return Object.fromEntries(
    Object.keys(META).map((k) => {
      const v = rows.map((r) => r[k]);
      if (!v.length || !v.every(Number.isFinite)) throw new Error(`${k} が測れていない: ${v}`);
      return [k, { mid: median(v), min: Math.min(...v), max: Math.max(...v) }];
    })
  );
}

/** now が then より悪いか。測った範囲が重なるうちは、ばらつきとみなす。 */
export function isWorse(k, now, then) {
  const [, , floor, kind] = META[k];
  const diff = now[k].mid - then[k].mid;
  return diff > floor && (kind !== "time" || now[k].mid > then[k].mid * 1.15) && now[k].min > then[k].max;
}
