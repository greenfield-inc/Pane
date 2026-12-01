package expo.modules.panewidgets

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceTheme
import androidx.glance.text.FontWeight
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider

/** A colour with a light-theme and a dark-theme value; Android picks by the phone's theme. */
internal fun dayNight(day: Color, night: Color): ColorProvider =
  androidx.glance.color.ColorProvider(day = day, night = night)

/**
 * One of Pane's own colours. Glance has no opacity setting, so a lighter version of a colour is
 * made by lowering the alpha of the colour itself.
 */
internal class Tone(private val day: Color, private val night: Color) {
  val solid: ColorProvider = dayNight(day, night)

  fun alpha(alpha: Float): ColorProvider = dayNight(day.copy(alpha = alpha), night.copy(alpha = alpha))
}

/**
 * Colours that are Pane's own in every theme. A status colour always means the same state, so
 * these never follow the wallpaper the way the surfaces and text do (see [Ink]).
 */
internal object Palette {
  /** How strongly a faded row or an out-of-date number is drawn. */
  const val FADE = 0.45f

  val working = Tone(day = Color(0xFF2563EB), night = Color(0xFF58A6FF))
  val amber = Tone(day = Color(0xFF9A6700), night = Color(0xFFD29922))
  val ready = Tone(day = Color(0xFF1A7F37), night = Color(0xFF3FB950))
  val neutral = Tone(day = Color(0xFF6B7280), night = Color(0xFF6E7681))
  val allPanes = Tone(day = Color(0xFFA855F7), night = Color(0xFFC084FC))

  /**
   * Stand-ins for the text colour where it has to be see-through. The theme's own text colour
   * can't have its alpha changed, so faded text, the thin line between rows and the light wash
   * behind a pill use a fixed near-black (light theme) and near-white (dark theme) instead.
   */
  private val text = Tone(day = Color(0xFF1F2328), night = Color(0xFFE6EDF3))
  val fadedText: ColorProvider = text.alpha(FADE)
  val hairline: ColorProvider = text.alpha(0.11f)
  val wash: ColorProvider = text.alpha(0.10f)

  /** A machine's colour from the two hex strings in the snapshot; neutral when one is not a colour. */
  fun machine(color: MachineColor): ColorProvider = dayNight(parse(color.light), parse(color.dark))

  private fun parse(hex: String): Color =
    try {
      Color(android.graphics.Color.parseColor(hex))
    } catch (e: IllegalArgumentException) {
      Color(0xFF6B7280)
    }
}

/**
 * Surfaces, text and the button follow Material You through Glance's theme: on Android 12 and
 * later they take the wallpaper's colours, before that Glance's fixed ones.
 */
internal object Ink {
  val text: ColorProvider
    @Composable get() = GlanceTheme.colors.onSurface
  val muted: ColorProvider
    @Composable get() = GlanceTheme.colors.onSurfaceVariant
  val container: ColorProvider
    @Composable get() = GlanceTheme.colors.widgetBackground
  val raised: ColorProvider
    @Composable get() = GlanceTheme.colors.secondaryContainer
  val button: ColorProvider
    @Composable get() = GlanceTheme.colors.primary
  val onButton: ColorProvider
    @Composable get() = GlanceTheme.colors.onPrimary
}

/**
 * The app's type scale: title 16, a row's name 14, detail and footnote 13, small labels 12.
 * Glance has three weights (normal, medium, bold), so the design's semibold draws as bold.
 */
internal fun type(
  color: ColorProvider,
  size: Int,
  weight: FontWeight = FontWeight.Normal,
  align: TextAlign? = null,
): TextStyle = TextStyle(color = color, fontSize = size.sp, fontWeight = weight, textAlign = align)
