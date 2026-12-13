package expo.modules.panewidgets

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.glance.ColorFilter
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.unit.ColorProvider

/** The fixed links the headers and counts open (the app reads them in features/links/links.ts). */
internal object Links {
  const val HOME = "pane://home"
  const val RECENT = "pane://recent"
  const val ALL = "pane://home?tile=all"
  const val NEEDS = "pane://home?tile=needs"
  const val WORKING = "pane://home?tile=working"
  const val PINNED = "pane://home?tile=pinned"
}

/** Which drawing of a widget fits the space the launcher gave it. */
internal enum class WidgetLayout {
  /** 2x2: one tap target. */
  Small,

  /** A narrow 4x2, as on a foldable's cover screen: the medium layout with shorter labels. */
  Cover,

  /** 4x2. */
  Medium,

  /** 4x4 and other tall sizes. */
  Large,

  /** An unfolded foldable or a tablet: two columns. */
  Wide,
}

/**
 * The sizes Glance draws each widget at. The launcher shows the largest one that fits the
 * widget's real size, and the drawing code is told that size, not the real one.
 */
internal object WidgetSizes {
  private val Small = DpSize(100.dp, 100.dp)
  private val Cover = DpSize(200.dp, 100.dp)
  private val Medium = DpSize(270.dp, 100.dp)
  private val Large = DpSize(200.dp, 250.dp)
  private val Tall = DpSize(200.dp, 340.dp)
  private val Wide = DpSize(500.dp, 200.dp)

  val all = setOf(Small, Cover, Medium, Large, Tall, Wide)

  fun layoutFor(size: DpSize): WidgetLayout = when {
    size.width >= Wide.width -> WidgetLayout.Wide
    size.height >= Large.height -> WidgetLayout.Large
    size.width >= Medium.width -> WidgetLayout.Medium
    size.width >= Cover.width -> WidgetLayout.Cover
    else -> WidgetLayout.Small
  }

  /** A large widget with room for the longest fixed layout (Status board's four machines). */
  fun isTall(size: DpSize): Boolean = size.height >= Tall.height
}

/**
 * What every Pane widget does to draw: read the snapshot file, keep the redraw timer running,
 * then draw [content] in this widget's appearance, and draw it again whenever a new frame is
 * published (see [WidgetStore]) or the person picks another appearance or, on Recent Panes, what
 * it shows (see [AppearanceStore], [RecentShowStore]).
 */
internal suspend fun GlanceAppWidget.provideSnapshotContent(
  context: Context,
  id: GlanceId,
  content: @Composable (snapshot: WidgetSnapshot, now: Long, layout: WidgetLayout) -> Unit,
) {
  WidgetStore.reload(context)
  WidgetRefreshWorker.sync(context)
  AppearanceStore.load(context)
  RecentShowStore.load(context)
  val widgetId = GlanceAppWidgetManager(context).getAppWidgetId(id)
  provideContent {
    val frame by WidgetStore.frame.collectAsState()
    val picks by AppearanceStore.picks.collectAsState()
    val shows by RecentShowStore.picks.collectAsState()
    CompositionLocalProvider(
      LocalAppearance provides (picks[widgetId] ?: AppearanceStore.default),
      LocalRecentShow provides (shows[widgetId] ?: RecentShowStore.default),
    ) {
      GlanceTheme {
        content(frame.snapshot, frame.now, WidgetSizes.layoutFor(LocalSize.current))
      }
    }
  }
}

/**
 * Makes a part of a widget open [link] in the app when tapped, and gives it the sentence a
 * screen reader says for it. The link is addressed to this app only.
 */
@Composable
internal fun GlanceModifier.opens(link: String, spoken: String): GlanceModifier {
  val context = LocalContext.current
  val intent = Intent(Intent.ACTION_VIEW, Uri.parse(link))
    .setPackage(context.packageName)
    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
  return this.clickable(actionStartActivity(intent)).semantics { contentDescription = spoken }
}

/**
 * A filled shape with round corners. Android 12 and later can round a view's corners; older
 * versions cannot, so there the shape is drawn square.
 */
