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
import androidx.glance.appwidget.lazy.LazyListScope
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
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text

/**
 * Needs you: what is waiting on the person's answer first, then what the agents are doing. This
 * version has no answer buttons: a card says "Open to answer" and opens the question in the app.
 */
class NeedsYouWidget : GlanceAppWidget() {
  override val sizeMode = SizeMode.Responsive(WidgetSizes.all)

  override suspend fun provideGlance(context: Context, id: GlanceId) {
    provideSnapshotContent(context, id) { snapshot, now, layout -> NeedsYou(snapshot, now, layout) }
  }
}

class NeedsYouWidgetReceiver : GlanceAppWidgetReceiver() {
  override val glanceAppWidget: GlanceAppWidget = NeedsYouWidget()

  override fun onDeleted(context: Context, appWidgetIds: IntArray) {
    super.onDeleted(context, appWidgetIds)
    AppearanceStore.forget(context, appWidgetIds)
  }
}

@Composable
private fun NeedsYou(snapshot: WidgetSnapshot, now: Long, layout: WidgetLayout) {
  when {
    snapshot.state == SnapshotState.Unpaired -> UnpairedWidget(layout, "to answer agents from here.")
    snapshot.state == SnapshotState.Loading -> NeedsLoading(layout)
    layout == WidgetLayout.Small -> NeedsSmall(snapshot, now)
    layout == WidgetLayout.Large -> NeedsLarge(snapshot, now, layout)
    // The second column is for what the agents are doing; with nothing waiting it is one list.
    layout == WidgetLayout.Wide ->
      if (snapshot.waiting.isEmpty()) NeedsLarge(snapshot, now, layout) else NeedsWide(snapshot, now)
    else -> NeedsMedium(snapshot, now, layout)
  }
}

/** How many are known to wait: Home's count, or the list's length when the phone can't vouch for the count. */
private fun waitingCount(snapshot: WidgetSnapshot): Int = maxOf(snapshot.counts.needs ?: 0, snapshot.waiting.size)

/** Nothing waits, and the phone knows it: every computer said so within the hour. */
private fun allClear(snapshot: WidgetSnapshot, freshness: Freshness): Boolean =
  waitingCount(snapshot) == 0 && snapshot.counts.needs != null && !freshness.stale

/** Nothing is known to wait, but something may: why, in place of "All clear". Null when there is an answer. */
private fun unsureText(snapshot: WidgetSnapshot, freshness: Freshness): String? =
  if (waitingCount(snapshot) > 0 || allClear(snapshot, freshness)) null else snapshot.unsure ?: "Not up to date"

private fun workingCount(snapshot: WidgetSnapshot): Int = snapshot.counts.working ?: snapshot.working.size

private fun readyCount(snapshot: WidgetSnapshot): Int = snapshot.counts.ready ?: snapshot.ready.size

/**
 * The line under the content. Out of date: "Answers are off until it updates." Can't reach the
 * computer: its note. Otherwise what else there is: "+1 more · 3 working · 1 ready", leaving out
 * what is zero (and "ready" where there is little room). Null when there is nothing to say.
 */
private fun footerText(snapshot: WidgetSnapshot, freshness: Freshness, withReady: Boolean): String? {
  val unreachable = snapshot.unreachable
  if (unreachable != null) return unreachable.note
  if (freshness.stale) return "Answers are off until it updates."
  unsureText(snapshot, freshness)?.let { return it }
  val parts = ArrayList<String>()
  if (snapshot.waiting.size > 1) parts.add("+${snapshot.waiting.size - 1} more")
  if (workingCount(snapshot) > 0) parts.add("${workingCount(snapshot)} working")
  if (withReady && readyCount(snapshot) > 0) parts.add("${readyCount(snapshot)} ready")
  return if (parts.isEmpty()) null else parts.joinToString(" · ")
}

/** "offline-collapse asks: Merge #1812? 4 minutes ago. Opens the approval." */
internal fun questionSpoken(question: Question, now: Long): String =
  if (question.terminal) {
    "${question.from} is waiting in its terminal: ${question.question} Opens the Pane."
  } else {
    "${question.from} asks: ${question.question} ${WidgetTime.spoken(question.at, now)}. Opens the approval."
  }

