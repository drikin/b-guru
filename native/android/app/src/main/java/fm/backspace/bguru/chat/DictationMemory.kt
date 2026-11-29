package fm.backspace.bguru.chat

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * 🎤 音声入力の手直しの記憶（オーナー 2026-11-29「音声入力の直後（3 秒以内とか）に手動で修正が入ったら、その差分も学習して
 * 次回以降にフィードバック」）。iOS/Mac の DictationLogic と同じ決まり。この端末の中だけ（SharedPreferences）。
 *  - 覚えるのは、聞き取った部分の中で 2 文字以上どうしの置き換え（足しただけ・消しただけ・長い書き換えは覚えない）。
 *  - 2 回同じ直しをしたら、次からは自動で置き換える。直した後の言葉は認識の手がかりにも渡す。
 */
object DictationMemory {
    data class Correction(val wrong: String, val right: String, val count: Int, val last: Long)

    const val MAX = 200
    const val MAX_PIECE = 20
    const val AUTO_REPLACE_AFTER = 2
    private const val PREFS = "dictation"
    private const val KEY = "corrections"
    private val punctuation = "、。，．,.！？!?・「」『』（）()…".toSet()

    fun load(ctx: Context): List<Correction> = runCatching {
        val a = JSONArray(ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "[]"))
        (0 until a.length()).map { i ->
            val o = a.getJSONObject(i)
            Correction(o.getString("w"), o.getString("r"), o.getInt("c"), o.getLong("t"))
        }
    }.getOrDefault(emptyList())

    private fun save(ctx: Context, list: List<Correction>) {
        val a = JSONArray()
        list.forEach { a.put(JSONObject().put("w", it.wrong).put("r", it.right).put("c", it.count).put("t", it.last)) }
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, a.toString()).apply()
    }

    fun rememberAll(ctx: Context, pairs: List<Pair<String, String>>) {
        if (pairs.isEmpty()) return
        var l = load(ctx)
        pairs.forEach { (w, r) -> l = remember(w, r, l) }
        save(ctx, l)
    }

    fun remember(wrong: String, right: String, list: List<Correction>, now: Long = System.currentTimeMillis()): List<Correction> {
        val l = list.toMutableList()
        val i = l.indexOfFirst { it.wrong == wrong && it.right == right }
        if (i >= 0) l[i] = l[i].copy(count = l[i].count + 1, last = now) else l.add(Correction(wrong, right, 1, now))
        l.removeAll { it.wrong == right && it.right == wrong } // 直したのを戻した
        return l.sortedByDescending { it.last }.take(MAX)
    }

    fun applyKnown(text: String, list: List<Correction>): String {
        var t = text
        list.sortedByDescending { it.wrong.length }
            .filter { it.count >= AUTO_REPLACE_AFTER && it.wrong.length >= 2 && it.wrong.none { c -> c in punctuation } }
            .forEach { t = t.replace(it.wrong, it.right) }
        return t
    }

    fun hints(list: List<Correction>, limit: Int = 100): List<String> =
        list.sortedWith(compareByDescending<Correction> { it.count }.thenByDescending { it.last })
            .map { it.right }.filter { r -> r.none { it in punctuation } }.distinct().take(limit)

    /** 違うところ: (元の文での始まり, 元の長さ, 直した文での始まり, 直した長さ)。変わっていない文字の並び（LCS）で合わせる。 */
    fun hunks(a: String, b: String): List<IntArray> {
        if (a.length > 600 || b.length > 600) return emptyList()
        val n = a.length; val m = b.length
        val dp = Array(n + 1) { IntArray(m + 1) }
        for (i in n - 1 downTo 0) for (j in m - 1 downTo 0)
            dp[i][j] = if (a[i] == b[j]) dp[i + 1][j + 1] + 1 else maxOf(dp[i + 1][j], dp[i][j + 1])
        val out = mutableListOf<IntArray>()
        var i = 0; var j = 0; var si = -1; var sj = -1
        fun close() { if (si >= 0) { out.add(intArrayOf(si, i - si, sj, j - sj)); si = -1 } }
        while (i < n || j < m) {
            if (i < n && j < m && a[i] == b[j] && dp[i][j] == dp[i + 1][j + 1] + 1) { close(); i++; j++ }
            else {
                if (si < 0) { si = i; sj = j }
                if (j < m && (i >= n || dp[i][j + 1] >= dp[i + 1][j])) j++ else i++
            }
        }
        close()
        return out
    }

    fun corrections(final: String, edited: String, segStart: Int, segEnd: Int): List<Pair<String, String>> {
        val out = mutableListOf<Pair<String, String>>()
        fun kana(c: Char) = c in '぀'..'ゟ'
        for (h in hunks(final, edited)) {
            var s = h[0]; var e = h[0] + h[1]; var bs = h[2]; var be = h[2] + h[3]
            if (h[1] == 0 || h[3] == 0 || s < segStart || e > segEnd) continue
            while (e - s < 2 || be - bs < 2) {
                val right = e < final.length && be < edited.length && final[e] == edited[be]
                val left = s > 0 && bs > 0 && final[s - 1] == edited[bs - 1]
                if (right && (!kana(final[e]) || !left || kana(final[s - 1]))) { e++; be++ }
                else if (left) { s--; bs-- } else break
            }
            val w = final.substring(s, e); val r = edited.substring(bs, be)
            if (w != r && w.length <= MAX_PIECE && r.length <= MAX_PIECE && w.isNotBlank() && r.isNotBlank()) out.add(w to r)
        }
        return out
    }
}
