package fm.backspace.bguru.chat

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.placeCursorAtEnd
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat

/**
 * 🎤 音声入力（オーナー 2026-11-29「ソフトウェアキーボードを出さずに文字が打てる」「まずは OS 内蔵の機能で」）。
 * 入力欄の 🎤 を押すと、話した言葉が欄の終わりに入っていく（欄にフォーカスしないのでキーボードは出ない）。
 * もう一度押す・欄が外から変わる（送って空になった など）・しばらく黙ると止まる。
 * 認識は OS の SpeechRecognizer（日本語、端末の中でできれば端末の中を優先）。録音はしない。
 * ボイスルーム・オフ会でマイクや音声を使っている間は使わない。
 */
object Dictation {
    /** 聞き取り中の欄（DictationIcon ごとの id）。 */
    var activeId by mutableStateOf<Long?>(null); private set
    var level by mutableFloatStateOf(0f); private set
    /** 波形に出す最近の大きさ（古い順）。 */
    var levels by mutableStateOf(List(BARS) { 0f }); private set
    const val BARS = 24
    var notice by mutableStateOf<Pair<Long, String>?>(null)
    /** ボイスルーム・オフ会が音声を使っているか（ChatStore が入れる）。 */
    var audioBusy: () -> Boolean = { false }

    private var recognizer: SpeechRecognizer? = null
    private var base = ""
    private var heard = ""
    private var lastApplied: String? = null
    private var apply: ((String) -> Unit)? = null
    private var lastHeardAt = 0L
    private val main = android.os.Handler(android.os.Looper.getMainLooper())
    private const val SILENCE_MS = 8_000L

    private var appCtx: Context? = null
    /** 入れ終わった直後の手直しを見張る（すぐ直し始めたら、直し終わりの差分を覚える）。 */
    private class Watch(val id: Long, val final: String, val segStart: Int, val at: Long) {
        var latest = final
        var edited = false
    }
    private var watch: Watch? = null
    private const val CORRECTION_WINDOW_MS = 8_000L // 読んで・押して・消し始めるまで（iOS/Mac と同じ）
    private const val CORRECTION_IDLE_MS = 5_000L
    private val commitWatchRunnable = Runnable { commitWatch() }

    private var nextId = 1L
    fun newId(): Long = nextId++

    fun toggle(ctx: Context, id: Long, current: String, apply: (String) -> Unit) {
        if (activeId == id) { finish(); return }
        stop()
        commitWatch()
        appCtx = ctx.applicationContext
        notice = null
        if (audioBusy()) { notice = id to "ボイスルーム・オフ会の間は音声入力を使えません"; return }
        if (!SpeechRecognizer.isRecognitionAvailable(ctx)) { notice = id to "この端末では音声認識を使えません"; return }
        base = current
        heard = ""
        this.apply = apply
        activeId = id
        lastHeardAt = System.currentTimeMillis()
        listen(ctx.applicationContext, id)
        main.postDelayed(silenceCheck, 1000)
    }

    /** 欄の文字が外から変わった: 聞き取り中なら止める。入れ終わった直後なら手直しとして見張る。 */
    fun textChanged(id: Long, text: String) {
        if (activeId == id) { if (text != (lastApplied ?: base)) stop(); return }
        val w = watch?.takeIf { it.id == id } ?: return
        if (!w.edited && text == w.final) return
        if (text.isEmpty()) { commitWatch(); return } // 送った（直前の文で覚える）
        if (!w.edited && System.currentTimeMillis() - w.at > CORRECTION_WINDOW_MS) { watch = null; return }
        w.edited = true
        w.latest = text
        main.removeCallbacks(commitWatchRunnable)
        main.postDelayed(commitWatchRunnable, CORRECTION_IDLE_MS)
    }

    /** ✓・黙った: 止めて、覚えた直し（2 回以上）を当て、手直しの見張りを始める。 */
    fun finish() {
        val id = activeId
        val a = apply
        val applied = lastApplied
        val b = base
        stop()
        if (id == null || a == null || applied == null || !applied.startsWith(b)) return
        val ctx = appCtx ?: return
        val prefix = applied.substring(0, b.length) + applied.substring(b.length).takeWhile { it == ' ' }
        val heardPart = applied.substring(prefix.length)
        if (heardPart.isBlank()) return
        val fixed = DictationMemory.applyKnown(heardPart, DictationMemory.load(ctx))
        val final = prefix + fixed
        if (fixed != heardPart) a(final)
        watch = Watch(id, final, prefix.length, System.currentTimeMillis())
    }

