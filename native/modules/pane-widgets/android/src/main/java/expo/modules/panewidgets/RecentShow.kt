package expo.modules.panewidgets

import androidx.compose.runtime.compositionLocalOf

/**
 * What a Recent Panes widget lists. The person picks it per widget, beside its Appearance (see
 * [WidgetAppearanceActivity]). Only Recent Panes has this setting.
 */
internal enum class RecentShow(override val key: String) : WidgetChoice {
  /** The pinned Panes, then the ones last opened: what the widget drew before the setting existed. */
  PinnedAndRecent("pinnedAndRecent"),

  /** Only the pinned Panes; the large sizes add what waits on the person outside them. */
  Pinned("pinned"),
}

/** The Show pick of the widget being drawn. Every widget gets one; only Recent Panes reads it. */
internal val LocalRecentShow = compositionLocalOf { RecentShow.PinnedAndRecent }

/** Each placed Recent Panes widget's [RecentShow]. A widget placed before the setting existed lists both. */
internal object RecentShowStore : WidgetPicks<RecentShow>("pane-widget-show", RecentShow.entries, RecentShow.PinnedAndRecent)