@Composable
private fun NeedsHeader(snapshot: WidgetSnapshot, now: Long, short: Boolean) {
  val freshness = freshnessOf(snapshot, now, short)
  val count = waitingCount(snapshot)
  val clear = allClear(snapshot, freshness)
  val waiting = unsureText(snapshot, freshness) ?: "$count waiting"
  WidgetHeader(
    title = if (clear) "All clear" else "Needs you",
    link = Links.NEEDS,
    spoken = if (clear) "Pane, Needs you. All clear. ${freshness.spoken}" else "Pane, Needs you. $waiting. ${freshness.spoken}",
    freshness = freshness,
    chip = if (count > 0) {
      { NeedsChip(count.toString(), "Needs you, $count. Opens Needs you.") }
    } else {
      null
    },
  )
}

/**
 * 2x2: the count in big amber digits beside "need you", then who asks first and what. One tap
 * target, opens Needs you. With nothing waiting it says "All clear" and how many are working, or
 * why the phone can't say so.
 */
@Composable
private fun NeedsSmall(snapshot: WidgetSnapshot, now: Long) {
  val freshness = freshnessOf(snapshot, now, short = true)
  val count = waitingCount(snapshot)
  val first = snapshot.waiting.firstOrNull()
  val working = workingCount(snapshot)
  val unsure = unsureText(snapshot, freshness)
  val foot = when {
    snapshot.unreachable != null -> freshness.text
    working > 0 && (count > 0 || unsure != null) -> "$working working · ${freshness.text}"
    else -> freshness.text
  }
  WidgetFrame(WidgetLayout.Small, Links.NEEDS, "Needs you, ${unsure ?: count}. ${freshness.spoken} Opens Needs you.") {
    Column(modifier = GlanceModifier.fillMaxSize()) {
      if (count > 0) {
        Row(verticalAlignment = Alignment.CenterVertically) {
          Text(count.toString(), style = type(Palette.amber.solid, 34, FontWeight.Bold), maxLines = 1)
          Spacer(GlanceModifier.width(8.dp))
          Column {
            Text(if (count == 1) "needs" else "need", style = type(Palette.amber.solid, 14, FontWeight.Bold), maxLines = 1)
            Text("you", style = type(Palette.amber.solid, 14, FontWeight.Bold), maxLines = 1)
          }
        }
        if (first != null) {
          Spacer(GlanceModifier.height(3.dp))
          Text(first.from, style = type(Ink.muted, 13), maxLines = 1)
          Text(first.question, style = type(Ink.text, 13, FontWeight.Medium), maxLines = 2)
        }
      } else {
        TitleMark(if (unsure == null) "All clear" else "Needs you", link = null, spoken = "")
        Spacer(GlanceModifier.height(6.dp))
        Text(
          unsure ?: if (working > 0) "$working working" else "Nothing needs you",
          style = type(if (unsure == null) Ink.muted else Palette.amber.solid, 14),
          maxLines = 2,
        )
      }
      Spacer(GlanceModifier.defaultWeight())
      Footnote(foot, amber = freshness.stale)
    }
  }
}

/**
 * 4x2 and the cover screen: the first question's card, then what else there is. With nothing
 * waiting, the working Panes take the space.
 */
