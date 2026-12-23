package `fun`.yunle.updater

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONObject

interface UpdatePreferencesStore {
    fun load(): AppUpdatePreferences
    fun save(preferences: AppUpdatePreferences)
}

class SharedPrefsUpdatePreferencesStore(
    private val prefs: SharedPreferences,
) : UpdatePreferencesStore {
    constructor(
        context: Context,
        prefsName: String = DEFAULT_PREFS_NAME,
    ) : this(
        context.getSharedPreferences(prefsName, Context.MODE_PRIVATE),
    )

    override fun load(): AppUpdatePreferences {
        val raw = runCatching { prefs.getString(KEY_JSON, null) }.getOrElse {
            return AppUpdatePreferences(automatic = false)
        }
        if (raw.isNullOrBlank()) return AppUpdatePreferences()
        return parseJson(raw)
    }

    override fun save(preferences: AppUpdatePreferences) {
        val json = encodeJson(preferences)
        prefs.edit().putString(KEY_JSON, json).apply()
    }

    companion object {
        const val DEFAULT_PREFS_NAME = "yunle_app_update_prefs"
        private const val KEY_JSON = "preferences_json"

        fun parseJson(raw: String): AppUpdatePreferences {
            return try {
                val obj = JSONObject(raw)
                val automatic = if (obj.has("automatic") && !obj.isNull("automatic")) {
                    obj.getBoolean("automatic")
                } else {
                    true
                }
                val lastCheckMs = if (obj.has("lastCheckMs") && !obj.isNull("lastCheckMs")) {
                    obj.getLong("lastCheckMs")
                } else {
                    null
                }
                val skippedTag = if (obj.has("skippedTag") && !obj.isNull("skippedTag")) {
                    obj.getString("skippedTag").trim().takeIf { it.isNotEmpty() }
                } else {
                    null
                }
                val remindAfterMs = if (obj.has("remindAfterMs") && !obj.isNull("remindAfterMs")) {
                    obj.getLong("remindAfterMs")
                } else {
                    null
                }
                AppUpdatePreferences(
                    automatic = automatic,
                    lastCheckMs = lastCheckMs,
                    skippedTag = skippedTag,
                    remindAfterMs = remindAfterMs,
                )
            } catch (_: Exception) {
                // Corrupt preference data must never silently opt the user back into automatic checks.
                AppUpdatePreferences(automatic = false)
            }
        }

        fun encodeJson(preferences: AppUpdatePreferences): String {
            return JSONObject().apply {
                put("automatic", preferences.automatic)
                if (preferences.lastCheckMs != null) put("lastCheckMs", preferences.lastCheckMs) else put("lastCheckMs", JSONObject.NULL)
                if (preferences.skippedTag != null) put("skippedTag", preferences.skippedTag) else put("skippedTag", JSONObject.NULL)
                if (preferences.remindAfterMs != null) put("remindAfterMs", preferences.remindAfterMs) else put("remindAfterMs", JSONObject.NULL)
            }.toString()
        }
    }
}
