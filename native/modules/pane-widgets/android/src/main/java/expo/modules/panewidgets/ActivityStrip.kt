package expo.modules.panewidgets

import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.glance.GlanceModifier
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.unit.ColorProvider

private const val SLOTS = 24
private const val GROUP = 8

/**
 * A machine's last two hours as a small bar chart: 24 five-minute slots, oldest at the left.
 * Time the person was needed stands tall (amber), working and ready are mid-height, idle is low
 * and faint, offline or unknown is a hollow outline. It still reads without colour.
 *
 * Glance has no canvas, so each bar is a box that sits on the bottom of its slot. A row can hold
 * ten children at most, so the 24 slots are three rows of eight inside one row.
 */
@Composable
internal fun ActivityStrip(strip: String) {
  // A strip that is not 24 letters is lined up on "now": the newest slots are kept and the
  // missing oldest ones draw as unknown.
  val slots = strip.takeLast(SLOTS).padStart(SLOTS, 'o')
  Row(modifier = GlanceModifier.fillMaxWidth().height(9.dp)) {
    for (group in 0 until SLOTS / GROUP) {
      Row(modifier = GlanceModifier.defaultWeight().fillMaxHeight()) {
        for (index in 0 until GROUP) {
          Slot(slots[group * GROUP + index], GlanceModifier.defaultWeight().fillMaxHeight())
        }
      }
    }
  }
}

/** One slot: its bar at the bottom, and the 1.5dp gap to the next slot. */
@Composable
private fun Slot(letter: Char, modifier: GlanceModifier) {
  Box(modifier = modifier.padding(end = 1.5.dp), contentAlignment = Alignment.BottomCenter) {
    when (letter) {
      'b' -> Bar(9, Palette.amber.solid)
      'w' -> Bar(5, Palette.working.solid)
      'd' -> Bar(5, Palette.ready.solid)
      'i' -> Bar(2, Palette.neutral.alpha(Palette.FADE))
      // 'o', and any letter this version doesn't know.
      else -> Hollow()
    }
  }
}

/**
 * An offline or unknown slot: a 1dp outline with the widget's own background inside. Drawn as a
 * box in a box, because a tinted outline drawable fills in when the launcher scales it.
 */
@Composable
private fun Hollow() {
  Box(modifier = GlanceModifier.fillMaxWidth().height(5.dp).background(Palette.neutral.alpha(0.6f)).padding(1.dp)) {
    Spacer(GlanceModifier.fillMaxSize().background(Ink.containerSolid))
  }
}

@Composable
private fun Bar(height: Int, color: ColorProvider) {
  Spacer(GlanceModifier.fillMaxWidth().height(height.dp).background(color))
}
