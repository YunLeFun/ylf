package `fun`.yunle.auth

import kotlinx.coroutines.test.runTest
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class YunleLedgerTest {
    @Test fun offsetAndIdentity() = runTest {
        val json = JSONObject("""{"items":[{"_id":"c","userId":"u","type":"consume","amount":-2,"balanceAfter":0,"createdAt":1}],"nextSkip":3}""")
        val page = YunleLedger.listCoinTransactions("u", 2, 1) {
            assertEquals("/v1/billing/transactions?skip=2&limit=1", it)
            json
        }
        assertEquals(3, page.nextSkip)
        assertTrue(runCatching { YunleLedger.listCoinTransactions("b", 2, 1) { json } }.exceptionOrNull() is YunleLedger.InvalidPage)
        json.put("nextSkip", 4294967299L)
        assertTrue(runCatching { YunleLedger.listCoinTransactions("u", 2, 1) { json } }.exceptionOrNull() is YunleLedger.InvalidPage)
    }

    @Test fun cursorAndSchema() = runTest {
        val json = JSONObject("""{"schemaVersion":2,"items":[{"id":"p","type":"charge","appId":"todo","scope":"ai","taskId":null,"availableDelta":-1,"reservedDelta":0,"chargedMicroPoints":1,"availableAfter":0,"reservedAfter":0,"createdAt":2}],"nextCursor":"opaque_2"}""")
        val page = YunleLedger.listAiPointTransactions("opaque_1", 1) {
            assertEquals("/v1/billing/ai-points/transactions?limit=1&cursor=opaque_1", it)
            json
        }
        assertEquals(-1L, page.items.single().availableDelta)
        assertTrue(runCatching { YunleLedger.listAiPointTransactions(page.nextCursor, 1) { json } }.exceptionOrNull() is YunleLedger.InvalidPage)
        assertTrue(runCatching { YunleLedger.listAiPointTransactions("a&b", 1) { json } }.exceptionOrNull() is IllegalArgumentException)
    }
}
