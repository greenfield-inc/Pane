package expo.modules.panewidgets

import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.glance.GlanceModifier
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text

/** A Pane's status as a word. A screen reader always hears it; the glyph is never the only signal. */
internal fun statusWord(row: PaneRow): String = when {
  row.paused -> "Paused"
  row.status == PaneStatus.Working -> "Working"
  row.status == PaneStatus.Needs -> "Needs you"
  row.status == PaneStatus.Ready -> "Ready"
  else -> "Idle"
}

/** A two-line row's second line: "Working · now", or a faded row's own text ("Offline since 9:40"). */
internal fun rowDetail(row: PaneRow, now: Long): String =
  if (row.faded) row.detail ?: statusWord(row) else "${statusWord(row)} · ${WidgetTime.age(row.at, now)}"

/**
 * What a screen reader says for a Pane's row: "worktree-disk-savings, Working, now,
 * Parsa-DevBox." A faded row says why in place of its age: "relay-reconnect, Idle, Offline since
 * 9:40."
 */
internal fun rowSpoken(row: PaneRow, now: Long, withMachine: Boolean): String {
  val word = statusWord(row)
  if (row.faded) return "${row.name}, $word, ${row.detail ?: "${row.machineName} can't be reached"}."
  val machine = if (withMachine && row.machineName.isNotEmpty()) ", ${row.machineName}" else ""
  return "${row.name}, $word, ${WidgetTime.age(row.at, now)}$machine."
}

/**
 * A Pane's status glyph: a filled circle (working), a diamond (needs you), a ring (ready) or a
 * small dot (idle), in Pane's status colour; two muted bars when it is paused. A faded row uses
 * the see-through copy of the same drawing.
 */
@Composable
internal fun StatusGlyph(row: PaneRow, size: Dp = 8.dp) {
  val faded = row.faded
  if (row.paused) {
    Glyph(if (faded) R.drawable.pw_glyph_paused_faded else R.drawable.pw_glyph_paused, Ink.muted, size)
    return
  }
  when (row.status) {
    PaneStatus.Working ->
      Glyph(if (faded) R.drawable.pw_glyph_working_faded else R.drawable.pw_glyph_working, Palette.working.solid, size)
    PaneStatus.Needs ->
      Glyph(if (faded) R.drawable.pw_glyph_needs_faded else R.drawable.pw_glyph_needs, Palette.amber.solid, size)
    PaneStatus.Ready ->
      Glyph(if (faded) R.drawable.pw_glyph_ready_faded else R.drawable.pw_glyph_ready, Palette.ready.solid, size)
    PaneStatus.Idle ->
      Glyph(if (faded) R.drawable.pw_glyph_idle_faded else R.drawable.pw_glyph_idle, Palette.neutral.solid, size)
  }
}

/** The glyph in the 10dp column every plain row keeps for it, so names line up. */
@Composable
internal fun GlyphSlot(row: PaneRow) {
  Box(modifier = GlanceModifier.width(10.dp), contentAlignment = Alignment.Center) {
    StatusGlyph(row)
  }
}

/**
 * A Pane on one line: glyph, name, and at the right its age, a faded row's own text, or (with
 * [needsWord]) an amber "Needs you". Tapping it opens the Pane. With [rightText] off it is the
 * name-only row of the smallest widget, and its widget is the tap target.
 */
@Composable
internal fun PaneLine(
  row: PaneRow,
  now: Long,
  modifier: GlanceModifier,
  needsWord: Boolean = false,
  withMachine: Boolean = false,
  rightText: Boolean = true,
  tappable: Boolean = true,
) {
  val target = if (tappable) modifier.opens(row.link, rowSpoken(row, now, withMachine)) else modifier
  Row(modifier = target, verticalAlignment = Alignment.CenterVertically) {
    GlyphSlot(row)
    Spacer(GlanceModifier.width(8.dp))
    Text(
      row.name,
      modifier = GlanceModifier.defaultWeight(),
      style = type(if (row.faded) Palette.fadedText else Ink.text, 14, FontWeight.Medium),
      maxLines = 1,
    )
    if (rightText) {
      Spacer(GlanceModifier.width(8.dp))
      when {
        row.faded -> Text(row.detail ?: statusWord(row), style = type(Palette.fadedText, 12), maxLines = 1)
        needsWord && row.status == PaneStatus.Needs && !row.paused ->
          Text("Needs you", style = type(Palette.amber.solid, 12), maxLines = 1)
        else -> Text(WidgetTime.age(row.at, now), style = type(Ink.muted, 12), maxLines = 1)
      }
    }
  }
}
