package fm.backspace.bguru.chat

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.Normalizer

/** The pure part of looking members up by name (2026-12-07: the member total is private —
 *  「全員の一覧を最初から出さない（補完は可）」— so the server answers `?q=` with the few that match,
 *  never the whole list). Same as native/shared/MemberSearchLogic.swift. */
object MemberSearchLogic {
    /** Wait this long after the last keystroke before asking. */
    const val DEBOUNCE_MS = 150L
    /** How many the server is asked for. */
    const val LIMIT = 20
    /** Answers are kept this long, and this many queries. */
    const val TTL_MS = 60_000L
    const val MAX_ENTRIES = 50

    /** The server's `memberSearchKey`: NFKC (full/half width alike), lower-cased, no whitespace (full-width too). */
    fun key(s: String): String =
        Normalizer.normalize(s, Normalizer.Form.NFKC).lowercase().filterNot { it.isWhitespace() || it == '　' }

    /** Members without repeats (by user id), first seen first. */
    fun merged(vararg lists: List<MentionMember>): List<MentionMember> {
        val seen = HashSet<String>()
        return lists.flatMap { it }.filter { seen.add(it.userId) }
    }

    /** The recent answers, by key, oldest dropped first. */
    class Cache(private val clock: () -> Long = System::currentTimeMillis) {
        private val entries = LinkedHashMap<String, Pair<Long, List<MentionMember>>>()

        /** The answer for [key] (null when never asked; second = fresh, i.e. younger than [TTL_MS]). */
        fun get(key: String): Pair<List<MentionMember>, Boolean>? =
            entries[key]?.let { (at, list) -> list to (clock() - at < TTL_MS) }

        fun put(key: String, list: List<MentionMember>) {
            entries.remove(key)
            entries[key] = clock() to list
            while (entries.size > MAX_ENTRIES) entries.remove(entries.keys.first())
        }

        /** While [key] is on its way: the answer for the longest shorter key typed before it ("taku" → "tak"),
         *  narrowed to the names that still match — so the list does not empty and fill again on each key. */
        fun interim(key: String): List<MentionMember>? {
            var k = key
            while (k.isNotEmpty()) {
                k = k.dropLast(1)
                entries[k]?.let { (_, list) -> return list.filter { MemberSearchLogic.key(it.name).contains(key) } }
            }
            return null
        }

        val size get() = entries.size
        fun clear() = entries.clear()
    }
}

/** Looks members up by name as the user types (@ completion, a new DM, adding to a group):
 *  GET /api/agent/members?q=…&limit=20, asked 150 ms after the last keystroke, the request before it
 *  cancelled, answers kept a minute. [members] is called while composing: it answers at once with what
 *  is known and only schedules the request; the answer bumps a state, which composes again.
 *  Everyone met in an answer (and the chat's speakers) is [known] — what a bare "@" offers, and the names
 *  drawn as mentions in posts without the server's `display`. */
object MemberSearch {
    /** Set by the stores (one sign-in at a time; another token forgets what the last one met). */
    var api: ApiClient? = null
        set(value) {
            if (field != null && value != null && field?.token != value.token) {
                job?.cancel(); jobKey = null; cache.clear(); known = emptyMap(); version++
            }
            field = value
        }

    /** Demo (offline) members: matched here, nothing is asked. */
    var demo by mutableStateOf<List<MentionMember>?>(null)

    private val cache = MemberSearchLogic.Cache()
    private var version by mutableIntStateOf(0)
    /** Everyone met so far, by user id. */
    var known by mutableStateOf<Map<String, MentionMember>>(emptyMap()); private set
    /** [known]'s names, lower-cased (TimelineRules: which @ in a post without `display` are mentions). */
    var knownNames by mutableStateOf<Set<String>>(emptySet()); private set

    private val scope by lazy { CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate) }
    private var job: Job? = null
    private var jobKey: String? = null

    val knownList: List<MentionMember> get() = known.values.sortedBy { it.name }

    /** The members to offer while [query] is typed (filter and rank with [Mention.candidates]).
     *  Empty query → those already met (never the whole list). */
    fun members(query: String): List<MentionMember> {
        demo?.let { return it }
        @Suppress("UNUSED_VARIABLE") val v = version // composes again when an answer arrives
        val key = MemberSearchLogic.key(query)
        if (key.isEmpty()) return knownList
        cache.get(key)?.let { (list, fresh) ->
            if (!fresh) schedule(query, key)
            return list
        }
        schedule(query, key)
        return cache.interim(key) ?: knownList.filter { MemberSearchLogic.key(it.name).contains(key) }
    }

    /** The answer for [query] has not come yet. */
    fun isSearching(query: String): Boolean {
        @Suppress("UNUSED_VARIABLE") val v = version
        val key = MemberSearchLogic.key(query)
        return demo == null && key.isNotEmpty() && cache.get(key) == null
    }

    /** Remember these as members (an answer, the chat's speakers). */
    fun remember(list: List<MentionMember>) {
        val next = known.toMutableMap()
        for (m in list) if (m.userId.isNotBlank() && m.name.isNotBlank()) next[m.userId] = m
        if (next != known) {
            known = next
            knownNames = next.values.map { it.name.lowercase() }.toSet()
        }
    }

    private fun schedule(query: String, key: String) {
        val api = api ?: return
        if (jobKey == key) return
        job?.cancel()
        jobKey = key
        job = scope.launch {
            delay(MemberSearchLogic.DEBOUNCE_MS)
            val list = runCatching { api.searchMembers(query.trim(), MemberSearchLogic.LIMIT) }.getOrNull()
            if (jobKey == key) jobKey = null
            if (list == null) return@launch
            cache.put(key, list)
            remember(list)
            version++
        }
    }
}
