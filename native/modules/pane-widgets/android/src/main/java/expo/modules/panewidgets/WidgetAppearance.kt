package expo.modules.panewidgets

import android.content.Context
import androidx.compose.runtime.compositionLocalOf
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update

/** How one widget is drawn. The person picks it per widget (see [WidgetAppearanceActivity]). */
internal enum class Appearance(override val key: String) : WidgetChoice {
  /** Follows the phone: its light or dark theme and its wallpaper colours, on a see-through surface. */
  System("system"),

  /** Pane's light colours on a solid surface, whatever the phone is set to. */
  Light("light"),

  /** Pane's dark colours on a solid surface, whatever the phone is set to. */
  Dark("dark"),
}

/** The appearance of the widget being drawn. [Ink] and [Palette] read it to pick their colours. */
internal val LocalAppearance = compositionLocalOf { Appearance.System }

/** One choice a widget's settings offer, saved under [key]. */
internal interface WidgetChoice {
  val key: String
}

/**
 * Each placed widget's pick of one setting, kept by the widget's own id in the app's preferences
 * file [preferencesName]. A widget with no pick, which includes every widget placed before the
 * setting existed, gets [default].
 */
internal open class WidgetPicks<T : WidgetChoice>(
  private val preferencesName: String,
  private val choices: List<T>,
  val default: T,
) {
  private val saved = MutableStateFlow<Map<Int, T>>(emptyMap())

  /** The picks by widget id. A widget on screen draws from this, so a new pick redraws it at once. */
  val picks: StateFlow<Map<Int, T>> = saved

  private fun preferences(context: Context) =
    context.applicationContext.getSharedPreferences(preferencesName, Context.MODE_PRIVATE)

  /** Reads the picks from the phone's storage. */
  fun load(context: Context) {
    val picks = mutableMapOf<Int, T>()
    for ((name, value) in preferences(context).all) {
      val widgetId = name.removePrefix(PREFIX).toIntOrNull() ?: continue
      picks[widgetId] = choices.firstOrNull { it.key == value } ?: continue
    }
    saved.value = picks
  }

  fun of(context: Context, widgetId: Int): T {
    load(context)
    return saved.value[widgetId] ?: default
  }

  fun save(context: Context, widgetId: Int, choice: T) {
    preferences(context).edit().putString(PREFIX + widgetId, choice.key).apply()
    saved.update { it + (widgetId to choice) }
  }

  /** Drops the picks of widgets the person removed from the home screen. */
  fun forget(context: Context, widgetIds: IntArray) {
    val editor = preferences(context).edit()
    widgetIds.forEach { editor.remove(PREFIX + it) }
    editor.apply()
    saved.update { it - widgetIds.toSet() }
  }

  private companion object {
    const val PREFIX = "widget."
  }
}

/** Each placed widget's [Appearance]. */
internal object AppearanceStore : WidgetPicks<Appearance>("pane-widget-appearance", Appearance.entries, Appearance.System)
