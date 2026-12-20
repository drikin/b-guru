/** 新しいデザインの切り替えの保存場所と、<head> で走らせる短いスクリプト（サーバの layout から読むので "use client" にしない）。 */
export const UI_KEY = "bguru-ui";

/**
 * 2026-12-20 オーナー「全員に出しちゃっていいですよ」: 既定は新しいデザイン。設定でオフにした人（"old"）だけ今のデザイン。
 * Mac アプリの中の Web 版タイムライン（UA に BguruMacApp）は、アプリ側の作りに合わせて今のデザインのまま（オンにした人だけ）。
 */
/** 保存値と UA から、新しいデザインにするか。 */
export function uiBFrom(saved: string | null, ua: string): boolean {
  if (saved === "b") return true;
  if (saved === "old") return false;
  return !/\bBguruMacApp\/\d/.test(ua);
}

/** <head> で最初に走らせ、描画の前に data-ui を付ける（ちらつき防止）。 */
export const UI_EARLY_SCRIPT = `(function(){var v=null;try{var q=new URLSearchParams(location.search).get("ui");if(q==="b"||q==="old")localStorage.setItem("${UI_KEY}",q);v=localStorage.getItem("${UI_KEY}");}catch(_){}if(v==="b"||(v!=="old"&&!/\\bBguruMacApp\\/\\d/.test(navigator.userAgent)))document.documentElement.dataset.ui="b";})();`;
