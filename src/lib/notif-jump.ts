import { CLUB_UNSET } from "./club-catalog";

/** 通知から投稿へ飛ぶとき、どの部活フィルタで表示すれば投稿が見えるか（純関数）。
 *
 * リュー 2026-10-16 要望: 部活で絞り込み中に別の部活の通知を押しても何も起きない。
 * - いま見ている部活の投稿なら、そのまま（絞り込みを崩さない）。
 * - 目玉で隠した部活の投稿は「すべて」にも出ないので、その部活に切り替える
 *   （?club= 指定時はサーバーが非表示設定を適用しない）。
 * - それ以外は「すべて」(null)。未分類（club=NULL）の投稿は常に「すべて」に出る。
 *
 * 隠れているかの切り分けはサーバーの非表示 SQL（lib/posts.ts の excludeClubs）と同じ:
 * 削除済み（active=false）の部活も、その部活自身のキーで隠れる。「未設定」を隠して消えるのは
 * __unset__ と、部活の表に無いキーの投稿だけ。切り替え先は必ず投稿自身の club にする
 * （?club= はキーの完全一致なので、未設定に切り替えても削除済み部活の投稿は出ない）。
 *
 * knownKeys は削除済みも含む全部活のキー。 */
export function notifJumpClub(
  current: string | null,
  rootClub: string | null,
  knownKeys: ReadonlySet<string>,
  hidden: ReadonlySet<string>,
): string | null {
  if (rootClub == null) return null;
  if (current === rootClub) return current;
  if (hidden.has(rootClub)) return rootClub;
  if (!knownKeys.has(rootClub) && hidden.has(CLUB_UNSET)) return rootClub;
  return null;
}
