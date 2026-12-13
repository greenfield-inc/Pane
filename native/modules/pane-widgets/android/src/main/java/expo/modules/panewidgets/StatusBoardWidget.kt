package expo.modules.panewidgets

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalSize
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.layout.Alignment
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text

/**
 * Status board: Home's four counts, and each machine's last two hours as a strip. A glance, not
 * a list: nothing here opens a single Pane.
 */
class StatusBoardWidget : GlanceAppWidget() {
  override val sizeMode = SizeMode.Responsive(WidgetSizes.all)

  override suspend fun provideGlance(context: Context, id: GlanceId) {
    provideSnapshotContent(context, id) { snapshot, now, layout -> StatusBoard(snapshot, now, layout) }
  }
}

class StatusBoardWidgetReceiver : GlanceAppWidgetReceiver() {
  override val glanceAppWidget: GlanceAppWidget = StatusBoardWidget()

  override fun onDeleted(context: Context, appWidgetIds: IntArray) {
    super.onDeleted(context, appWidgetIds)
    AppearanceStore.forget(context, appWidgetIds)
  }
}

/** One of the four counts. [count] is null while loading or when the phone can't vouch for it. */
private class Tile(
  val label: String,
  val glyph: Int,
  val tone: Tone,
  val count: Int?,
  val link: String,
  val amberWhenAny: Boolean = false,
)

/** How the tiles are drawn at one size. */
private class TileStyle(
  val numberSize: Int,
  val labelSize: Int,
  val glyph: Boolean = true,
  val tappable: Boolean = true,
  /** Out of date on the smallest widget, which has no label to turn amber: the numbers dim. */
  val dim: Boolean = false,
  /** Before the first snapshot: a grey bar in place of each number. */
  val loading: Boolean = false,
)

private fun tilesOf(counts: Counts): List<Tile> = listOf(
  Tile("All panes", R.drawable.pw_glyph_all, Palette.allPanes, counts.all, Links.ALL),
  Tile("Needs you", R.drawable.pw_glyph_needs, Palette.amber, counts.needs, Links.NEEDS, amberWhenAny = true),
  Tile("Working", R.drawable.pw_glyph_working, Palette.working, counts.working, Links.WORKING),
  // The app draws its Pinned tile's pin in the secondary text colour; neutral is the widgets' match.
  Tile("Pinned", R.drawable.pw_glyph_pin, Palette.neutral, counts.pinned, Links.PINNED),
)

/** The 4x2 row of counts: room for a 17sp number over a 10sp label without clipping the label's descenders. */
private val TILE_ROW = 46.dp

/** A count as drawn: a dash for one the phone can't vouch for. */
private fun countText(count: Int?): String = count?.toString() ?: "–"

@Composable
private fun StatusBoard(snapshot: WidgetSnapshot, now: Long, layout: WidgetLayout) {
  when {
    snapshot.state == SnapshotState.Unpaired -> UnpairedWidget(layout, "to see your machines here.")
    snapshot.state == SnapshotState.Loading -> StatusLoading(layout)
    layout == WidgetLayout.Small -> StatusSmall(snapshot, now)
    layout == WidgetLayout.Large -> StatusLarge(snapshot, now)
    layout == WidgetLayout.Wide -> StatusWide(snapshot, now)
    else -> StatusMedium(snapshot, now, layout)
  }
}

/** 2x2: the four counts in a grid. One tap target, opens Home. */
@Composable
private fun StatusSmall(snapshot: WidgetSnapshot, now: Long) {
  val freshness = freshnessOf(snapshot, now, short = true)
  val tiles = tilesOf(snapshot.counts)
  val counts = tiles.joinToString(", ") { "${it.label} ${it.count?.toString() ?: "unknown"}" }
  WidgetFrame(WidgetLayout.Small, Links.HOME, "Pane, Status board. $counts. ${freshness.spoken} Opens Pane.") {
    TileGrid(tiles, GlanceModifier.fillMaxSize(), TileStyle(20, 10, tappable = false, dim = freshness.stale))
  }
}

/**
 * 4x2 and the cover screen: the counts in a row, the first two machines with their strips, and a
 * footer: what the strips span on the left, how fresh the data is on the right. Without a strip
 * the footer only says how fresh it is, so no second time sits beside "Updated now".
 */