@Composable
private fun NeedsMedium(snapshot: WidgetSnapshot, now: Long, layout: WidgetLayout) {
  val cover = layout == WidgetLayout.Cover
  val freshness = freshnessOf(snapshot, now, short = cover)
  val first = snapshot.waiting.firstOrNull()
  val unsure = unsureText(snapshot, freshness)
  val foot = footerText(snapshot, freshness, withReady = !cover)
  WidgetFrame(layout) {
    Column(modifier = GlanceModifier.fillMaxSize()) {
      NeedsHeader(snapshot, now, short = cover)
      Spacer(GlanceModifier.height(5.dp))
      if (first != null) {
        QuestionCard(first, now, questionLines = if (cover) 2 else 1)
        Spacer(GlanceModifier.defaultWeight())
        if (foot != null) Footnote(foot)
      } else if (snapshot.working.isEmpty()) {
        CenteredMessage(GlanceModifier.defaultWeight().fillMaxWidth(), unsure ?: "Nothing needs you", null)
      } else {
        val lines = if (unsure == null) 3 else 2
        val rows = snapshot.working.take(lines)
        rows.forEachIndexed { index, row ->
          if (index > 0) Hairline()
          PaneLine(row, now, GlanceModifier.defaultWeight().fillMaxWidth())
        }
        repeat(lines - rows.size) { Spacer(GlanceModifier.defaultWeight()) }
        if (unsure != null) Footnote(unsure, amber = true)
      }
    }
  }
}

/** 4x4: one scrolling list of everything waiting, then Working and Ready. */
@Composable
private fun NeedsLarge(snapshot: WidgetSnapshot, now: Long, layout: WidgetLayout) {
  val freshness = freshnessOf(snapshot, now, short = false)
  val nothing = snapshot.waiting.isEmpty() && snapshot.working.isEmpty() && snapshot.ready.isEmpty()
  val unsure = unsureText(snapshot, freshness)
  WidgetFrame(layout) {
    Column(modifier = GlanceModifier.fillMaxSize()) {
      NeedsHeader(snapshot, now, short = false)
      Spacer(GlanceModifier.height(5.dp))
      if (nothing) {
        CenteredMessage(GlanceModifier.defaultWeight().fillMaxWidth(), unsure ?: "Nothing needs you", null)
      } else {
        LazyColumn(modifier = GlanceModifier.defaultWeight().fillMaxWidth()) {
          waitingItems(snapshot, now)
          agentItems(snapshot, now)
        }
      }
      // With nothing listed, the message above already says why.
      if (!nothing || unsure == null) StateFootnote(snapshot, freshness)
    }
  }
}

/** Unfolded: what waits in the left column, Working and Ready in the right. */
@Composable
private fun NeedsWide(snapshot: WidgetSnapshot, now: Long) {
  val freshness = freshnessOf(snapshot, now, short = false)
  WidgetFrame(WidgetLayout.Wide) {
    Column(modifier = GlanceModifier.fillMaxSize()) {
      NeedsHeader(snapshot, now, short = false)
      Spacer(GlanceModifier.height(5.dp))
      Row(modifier = GlanceModifier.defaultWeight().fillMaxWidth()) {
        LazyColumn(modifier = GlanceModifier.defaultWeight().fillMaxHeight()) { waitingItems(snapshot, now) }
        Spacer(GlanceModifier.width(20.dp))
        LazyColumn(modifier = GlanceModifier.defaultWeight().fillMaxHeight()) { agentItems(snapshot, now) }
      }
      StateFootnote(snapshot, freshness)
    }
  }
}

/** In the scrolling sizes the list already shows the counts, so the footer only speaks up when the data can't be trusted. */
@Composable
private fun StateFootnote(snapshot: WidgetSnapshot, freshness: Freshness) {
  val unsure = unsureText(snapshot, freshness)
  if (snapshot.unreachable == null && !freshness.stale && unsure == null) return
  val text = footerText(snapshot, freshness, withReady = true) ?: return
  Column {
    Spacer(GlanceModifier.height(4.dp))
    Footnote(text, amber = text == unsure)
  }
}

/** The first question as a card, the rest as one-line rows. */
private fun LazyListScope.waitingItems(snapshot: WidgetSnapshot, now: Long) {
  val waiting = snapshot.waiting
  if (waiting.isEmpty()) return
  item {
    Box(modifier = GlanceModifier.fillMaxWidth().padding(bottom = 4.dp)) {
      QuestionCard(waiting[0], now, questionLines = 2)
    }
  }
  items(waiting.size - 1) { index -> QuestionRow(waiting[index + 1], now) }
}

