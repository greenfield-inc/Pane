package expo.modules.panewidgets

import android.content.Context
import androidx.compose.runtime.compositionLocalOf
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update

/** How one widget is drawn. The person picks it per widget (see [WidgetAppearanceActivity]). */
internal enum class Appearance(val key: String) {
  /** Follows the phone: its light or dark theme and its wallpaper colours, on a see-through surface. */
  System("system"),

  /** Pane's light colours on a solid surface, whatever the phone is set to. */
  Light("light"),

  /** Pane's dark colours on a solid surface, whatever the phone is set to. */
  Dark("dark"),
}

/** The appearance of the widget being drawn. [Ink] and [Palette] read it to pick their colours. */
internal val LocalAppearance = compositionLocalOf { Appearance.System }

/**
 * Each placed widget's pick, kept by the widget's own id in the app's preferences. A widget with
 * no pick, which includes every widget placed before the setting existed, is System.
 */
internal object AppearanceStore {
  private const val PREFERENCES = "pane-widget-appearance"
  private const val PREFIX = "widget."

  private val saved = MutableStateFlow<Map<Int, Appearance>>(emptyMap())

  /** The picks by widget id. A widget on screen draws from this, so a new pick redraws it at once. */
  val picks: StateFlow<Map<Int, Appearance>> = saved

  private fun preferences(context: Context) =
    context.applicationContext.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

  /** Reads the picks from the phone's storage. */
  fun load(context: Context) {
    val picks = mutableMapOf<Int, Appearance>()
    for ((name, value) in preferences(context).all) {
      val widgetId = name.removePrefix(PREFIX).toIntOrNull() ?: continue
      picks[widgetId] = Appearance.entries.firstOrNull { it.key == value } ?: continue
    }
    saved.value = picks
  }

  fun of(context: Context, widgetId: Int): Appearance {
    load(context)
    return saved.value[widgetId] ?: Appearance.System
  }

  fun save(context: Context, widgetId: Int, appearance: Appearance) {
    preferences(context).edit().putString(PREFIX + widgetId, appearance.key).apply()
    saved.update { it + (widgetId to appearance) }
  }

  /** Drops the picks of widgets the person removed from the home screen. */
  fun forget(context: Context, widgetIds: IntArray) {
    val editor = preferences(context).edit()
    widgetIds.forEach { editor.remove(PREFIX + it) }
    editor.apply()
    saved.update { it - widgetIds.toSet() }
  }
}