    private fun commitWatch() {
        main.removeCallbacks(commitWatchRunnable)
        val w = watch ?: return
        watch = null
        val ctx = appCtx ?: return
        if (!w.edited || w.latest == w.final) return
        DictationMemory.rememberAll(ctx, DictationMemory.corrections(w.final, w.latest, w.segStart, w.final.length))
    }

    /** ✕: やめて、始める前の文に戻す。 */
    fun cancel() {
        val a = apply
        val b = base
        stop()
        a?.invoke(b)
    }

    fun stop() {
        main.removeCallbacks(silenceCheck)
        recognizer?.let { runCatching { it.cancel() }; runCatching { it.destroy() } }
        recognizer = null
        activeId = null
        apply = null
        lastApplied = null
        level = 0f
        levels = List(BARS) { 0f }
    }

    private val silenceCheck = object : Runnable {
        override fun run() {
            if (activeId == null) return
            if (System.currentTimeMillis() - lastHeardAt > SILENCE_MS) finish() else main.postDelayed(this, 1000)
        }
    }

    private fun joined(extra: String): String {
        val text = listOf(heard, extra).filter { it.isNotBlank() }.joinToString(" ").trim()
        if (text.isEmpty()) return base
        val last = base.lastOrNull()
        val sep = if (last != null && !last.isWhitespace() && last.code < 128 && last.isLetterOrDigit()) " " else ""
        return base + sep + text
    }

    private fun show(v: String) {
        if (v == lastApplied) return
        lastApplied = v
        apply?.invoke(v)
    }

    /** Android の認識は 1 回の発話で終わるので、止めるまで聞き直す（聞いた分は前に足していく）。 */
    private fun listen(ctx: Context, id: Long) {
        if (activeId != id) return
        recognizer?.let { runCatching { it.destroy() } }
        val r = if (android.os.Build.VERSION.SDK_INT >= 33 && SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx)) {
            SpeechRecognizer.createOnDeviceSpeechRecognizer(ctx)
        } else SpeechRecognizer.createSpeechRecognizer(ctx)
        recognizer = r
        r.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() { lastHeardAt = System.currentTimeMillis() }
            override fun onRmsChanged(rmsdB: Float) {
                if (activeId != id) return
                level = ((rmsdB + 2f) / 12f).coerceIn(0f, 1f)
                levels = levels.drop(1) + level
            }
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onEvent(eventType: Int, params: Bundle?) {}
            override fun onPartialResults(partialResults: Bundle?) {
                if (activeId != id) return
                val t = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                if (t.isNotBlank()) { lastHeardAt = System.currentTimeMillis(); show(joined(t)) }
            }
            override fun onResults(results: Bundle?) {
                if (activeId != id) return
                val t = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                if (t.isNotBlank()) { heard = listOf(heard, t).filter { it.isNotBlank() }.joinToString(" "); lastHeardAt = System.currentTimeMillis(); show(joined("")) }
                listen(ctx, id)
            }
            override fun onError(error: Int) {
                if (activeId != id) return
                when (error) {
                    SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> listen(ctx, id) // 黙っていた: 聞き直す（8 秒で止まる）
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> { notice = id to "音声入力には、設定でマイクを許可してください"; stop() }
                    else -> { notice = id to "音声認識が止まりました"; stop() }
                }
            }
        })
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ja-JP")
            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            .apply {
                // 本人が前に直した言葉を聞き取りやすく（Android 13 以降）。
                val hints = DictationMemory.hints(DictationMemory.load(ctx))
                if (android.os.Build.VERSION.SDK_INT >= 33 && hints.isNotEmpty()) putStringArrayListExtra(RecognizerIntent.EXTRA_BIASING_STRINGS, ArrayList(hints))
            }
        runCatching { r.startListening(intent) }.onFailure { notice = id to "音声認識を始められませんでした"; stop() }
    }
}

