/** 新しいデザインの切り替えの保存場所と、<head> で走らせる短いスクリプト（サーバの layout から読むので "use client" にしない）。 */
export const UI_KEY = "bguru-ui";

/** <head> で最初に走らせ、描画の前に data-ui を付ける（ちらつき防止）。 */
export const UI_EARLY_SCRIPT = `(function(){try{var q=new URLSearchParams(location.search).get("ui");if(q==="b"||q==="old")localStorage.setItem("${UI_KEY}",q);if(localStorage.getItem("${UI_KEY}")==="b")document.documentElement.dataset.ui="b";}catch(_){}})();`;
