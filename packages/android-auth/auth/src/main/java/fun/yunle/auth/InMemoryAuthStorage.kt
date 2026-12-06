package `fun`.yunle.auth

class InMemoryAuthStorage(
    private val flowTtlMs: Long = AuthSessionStorage.DEFAULT_FLOW_TTL_MS,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
) : AuthSessionStorage {
    private val lock = Any()
    private val sessions = mutableMapOf<String, PersistedAuthSession>()
    private val pendingFlows = mutableMapOf<String, PendingAuthFlow>()

    @Volatile
    var readError: RuntimeException? = null

    @Volatile
    var writeError: RuntimeException? = null

    @Volatile
    var consumeError: RuntimeException? = null

    override fun readSession(namespace: String): PersistedAuthSession? = synchronized(lock) {
        readError?.let { throw it }
        sessions[namespace]
    }

    override fun writeSession(session: PersistedAuthSession?, namespace: String) {
        synchronized(lock) {
            writeError?.let { throw it }
            if (session == null) {
                sessions.remove(namespace)
            } else {
                sessions[namespace] = session
            }
        }
    }

    override fun writePendingFlow(flow: PendingAuthFlow, namespace: String) {
        synchronized(lock) {
            writeError?.let { throw it }
            pendingFlows[namespace] = flow
        }
    }

    override fun consumePendingFlow(state: String, namespace: String): PendingAuthFlow? = synchronized(lock) {
        readError?.let { throw it }
        val flow = pendingFlows[namespace] ?: return null
        val ageMs = nowMs() - flow.createdAtMs
        if (ageMs < 0L || ageMs > flowTtlMs) {
            pendingFlows.remove(namespace)
            return null
        }
        if (flow.state != state) {
            return null
        }
        consumeError?.let { throw it }
        pendingFlows.remove(namespace)
        flow
    }

    override fun clearPendingFlow(namespace: String, attemptId: String?) {
        synchronized(lock) {
            writeError?.let { throw it }
            if (attemptId == null || pendingFlows[namespace]?.attemptId == attemptId) {
                pendingFlows.remove(namespace)
            }
        }
    }
}