/** "Working" and "Ready", each a label and its Panes. */
private fun LazyListScope.agentItems(snapshot: WidgetSnapshot, now: Long) {
  if (snapshot.working.isNotEmpty()) {
    item { SectionLabel("Working") }
    items(snapshot.working.size) { index -> AgentLine(snapshot.working[index], now) }
  }
  if (snapshot.ready.isNotEmpty()) {
    item { SectionLabel("Ready") }
    items(snapshot.ready.size) { index -> AgentLine(snapshot.ready[index], now) }
  }
}

@Composable
private fun AgentLine(row: PaneRow, now: Long) {
  PaneLine(row, now, GlanceModifier.fillMaxWidth().height(30.dp))
}

/**
 * The question that has waited longest: who asks and for how long, the question, and the "Open
 * to answer" pill. The whole card opens it in the app.
 */
@Composable
private fun QuestionCard(question: Question, now: Long, questionLines: Int) {
  Column(
    modifier = GlanceModifier
      .fillMaxWidth()
      .rounded(Ink.raised, 12.dp)
      .padding(horizontal = 11.dp, vertical = 7.dp)
      .opens(question.link, questionSpoken(question, now)),
  ) {
    Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
      Glyph(R.drawable.pw_glyph_needs, Palette.amber.solid)
      Spacer(GlanceModifier.width(6.dp))
      Text(
        question.from,
        modifier = GlanceModifier.defaultWeight(),
        style = type(Ink.muted, 13, FontWeight.Medium),
        maxLines = 1,
      )
      Spacer(GlanceModifier.width(6.dp))
      Text(WidgetTime.age(question.at, now), style = type(Ink.muted, 12), maxLines = 1)
    }
    Text(question.question, style = type(Ink.text, 15, FontWeight.Bold), maxLines = questionLines)
    Spacer(GlanceModifier.height(5.dp))
    Pill("Open to answer")
  }
}

/**
 * A further question on one line: diamond, who asks, the question in muted text, and "Open". Recent
 * Panes set to Pinned lists what waits outside the pins with it.
 */
@Composable
internal fun QuestionRow(question: Question, now: Long) {
  Box(modifier = GlanceModifier.fillMaxWidth().padding(bottom = 3.dp)) {
    Row(
      modifier = GlanceModifier
        .fillMaxWidth()
        .rounded(Ink.raised, 12.dp)
        .padding(horizontal = 10.dp, vertical = 6.dp)
        .opens(question.link, questionSpoken(question, now)),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Glyph(R.drawable.pw_glyph_needs, Palette.amber.solid)
      Spacer(GlanceModifier.width(8.dp))
      Text(question.from, style = type(Ink.text, 14, FontWeight.Medium), maxLines = 1)
      Spacer(GlanceModifier.width(8.dp))
      Text(
        question.question,
        modifier = GlanceModifier.defaultWeight(),
        style = type(Ink.muted, 13),
        maxLines = 1,
      )
      Spacer(GlanceModifier.width(8.dp))
      Pill("Open")
    }
  }
}

/** Before the first snapshot: the title and one card of grey bars. Opens the app. */
@Composable
private fun NeedsLoading(layout: WidgetLayout) {
  WidgetFrame(layout, Links.HOME, "Pane, Needs you. Loading. Opens Pane.") {
    Column(modifier = GlanceModifier.fillMaxSize()) {
      TitleMark("Needs you", link = null, spoken = "")
      Spacer(GlanceModifier.height(5.dp))
      Column(
        modifier = GlanceModifier
          .fillMaxWidth()
          .rounded(Ink.raised, 12.dp)
          .padding(horizontal = 11.dp, vertical = 9.dp),
      ) {
        Bone(GlanceModifier.width(72.dp).height(10.dp), Palette.wash)
        Spacer(GlanceModifier.height(7.dp))
        Bone(GlanceModifier.fillMaxWidth().height(12.dp), Palette.wash)
        Spacer(GlanceModifier.height(7.dp))
        Bone(GlanceModifier.width(96.dp).height(18.dp), Palette.wash)
      }
    }
  }
}