internal fun GlanceModifier.rounded(color: ColorProvider, radius: Dp): GlanceModifier = rounded(Fill(color), radius)

internal fun GlanceModifier.rounded(fill: Fill, radius: Dp): GlanceModifier =
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) fill(fill).cornerRadius(radius) else fill(fill)

/**
 * The widget's own surface: the appearance's container colour, the system's widget corner radius and
 * the padding around the content. With [link] the whole widget is one tap target.
 */
@Composable
internal fun WidgetFrame(
  layout: WidgetLayout,
  link: String? = null,
  spoken: String = "",
  content: @Composable () -> Unit,
) {
  val surface = GlanceModifier.fillMaxSize().appWidgetBackground().fill(Ink.container)
  // Before Android 12 a widget can't round its own corners, and launchers there draw them square.
  val shaped = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
    surface.cornerRadius(android.R.dimen.system_app_widget_background_radius)
  } else {
    surface
  }
  val tappable = if (link != null) shaped.opens(link, spoken) else shaped
  Box(modifier = tappable.padding(if (layout == WidgetLayout.Small) 12.dp else 14.dp)) {
    content()
  }
}

@Composable
internal fun Logo(size: Dp = 16.dp) {
  Image(provider = ImageProvider(R.drawable.pw_logo), contentDescription = null, modifier = GlanceModifier.size(size))
}

/** A tinted glyph. It is decoration: the tap target around it carries the spoken words. */
@Composable
internal fun Glyph(drawable: Int, color: ColorProvider, size: Dp = 8.dp) {
  Image(
    provider = ImageProvider(drawable),
    contentDescription = null,
    modifier = GlanceModifier.size(size),
    colorFilter = ColorFilter.tint(color),
  )
}

/** The logo and the widget's title. With [link] they open it; without, the whole widget is the target. */
@Composable
internal fun TitleMark(title: String, link: String?, spoken: String) {
  val modifier = if (link != null) GlanceModifier.opens(link, spoken) else GlanceModifier
  Row(modifier = modifier, verticalAlignment = Alignment.CenterVertically) {
    Logo()
    Spacer(GlanceModifier.width(7.dp))
    Text(title, style = type(Ink.text, 16, FontWeight.Bold), maxLines = 1)
  }
}

/**
 * A widget's top line: logo and title, an optional amber chip, and the freshness label at the
 * right, which turns amber when the data is out of date.
 */
@Composable
internal fun WidgetHeader(
  title: String,
  link: String,
  spoken: String,
  freshness: Freshness?,
  chip: (@Composable () -> Unit)? = null,
) {
  Row(modifier = GlanceModifier.fillMaxWidth().height(22.dp), verticalAlignment = Alignment.CenterVertically) {
    TitleMark(title, link, spoken)
    if (chip != null) {
      Spacer(GlanceModifier.width(7.dp))
      chip()
    }
    Spacer(GlanceModifier.defaultWeight())
    if (freshness != null) {
      Spacer(GlanceModifier.width(6.dp))
      FreshnessLabel(freshness)
    }
  }
}

@Composable
internal fun FreshnessLabel(freshness: Freshness, prefix: String = "") {
  val color = if (freshness.stale) Palette.amber.solid else Ink.muted
  Text(prefix + freshness.text, style = type(color, 12), maxLines = 1)
}

/** The amber chip in a header: a diamond and a count ("2 need you", or just "2"). Opens Needs you. */
@Composable
internal fun NeedsChip(text: String, spoken: String) {
  Row(
    modifier = GlanceModifier
      .rounded(Palette.amber.alpha(0.16f), 100.dp)
      .padding(horizontal = 8.dp, vertical = 2.dp)
      .opens(Links.NEEDS, spoken),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Glyph(R.drawable.pw_glyph_needs, Palette.amber.solid, 7.dp)
    Spacer(GlanceModifier.width(4.dp))
    Text(text, style = type(Palette.amber.solid, 13, FontWeight.Bold), maxLines = 1)
  }
}

