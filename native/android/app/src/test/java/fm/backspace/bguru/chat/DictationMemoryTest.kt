package fm.backspace.bguru.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 🎤 音声入力の手直しの記憶（iOS/Mac の DictationLogicTests と同じ決まり）。 */
class DictationMemoryTest {
    @Test fun correctionsOnlyInsideTheHeardPart() {
        val final = "メモ：明日の公園に行く"
        val c = DictationMemory.corrections(final, "メモ書き：明日の講演に行く", 3, final.length)
        assertEquals(listOf("公園" to "講演"), c)
    }

    @Test fun oneCharacterFixKeepsItsNeighbour() {
        assertEquals(listOf("回議" to "会議"), DictationMemory.corrections("今日は回議です", "今日は会議です", 0, 7))
    }

    @Test fun addingDeletingOrRewritingIsNotACorrection() {
        assertTrue(DictationMemory.corrections("了解です", "了解です！よろしく", 0, 4).isEmpty())
        assertTrue(DictationMemory.corrections("えー了解です", "了解です", 0, 6).isEmpty())
    }

    @Test fun autoReplaceAfterTwiceAndForgetReversal() {
        var l = DictationMemory.remember("公園", "講演", emptyList(), 1)
        assertEquals("公園の話", DictationMemory.applyKnown("公園の話", l))
        l = DictationMemory.remember("公園", "講演", l, 2)
        assertEquals("講演の話", DictationMemory.applyKnown("公園の話", l))
        assertEquals(listOf("講演"), DictationMemory.hints(l))
        l = DictationMemory.remember("講演", "公園", l, 3)
        assertEquals(listOf("講演"), l.map { it.wrong })
    }
}