/** 入力欄の音声入力（TextField の右端。Claude のアプリと同じ形: ふだんはマイク、聞いている間は ✕・波形・✓）。
 * 押しても欄にフォーカスしない（キーボードを出さない）。✕ は始める前の文に戻し、✓ は聞いた文を残す。 */
@Composable
fun DictationIcon(state: TextFieldState, enabled: Boolean = true) {
    val ctx = LocalContext.current
    val id = remember { Dictation.newId() }
    val on = Dictation.activeId == id
    val start = { Dictation.toggle(ctx, id, state.text.toString()) { v -> state.edit { replace(0, length, v); placeCursorAtEnd() } } }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) start() else Dictation.notice = id to "音声入力には、設定でマイクを許可してください"
    }
    // 欄が外から変わったら止める（送って空になった など）。
    val text = state.text.toString()
    DisposableEffect(text) {
        Dictation.textChanged(id, text)
        onDispose {}
    }
    DisposableEffect(Unit) { onDispose { if (Dictation.activeId == id) Dictation.stop() } }
    val fg = MaterialTheme.colorScheme.onSurface
    if (!on) {
        IconButton(
            enabled = enabled,
            onClick = {
                if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) start()
                else permission.launch(Manifest.permission.RECORD_AUDIO)
            },
        ) {
            Icon(MicIcon, contentDescription = "音声入力", tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(22.dp))
        }
    } else {
        Row(
            Modifier.padding(end = 4.dp).height(34.dp).background(fg.copy(alpha = 0.07f), CircleShape).padding(horizontal = 3.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                Modifier.size(28.dp).clip(CircleShape).clickable { Dictation.cancel() }.semantics { contentDescription = "音声入力をやめる" },
                contentAlignment = Alignment.Center,
            ) { Icon(Icons.Default.Close, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(16.dp)) }
            val levels = Dictation.levels
            Canvas(Modifier.padding(horizontal = 4.dp).width(56.dp).height(22.dp)) {
                val n = levels.size
                val gap = 1.5.dp.toPx()
                val w = ((size.width - gap * (n - 1)) / n).coerceAtLeast(1f)
                levels.forEachIndexed { i, v ->
                    val h = (size.height * (v * 1.4f).coerceAtMost(1f)).coerceAtLeast(w)
                    drawRoundRect(fg.copy(alpha = 0.75f), topLeft = Offset(i * (w + gap), (size.height - h) / 2), size = Size(w, h), cornerRadius = CornerRadius(w / 2))
                }
            }
            Box(
                Modifier.size(28.dp).clip(CircleShape).background(fg).clickable { Dictation.finish() }.semantics { contentDescription = "音声入力を止める" },
                contentAlignment = Alignment.Center,
            ) { Icon(Icons.Default.Check, contentDescription = null, tint = MaterialTheme.colorScheme.surface, modifier = Modifier.size(16.dp)) }
        }
    }
    Dictation.notice?.takeIf { it.first == id }?.let { (_, msg) ->
        androidx.compose.material3.AlertDialog(
            onDismissRequest = { Dictation.notice = null },
            confirmButton = { androidx.compose.material3.TextButton(onClick = { Dictation.notice = null }) { Text("OK") } },
            text = { Text(msg) },
        )
    }
}

/** マイクの形（Material の mic_none と同じ線。絵文字は使わない）。 */
private val MicIcon: ImageVector by lazy {
    ImageVector.Builder("Mic", 24.dp, 24.dp, 24f, 24f).addPath(
        pathData = addPathNodes(
            "M12,14c1.66,0 2.99,-1.34 2.99,-3L15,5c0,-1.66 -1.34,-3 -3,-3S9,3.34 9,5v6c0,1.66 1.34,3 3,3zM10.8,4.9c0,-0.66 0.54,-1.2 1.2,-1.2s1.2,0.54 1.2,1.2l-0.01,6.2c0,0.66 -0.53,1.2 -1.19,1.2s-1.2,-0.54 -1.2,-1.2L10.8,4.9zM17.3,11c0,3 -2.54,5.1 -5.3,5.1S6.7,14 6.7,11L5,11c0,3.41 2.72,6.23 6,6.72L11,21h2v-3.28c3.28,-0.48 6,-3.3 6,-6.72h-1.7z"
        ),
        fill = SolidColor(Color.Black),
    ).build()
}