/** A quiet pill ("Open to answer", "Open"). It is not a button of its own: its card is the tap target. */
@Composable
internal fun Pill(text: String) {
  Box(modifier = GlanceModifier.rounded(Palette.wash, 100.dp).padding(horizontal = 12.dp, vertical = 3.dp)) {
    Text(text, style = type(Ink.text, 13, FontWeight.Medium), maxLines = 1)
  }
}

/** The label above a group of rows: "Pinned", "Working", "Last 2 hours". */
@Composable
internal fun SectionLabel(text: String) {
  Box(modifier = GlanceModifier.fillMaxWidth().padding(top = 4.dp, bottom = 3.dp)) {
    Text(text, style = type(Ink.muted, 12, FontWeight.Medium), maxLines = 1)
  }
}

/** The thin line between two plain rows. */
@Composable
internal fun Hairline() {
  Spacer(GlanceModifier.fillMaxWidth().height(1.dp).background(Palette.hairline))
}

/** A grey bar standing in for text while the first snapshot loads. */
@Composable
internal fun Bone(modifier: GlanceModifier, color: ColorProvider) {
  Bone(modifier, Fill(color))
}

@Composable
internal fun Bone(modifier: GlanceModifier, fill: Fill) {
  Spacer(modifier.rounded(fill, 4.dp))
}

/** The amber bar with the "can't reach" sentence. */
@Composable
internal fun NoteBar(note: String) {
  Box(
    modifier = GlanceModifier
      .fillMaxWidth()
      .rounded(Palette.amber.alpha(0.14f), 8.dp)
      .padding(horizontal = 10.dp, vertical = 5.dp),
  ) {
    Text(note, style = type(Palette.amber.solid, 13), maxLines = 1)
  }
}

/** A widget's last line of small print. */
@Composable
internal fun Footnote(text: String, amber: Boolean = false) {
  Text(text, style = type(if (amber) Palette.amber.solid else Ink.muted, 13), maxLines = 1)
}

/** Two centred lines for an empty widget: what is missing, and why. */
@Composable
internal fun CenteredMessage(modifier: GlanceModifier, title: String, body: String?) {
  Column(
    modifier = modifier,
    verticalAlignment = Alignment.CenterVertically,
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    Text(title, style = type(Ink.text, 14, FontWeight.Medium, TextAlign.Center), maxLines = 1)
    if (body != null) {
      Spacer(GlanceModifier.height(3.dp))
      Text(body, style = type(Ink.muted, 13, align = TextAlign.Center), maxLines = 2)
    }
  }
}

/**
 * A widget before any computer is paired: the logo, "Pair a computer", what this widget would
 * then show ([rest], which completes the sentence), and the "Open Pane" button. The whole widget
 * opens the app.
 */
@Composable
internal fun UnpairedWidget(layout: WidgetLayout, rest: String) {
  WidgetFrame(layout, Links.HOME, "Pane. Pair a computer $rest Opens Pane.") {
    Column(
      modifier = GlanceModifier.fillMaxSize(),
      verticalAlignment = Alignment.CenterVertically,
      horizontalAlignment = Alignment.CenterHorizontally,
    ) {
      Logo(if (layout == WidgetLayout.Small) 20.dp else 24.dp)
      Spacer(GlanceModifier.height(5.dp))
      Text("Pair a computer", style = type(Ink.text, 16, FontWeight.Bold, TextAlign.Center), maxLines = 1)
      // A 2x2 widget has no room for the sentence; a screen reader still gets it.
      if (layout != WidgetLayout.Small) {
        Text(rest, style = type(Ink.muted, 13, align = TextAlign.Center), maxLines = 2)
      }
      Spacer(GlanceModifier.height(7.dp))
      Box(modifier = GlanceModifier.rounded(Ink.button, 100.dp).padding(horizontal = 14.dp, vertical = 5.dp)) {
        Text("Open Pane", style = type(Ink.onButton, 13, FontWeight.Bold), maxLines = 1)
      }
    }
  }
}