@Composable
private fun StatusMedium(snapshot: WidgetSnapshot, now: Long, layout: WidgetLayout) {
  val cover = layout == WidgetLayout.Cover
  val freshness = freshnessOf(snapshot, now, short = false)
  val updated = snapshot.unreachable?.let { "Updated ${it.since}" } ?: "Updated ${freshness.text}"
  WidgetFrame(layout) {
    Column(modifier = GlanceModifier.fillMaxSize()) {
      Row(modifier = GlanceModifier.fillMaxWidth().height(TILE_ROW)) {
        tilesOf(snapshot.counts).forEachIndexed { index, tile ->
          if (index > 0) Spacer(GlanceModifier.width(6.dp))
          // The cover screen's tiles are too narrow for a glyph beside the label.
          CountTile(tile, GlanceModifier.defaultWeight().fillMaxHeight(), TileStyle(17, 10, glyph = !cover))
        }
      }
      Spacer(GlanceModifier.height(5.dp))
      val machines = snapshot.machines.take(2)
      machines.forEach { machine -> MachineLine(machine) }
      // The footer belongs to the strips, so it sits right under them; a taller cell leaves its spare room below.
      Row(modifier = GlanceModifier.fillMaxWidth()) {
        if (hasStrips(machines)) Text("Last 2 hours", style = type(Ink.muted, 12), maxLines = 1)
        Spacer(GlanceModifier.defaultWeight())
        Text(updated, style = type(if (freshness.stale) Palette.amber.solid else Ink.muted, 12), maxLines = 1)
      }
      Spacer(GlanceModifier.defaultWeight())
    }
  }
}

/** 4x4: the header, the counts as a 2x2 grid of tall tiles, then "Last 2 hours" per machine. */
@Composable
private fun StatusLarge(snapshot: WidgetSnapshot, now: Long) {
  // The size Glance draws for, not the widget's real one: the tall size has room for four machines.
  val tall = WidgetSizes.isTall(LocalSize.current)
  WidgetFrame(WidgetLayout.Large) {
    Column(modifier = GlanceModifier.fillMaxSize()) {
      StatusHeader(snapshot, now)
      Spacer(GlanceModifier.height(5.dp))
      TileGrid(
        tilesOf(snapshot.counts),
        // Each tile needs about 54dp for its number over its label.
        GlanceModifier.fillMaxWidth().height(if (tall) 128.dp else 114.dp),
        TileStyle(if (tall) 24 else 20, 12),
      )
      MachineColumn(snapshot.machines.take(if (tall) 4 else 2), GlanceModifier.defaultWeight().fillMaxWidth())
    }
  }
}

/** Unfolded: the counts in the left column, the machines in the right. */
@Composable
private fun StatusWide(snapshot: WidgetSnapshot, now: Long) {
  WidgetFrame(WidgetLayout.Wide) {
    Column(modifier = GlanceModifier.fillMaxSize()) {
      StatusHeader(snapshot, now)
      Spacer(GlanceModifier.height(5.dp))
      Row(modifier = GlanceModifier.defaultWeight().fillMaxWidth()) {
        TileGrid(tilesOf(snapshot.counts), GlanceModifier.defaultWeight().fillMaxHeight(), TileStyle(24, 12))
        Spacer(GlanceModifier.width(20.dp))
        MachineColumn(snapshot.machines.take(3), GlanceModifier.defaultWeight().fillMaxHeight())
      }
    }
  }
}

@Composable
private fun StatusHeader(snapshot: WidgetSnapshot, now: Long) {
  val freshness = freshnessOf(snapshot, now, short = false)
  WidgetHeader("Status", Links.HOME, "Pane, Status board. ${freshness.spoken}", freshness)
}

/** A line and strip per machine under "Last 2 hours" with the strip's axis below, or under "Computers" when no strip is drawn. */
@Composable
private fun MachineColumn(machines: List<Machine>, modifier: GlanceModifier) {
  Column(modifier = modifier) {
    SectionLabel(if (hasStrips(machines)) "Last 2 hours" else "Computers")
    machines.forEach { machine -> MachineLine(machine) }
    if (hasStrips(machines)) {
      Row(modifier = GlanceModifier.fillMaxWidth()) {
        Text("2 h ago", style = type(Ink.muted, 12), maxLines = 1)
        Spacer(GlanceModifier.defaultWeight())
        Text("now", style = type(Ink.muted, 12), maxLines = 1)
      }
    }
    Spacer(GlanceModifier.defaultWeight())
  }
}

/** Whether any of [machines] draws a strip: the strips' axis is only labelled when there is one to read it against. */
private fun hasStrips(machines: List<Machine>): Boolean = machines.any { !it.strip.isNullOrEmpty() }

