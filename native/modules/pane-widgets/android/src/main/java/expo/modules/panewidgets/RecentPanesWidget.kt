package expo.modules.panewidgets

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.ui.unit.dp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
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
 * Recent Panes: the pinned Panes, then the ones last opened, each with its status glyph. A tap on
 * a row opens that Pane.
 */
class RecentPanesWidget : GlanceAppWidget() {
  override val sizeMode = SizeMode.Responsive(WidgetSizes.all)

  override suspend fun provideGlance(context: Context, id: GlanceId) {
    provideSnapshotContent(context, id) { snapshot, now, layout -> RecentPanes(snapshot, now, layout) }
  }
}

class RecentPanesWidgetReceiver : GlanceAppWidgetReceiver() {
  override val glanceAppWidget: GlanceAppWidget = RecentPanesWidget()

  override fun onDeleted(context: Context, appWidgetIds: IntArray) {
    super.onDeleted(context, appWidgetIds)
    AppearanceStore.forget(context, appWidgetIds)
  }
}

@Composable
private fun RecentPanes(snapshot: WidgetSnapshot, now: Long, layout: WidgetLayout) {
  when {
    snapshot.state == SnapshotState.Unpaired -> UnpairedWidget(layout, "to see your Panes here.")
    snapshot.state == SnapshotState.Loading -> RecentLoading(layout)
    layout == WidgetLayout.Small -> RecentSmall(snapshot, now)
    layout == WidgetLayout.Large -> RecentLarge(snapshot, now, layout)
    // Two columns need something in each; with nothing pinned the wide widget is one list.
    layout == WidgetLayout.Wide ->
      if (snapshot.pinned.isEmpty() || snapshot.recent.isEmpty()) RecentLarge(snapshot, now, layout) else RecentWide(snapshot, now)
    else -> RecentMedium(snapshot, now, layout)
  }
}

private fun needsCount(snapshot: WidgetSnapshot): Int = snapshot.counts.needs ?: 0

/** "Pane, Recent Panes. 2 need you. Updated 3 minutes ago." */
private fun headerSpoken(snapshot: WidgetSnapshot, freshness: Freshness): String {
  val needs = needsCount(snapshot)
  val middle = if (needs > 0) " ${needsPhrase(needs)}." else ""
  return "Pane, Recent Panes.$middle ${freshness.spoken}"
}

private fun needsPhrase(count: Int): String = if (count == 1) "1 needs you" else "$count need you"

@Composable
private fun RecentHeader(snapshot: WidgetSnapshot, now: Long, short: Boolean) {
  val freshness = freshnessOf(snapshot, now, short)
  val needs = needsCount(snapshot)
  WidgetHeader(
    title = "Recent",
    link = Links.RECENT,
    spoken = headerSpoken(snapshot, freshness),
    freshness = freshness,
    chip = if (needs > 0) {
      { NeedsChip(needsPhrase(needs), "${needsPhrase(needs)}. Opens Needs you.") }
    } else {
      null
    },
  )
}

@Composable
private fun RecentEmpty(modifier: GlanceModifier) {
  CenteredMessage(modifier, "No recent Panes", "Panes and Sessions you open show here.")
}

/** 2x2: up to three names with their glyphs, and how many need you. One tap target, opens Recent. */
@Composable
private fun RecentSmall(snapshot: WidgetSnapshot, now: Long) {
  val freshness = freshnessOf(snapshot, now, short = true)
  val rows = (snapshot.pinned + snapshot.recent).take(3)
  val needs = needsCount(snapshot)
  WidgetFrame(WidgetLayout.Small, Links.RECENT, headerSpoken(snapshot, freshness)) {
    Column(modifier = GlanceModifier.fillMaxSize()) {
      TitleMark("Recent", link = null, spoken = "")
      Spacer(GlanceModifier.height(4.dp))
      if (rows.isEmpty()) {
        CenteredMessage(GlanceModifier.defaultWeight().fillMaxWidth(), "No recent Panes", null)
      } else {
        rows.forEach { row ->
          PaneLine(row, now, GlanceModifier.defaultWeight().fillMaxWidth(), rightText = false, tappable = false)
        }
        // Empty slots keep one or two rows at the height three would have.
        repeat(3 - rows.size) { Spacer(GlanceModifier.defaultWeight()) }
      }
      Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        if (needs > 0) Footnote("${needsPhrase(needs)} · ")
        Footnote(freshness.text, amber = freshness.stale)
      }
    }
  }
}

/**
 * 4x2 and the cover screen: three rows with their age, or an amber "Needs you". When a computer
 * can't be reached the note takes the last row's place.
 */
@Composable
private fun RecentMedium(snapshot: WidgetSnapshot, now: Long, layout: WidgetLayout) {
  val note = snapshot.unreachable?.note
  val slots = if (note != null) 2 else 3
  val rows = (snapshot.pinned + snapshot.recent).take(slots)
  WidgetFrame(layout) {
    Column(modifier = GlanceModifier.fillMaxSize()) {
      RecentHeader(snapshot, now, short = layout == WidgetLayout.Cover)
      Spacer(GlanceModifier.height(4.dp))
      if (rows.isEmpty()) {
        RecentEmpty(GlanceModifier.defaultWeight().fillMaxWidth())
      } else {
        rows.forEachIndexed { index, row ->
          if (index > 0) Hairline()
          PaneLine(row, now, GlanceModifier.defaultWeight().fillMaxWidth(), needsWord = true, withMachine = true)
        }
        repeat(slots - rows.size) { Spacer(GlanceModifier.defaultWeight()) }
      }
      if (note != null) NoteBar(note)
    }
  }
}

