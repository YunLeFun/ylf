package `fun`.yunle.auth

interface AuthSessionStorage {
    fun readSession(namespace: String): PersistedAuthSession?
    fun writeSession(session: PersistedAuthSession?, namespace: String)
    fun writePendingFlow(flow: PendingAuthFlow, namespace: String)
    fun consumePendingFlow(state: String, namespace: String): PendingAuthFlow?
    fun clearPendingFlow(namespace: String, attemptId: String? = null)

    companion object {
        const val DEFAULT_FLOW_TTL_MS = 15 * 60 * 1000L
    }
}