/** The four counts as two rows of two, sharing whatever space [modifier] gives them. */
@Composable
private fun TileGrid(tiles: List<Tile>, modifier: GlanceModifier, style: TileStyle) {
  Column(modifier = modifier) {
    for (first in 0 until 4 step 2) {
      if (first > 0) Spacer(GlanceModifier.height(6.dp))
      Row(modifier = GlanceModifier.defaultWeight().fillMaxWidth()) {
        CountTile(tiles[first], GlanceModifier.defaultWeight().fillMaxHeight(), style)
        Spacer(GlanceModifier.width(6.dp))
        CountTile(tiles[first + 1], GlanceModifier.defaultWeight().fillMaxHeight(), style)
      }
    }
  }
}

/**
 * One count on a raised tile: the number over its label and glyph. The "Needs you" number is
 * amber when anything waits. Tapping it opens Home with that count selected.
 */
@Composable
private fun CountTile(tile: Tile, modifier: GlanceModifier, style: TileStyle) {
  val amber = tile.amberWhenAny && (tile.count ?: 0) > 0
  val numberColor = when {
    style.dim && amber -> Palette.amber.alpha(Palette.FADE)
    style.dim -> Palette.fadedText
    amber -> Palette.amber.solid
    else -> Ink.text
  }
  val shaped = modifier.rounded(Ink.raised, 12.dp).padding(horizontal = 7.dp, vertical = 3.dp)
  val target = if (style.tappable) {
    shaped.opens(tile.link, "${tile.label}, ${tile.count?.toString() ?: "unknown"}. Opens ${tile.label}.")
  } else {
    shaped
  }
  Column(modifier = target, verticalAlignment = Alignment.CenterVertically) {
    if (style.loading) {
      Bone(GlanceModifier.size(width = 18.dp, height = 14.dp), Palette.wash)
      Spacer(GlanceModifier.height(4.dp))
    } else {
      Text(countText(tile.count), style = type(numberColor, style.numberSize, FontWeight.Bold), maxLines = 1)
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
      if (style.glyph) {
        Glyph(tile.glyph, tile.tone.solid, 7.dp)
        Spacer(GlanceModifier.width(4.dp))
      }
      Text(tile.label, style = type(Ink.muted, style.labelSize), maxLines = 1)
    }
  }
}

/**
 * A machine: its coloured square, its name (muted while it can't be reached), what it is doing
 * at the right (amber when it needs the person), and under them its strip, when it reports one.
 * Tapping it opens the app on that machine.
 */
@Composable
private fun MachineLine(machine: Machine) {
  val spoken = if (machine.label.isEmpty()) "${machine.name}." else "${machine.name}. ${machine.label}."
  Column(modifier = GlanceModifier.fillMaxWidth().padding(bottom = 4.dp).opens(machine.link, spoken)) {
    Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
      Glyph(R.drawable.pw_glyph_machine, Palette.machine(machine.color))
      Spacer(GlanceModifier.width(6.dp))
      Text(
        machine.name,
        modifier = GlanceModifier.defaultWeight(),
        style = type(if (machine.reachable) Ink.text else Ink.muted, 13, FontWeight.Medium),
        maxLines = 1,
      )
      Spacer(GlanceModifier.width(6.dp))
      Text(
        machine.label,
        style = type(if (machine.labelNeeds) Palette.amber.solid else Ink.muted, 12),
        maxLines = 1,
      )
    }
    if (machine.strip != null) {
      Spacer(GlanceModifier.height(2.dp))
      ActivityStrip(machine.strip)
    }
  }
}

/** Before the first snapshot: the tiles with a grey bar for each number, and two grey machine lines. Opens the app. */
@Composable
private fun StatusLoading(layout: WidgetLayout) {
  val tiles = tilesOf(Counts(null, null, null, null, null))
  WidgetFrame(layout, Links.HOME, "Pane, Status board. Loading. Opens Pane.") {
    if (layout == WidgetLayout.Small) {
      TileGrid(tiles, GlanceModifier.fillMaxSize(), TileStyle(20, 10, tappable = false, loading = true))
    } else {
      Column(modifier = GlanceModifier.fillMaxSize()) {
        Row(modifier = GlanceModifier.fillMaxWidth().height(TILE_ROW)) {
          tiles.forEachIndexed { index, tile ->
            if (index > 0) Spacer(GlanceModifier.width(6.dp))
            CountTile(
              tile,
              GlanceModifier.defaultWeight().fillMaxHeight(),
              TileStyle(17, 10, glyph = layout != WidgetLayout.Cover, tappable = false, loading = true),
            )
          }
        }
        repeat(2) {
          Spacer(GlanceModifier.height(12.dp))
          Bone(GlanceModifier.fillMaxWidth().height(11.dp), Ink.raised)
        }
      }
    }
  }
}