/** 4x4: "Pinned" and "Recent" as one scrolling list of two-line rows. */
@Composable
private fun RecentLarge(snapshot: WidgetSnapshot, now: Long, layout: WidgetLayout) {
  val note = snapshot.unreachable?.note
  WidgetFrame(layout) {
    Column(modifier = GlanceModifier.fillMaxSize()) {
      RecentHeader(snapshot, now, short = false)
      Spacer(GlanceModifier.height(4.dp))
      if (snapshot.pinned.isEmpty() && snapshot.recent.isEmpty()) {
        RecentEmpty(GlanceModifier.defaultWeight().fillMaxWidth())
      } else {
        LazyColumn(modifier = GlanceModifier.defaultWeight().fillMaxWidth()) {
          if (snapshot.pinned.isNotEmpty()) {
            item { SectionLabel("Pinned") }
            items(snapshot.pinned.size) { index -> RecentCard(snapshot.pinned[index], now) }
          }
          if (snapshot.recent.isNotEmpty()) {
            item { SectionLabel("Recent") }
            items(snapshot.recent.size) { index -> RecentCard(snapshot.recent[index], now) }
          }
        }
      }
      if (note != null) {
        Spacer(GlanceModifier.height(4.dp))
        NoteBar(note)
      }
    }
  }
}

/** Unfolded: Pinned in the left column, Recent in the right, each scrolling on its own. */
@Composable
private fun RecentWide(snapshot: WidgetSnapshot, now: Long) {
  val note = snapshot.unreachable?.note
  WidgetFrame(WidgetLayout.Wide) {
    Column(modifier = GlanceModifier.fillMaxSize()) {
      RecentHeader(snapshot, now, short = false)
      Spacer(GlanceModifier.height(4.dp))
      Row(modifier = GlanceModifier.defaultWeight().fillMaxWidth()) {
        LazyColumn(modifier = GlanceModifier.defaultWeight().fillMaxHeight()) {
          item { SectionLabel("Pinned") }
          items(snapshot.pinned.size) { index -> RecentCard(snapshot.pinned[index], now) }
        }
        Spacer(GlanceModifier.width(20.dp))
        LazyColumn(modifier = GlanceModifier.defaultWeight().fillMaxHeight()) {
          item { SectionLabel("Recent") }
          items(snapshot.recent.size) { index -> RecentCard(snapshot.recent[index], now) }
        }
      }
      if (note != null) {
        Spacer(GlanceModifier.height(4.dp))
        NoteBar(note)
      }
    }
  }
}

/**
 * A Pane on a raised two-line row: glyph, its name over "Working · now", and its machine's
 * square at the right. The outer box is the gap under the row, since list rows have no margin.
 */
@Composable
private fun RecentCard(row: PaneRow, now: Long) {
  Box(modifier = GlanceModifier.fillMaxWidth().padding(bottom = 3.dp)) {
    Row(
      modifier = GlanceModifier
        .fillMaxWidth()
        .rounded(Ink.raised, 12.dp)
        .padding(horizontal = 10.dp, vertical = 5.dp)
        .opens(row.link, rowSpoken(row, now, withMachine = true)),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      GlyphSlot(row)
      Spacer(GlanceModifier.width(8.dp))
      Column(modifier = GlanceModifier.defaultWeight()) {
        Text(
          row.name,
          style = type(if (row.faded) Palette.fadedText else Ink.text, 14, FontWeight.Medium),
          maxLines = 1,
        )
        Text(rowDetail(row, now), style = type(if (row.faded) Palette.fadedText else Ink.muted, 13), maxLines = 1)
      }
      Spacer(GlanceModifier.width(8.dp))
      Glyph(
        if (row.faded) R.drawable.pw_glyph_machine_faded else R.drawable.pw_glyph_machine,
        Palette.machine(row.machineColor),
      )
    }
  }
}

/** Before the first snapshot: the title and three grey bars where the rows will be. Opens the app. */
@Composable
private fun RecentLoading(layout: WidgetLayout) {
  WidgetFrame(layout, Links.HOME, "Pane, Recent Panes. Loading. Opens Pane.") {
    Column(modifier = GlanceModifier.fillMaxSize()) {
      TitleMark("Recent", link = null, spoken = "")
      Spacer(GlanceModifier.height(4.dp))
      repeat(3) {
        Row(
          modifier = GlanceModifier.defaultWeight().fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Bone(GlanceModifier.size(8.dp), Ink.raised)
          Spacer(GlanceModifier.width(8.dp))
          Bone(GlanceModifier.defaultWeight().height(11.dp), Ink.raised)
        }
      }
    }
  }
}
