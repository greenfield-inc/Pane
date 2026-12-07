package expo.modules.panewidgets

/**
 * Ages and freshness labels. Glance cannot count on its own, so every label is worked out from
 * the clock when a widget is drawn, and the widgets are redrawn every 15 minutes.
 */
internal object WidgetTime {
  private const val MINUTE = 60_000L
  private const val HOUR = 60 * MINUTE
  private const val DAY = 24 * HOUR

  /** After this long without a fresh read the widgets call the data out of date. */
  private const val STALE_AFTER = HOUR

  fun isStale(updatedAt: Long, now: Long): Boolean = now - updatedAt > STALE_AFTER

  /** A row's age: "now", "9 min", "3 h", "2 days". The same rule as the app's `sinceLabel`. */
  fun age(at: Long, now: Long): String {
    val elapsed = (now - at).coerceAtLeast(0)
    return when {
      elapsed < MINUTE -> "now"
      elapsed < HOUR -> "${elapsed / MINUTE} min"
      elapsed < DAY -> "${elapsed / HOUR} h"
      elapsed < 2 * DAY -> "1 day"
      else -> "${elapsed / DAY} days"
    }
  }

  /** The freshness label where there is little room: "now", "3 min", "2 h". */
  fun freshShort(updatedAt: Long, now: Long): String {
    val elapsed = (now - updatedAt).coerceAtLeast(0)
    return when {
      elapsed < MINUTE -> "now"
      elapsed < HOUR -> "${elapsed / MINUTE} min"
      else -> "${elapsed / HOUR} h"
    }
  }

  /** The freshness label: "now", "3 min ago", "2 h ago". */
  fun freshLong(updatedAt: Long, now: Long): String {
    val short = freshShort(updatedAt, now)
    return if (short == "now") short else "$short ago"
  }

  /** An age for a screen reader: "just now", "1 minute ago", "4 minutes ago", "2 hours ago". */
  fun spoken(at: Long, now: Long): String {
    val elapsed = (now - at).coerceAtLeast(0)
    return when {
      elapsed < MINUTE -> "just now"
      elapsed < HOUR -> plural(elapsed / MINUTE, "minute")
      elapsed < DAY -> plural(elapsed / HOUR, "hour")
      else -> plural(elapsed / DAY, "day")
    }
  }

  private fun plural(count: Long, unit: String): String =
    if (count == 1L) "1 $unit ago" else "$count ${unit}s ago"
}

/**
 * How fresh the snapshot is, ready to draw: the label, whether it is out of date (the label then
 * turns amber) and what a screen reader says for it.
 */
internal class Freshness(val text: String, val stale: Boolean, val spoken: String)

/**
 * The freshness of [snapshot] at [now]. When the phone can't reach the computer the label says
 * since when it shows data ("from 9:40") in place of an age.
 */
internal fun freshnessOf(snapshot: WidgetSnapshot, now: Long, short: Boolean): Freshness {
  val stale = WidgetTime.isStale(snapshot.updatedAt, now)
  val unreachable = snapshot.unreachable
  if (unreachable != null) {
    return Freshness("from ${unreachable.since}", stale, "Showing ${unreachable.since}.")
  }
  val text = if (short) WidgetTime.freshShort(snapshot.updatedAt, now) else WidgetTime.freshLong(snapshot.updatedAt, now)
  return Freshness(text, stale, "Updated ${WidgetTime.spoken(snapshot.updatedAt, now)}.")
}
