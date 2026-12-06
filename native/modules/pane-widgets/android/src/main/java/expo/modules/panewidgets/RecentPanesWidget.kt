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
 * a row opens that Pane. Set to Show Pinned ([RecentShow]) it lists only the pins, and the large
 * sizes add what waits on the person outside them.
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
    RecentShowStore.forget(context, appWidgetIds)
  }
}

@Composable
private fun RecentPanes(snapshot: WidgetSnapshot, now: Long, layout: WidgetLayout) {
  when {
    snapshot.state == SnapshotState.Unpaired -> UnpairedWidget(layout, "to see your Panes here.")
    snapshot.state == SnapshotState.Loading -> RecentLoading(layout)
    LocalRecentShow.current == RecentShow.Pinned -> PinnedPanes(snapshot, now, layout)
    layout == WidgetLayout.Small -> RecentSmall(snapshot, now)
    layout == WidgetLayout.Large -> RecentLarge(snapshot, now, layout)
    // Two columns need something in each; with nothing pinned the wide widget is one list.
    layout == WidgetLayout.Wide ->
      if (snapshot.pinned.isEmpty() || snapshot.recent.isEmpty()) RecentLarge(snapshot, now, layout) else RecentWide(snapshot, now)
    else -> RecentMedium(snapshot, now, layout)
  }
}

private fun needsCount(snapshot: WidgetSnapshot): Int = snapshot.counts.needs ?: 0

/** "Pane, Recent Panes. 2 need you. Updated 3 minutes ago.", or "Pane, Pinned. ..." */
private fun headerSpoken(snapshot: WidgetSnapshot, freshness: Freshness, title: String = "Recent Panes"): String {
  val needs = needsCount(snapshot)
  val middle = if (needs > 0) " ${needsPhrase(needs)}." else ""
  return "Pane, $title.$middle ${freshness.spoken}"
}

private fun needsPhrase(count: Int): String = if (count == 1) "1 needs you" else "$count need you"

/** The header: "Recent", which opens Recent, or with [pinned] "Pinned", which opens Home on Pinned. */
@Composable
private fun RecentHeader(snapshot: WidgetSnapshot, now: Long, short: Boolean, pinned: Boolean = false) {
  val freshness = freshnessOf(snapshot, now, short)
  val needs = needsCount(snapshot)
  WidgetHeader(
    title = if (pinned) "Pinned" else "Recent",
    link = if (pinned) Links.PINNED else Links.RECENT,
    spoken = headerSpoken(snapshot, freshness, if (pinned) "Pinned" else "Recent Panes"),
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

// MARK: Show = Pinned

/**
 * What waits on the person outside the pins, for the large sizes' Needs you section. A pinned
 * Pane's own terminal prompt is left out: its pinned row already says "Needs you".
 */
private fun waitingOutsidePins(snapshot: WidgetSnapshot): List<Question> {
  val pinnedLinks = snapshot.pinned.map { it.link }.toSet()
  return snapshot.waiting.filter { it.link !in pinnedLinks }
}

@Composable
private fun PinnedEmpty(modifier: GlanceModifier, short: Boolean) {
  CenteredMessage(modifier, "Pin a Pane to keep it here", if (short) null else "Long-press a Pane in Pane and pick Pin.")
}

/** Recent Panes set to Show Pinned, at every size. */
@Composable
private fun PinnedPanes(snapshot: WidgetSnapshot, now: Long, layout: WidgetLayout) {
  when (layout) {
    WidgetLayout.Small -> PinnedSmall(snapshot, now)
    WidgetLayout.Large -> PinnedLarge(snapshot, now)
    WidgetLayout.Wide -> if (waitingOutsidePins(snapshot).isEmpty()) PinnedLarge(snapshot, now, WidgetLayout.Wide) else PinnedWide(snapshot, now)
    else -> PinnedMedium(snapshot, now, layout)
  }
}

/** 2x2: up to three pins by name, and how many need you. One tap target, opens Home on Pinned. */
@Composable
private fun PinnedSmall(snapshot: WidgetSnapshot, now: Long) {
  val freshness = freshnessOf(snapshot, now, short = true)
  val rows = snapshot.pinned.take(3)
  val needs = needsCount(snapshot)
  val names = rows.joinToString(" ") { "${it.name}, ${statusWord(it)}." }
  WidgetFrame(WidgetLayout.Small, Links.PINNED, "${headerSpoken(snapshot, freshness, "Pinned")} $names Opens Pinned.") {
    Column(modifier = GlanceModifier.fillMaxSize()) {
      TitleMark("Pinned", link = null, spoken = "")
      Spacer(GlanceModifier.height(4.dp))
      if (rows.isEmpty()) {
        PinnedEmpty(GlanceModifier.defaultWeight().fillMaxWidth(), short = true)
      } else {
        rows.forEach { row ->
          PaneLine(row, now, GlanceModifier.defaultWeight().fillMaxWidth(), rightText = false, tappable = false)
        }
        repeat(3 - rows.size) { Spacer(GlanceModifier.defaultWeight()) }
      }
      Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        if (needs > 0) Footnote("${needsPhrase(needs)} · ")
        Footnote(freshness.text, amber = freshness.stale)
      }
    }
  }
}

/** 4x2 and the cover screen: three pins with their age or an amber "Needs you"; each opens its Pane. */
@Composable
private fun PinnedMedium(snapshot: WidgetSnapshot, now: Long, layout: WidgetLayout) {
  val note = snapshot.unreachable?.note
  val slots = if (note != null) 2 else 3
  val rows = snapshot.pinned.take(slots)
  WidgetFrame(layout) {
    Column(modifier = GlanceModifier.fillMaxSize()) {
      RecentHeader(snapshot, now, short = layout == WidgetLayout.Cover, pinned = true)
      Spacer(GlanceModifier.height(4.dp))
      if (rows.isEmpty()) {
        PinnedEmpty(GlanceModifier.defaultWeight().fillMaxWidth(), short = false)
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

/** 4x4: the pins, then "Needs you" with what waits outside them, as one scrolling list. */
@Composable
private fun PinnedLarge(snapshot: WidgetSnapshot, now: Long, layout: WidgetLayout = WidgetLayout.Large) {
  val note = snapshot.unreachable?.note
  val waiting = waitingOutsidePins(snapshot)
  WidgetFrame(layout) {
    Column(modifier = GlanceModifier.fillMaxSize()) {
      RecentHeader(snapshot, now, short = false, pinned = true)
      Spacer(GlanceModifier.height(4.dp))
      if (snapshot.pinned.isEmpty() && waiting.isEmpty()) {
        PinnedEmpty(GlanceModifier.defaultWeight().fillMaxWidth(), short = false)
      } else {
        LazyColumn(modifier = GlanceModifier.defaultWeight().fillMaxWidth()) {
          if (snapshot.pinned.isEmpty()) {
            item { PinnedEmpty(GlanceModifier.fillMaxWidth().height(64.dp), short = true) }
          } else {
            items(snapshot.pinned.size) { index -> RecentCard(snapshot.pinned[index], now) }
          }
          if (waiting.isNotEmpty()) {
            item { SectionLabel("Needs you") }
            items(waiting.size) { index -> QuestionRow(waiting[index], now) }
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

/** Unfolded: the pins in the left column, what waits outside them in the right. */
@Composable
private fun PinnedWide(snapshot: WidgetSnapshot, now: Long) {
  val note = snapshot.unreachable?.note
  val waiting = waitingOutsidePins(snapshot)
  WidgetFrame(WidgetLayout.Wide) {
    Column(modifier = GlanceModifier.fillMaxSize()) {
      RecentHeader(snapshot, now, short = false, pinned = true)
      Spacer(GlanceModifier.height(4.dp))
      Row(modifier = GlanceModifier.defaultWeight().fillMaxWidth()) {
        if (snapshot.pinned.isEmpty()) {
          PinnedEmpty(GlanceModifier.defaultWeight().fillMaxHeight(), short = false)
        } else {
          LazyColumn(modifier = GlanceModifier.defaultWeight().fillMaxHeight()) {
            items(snapshot.pinned.size) { index -> RecentCard(snapshot.pinned[index], now) }
          }
        }
        Spacer(GlanceModifier.width(20.dp))
        LazyColumn(modifier = GlanceModifier.defaultWeight().fillMaxHeight()) {
          item { SectionLabel("Needs you") }
          items(waiting.size) { index -> QuestionRow(waiting[index], now) }
        }
      }
      if (note != null) {
        Spacer(GlanceModifier.height(4.dp))
        NoteBar(note)
      }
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
