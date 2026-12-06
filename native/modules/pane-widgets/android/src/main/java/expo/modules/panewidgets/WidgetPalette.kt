package expo.modules.panewidgets

import android.os.Build
import androidx.annotation.ColorRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceModifier
import androidx.glance.GlanceTheme
import androidx.glance.background
import androidx.glance.text.FontWeight
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider

/**
 * A colour with a light and a dark value. A System widget takes the one for the phone's theme; a
 * Light or Dark widget always takes its own (see [Appearance]).
 */
@Composable
internal fun themed(day: Color, night: Color): ColorProvider = when (LocalAppearance.current) {
  Appearance.System -> androidx.glance.color.ColorProvider(day = day, night = night)
  Appearance.Light -> ColorProvider(day)
  Appearance.Dark -> ColorProvider(night)
}

/**
 * One of Pane's own colours. Glance has no opacity setting, so a lighter version of a colour is
 * made by lowering the alpha of the colour itself.
 */
internal class Tone(private val day: Color, private val night: Color) {
  private var systemDay = day
  private var systemNight = night

  /**
   * A stronger pair for a System widget. Its surface lets the wallpaper through, so a colour
   * that reads on Pane's solid white can fall under 4.5:1 there (a light surface over a dark
   * wallpaper turns grey); these keep text in the colour readable over any wallpaper.
   */
  constructor(day: Color, night: Color, systemDay: Color, systemNight: Color) : this(day, night) {
    this.systemDay = systemDay
    this.systemNight = systemNight
  }

  val solid: ColorProvider
    @Composable get() = alpha(1f)

  @Composable
  fun alpha(alpha: Float): ColorProvider = when (LocalAppearance.current) {
    Appearance.System -> androidx.glance.color.ColorProvider(day = systemDay.copy(alpha = alpha), night = systemNight.copy(alpha = alpha))
    Appearance.Light -> ColorProvider(day.copy(alpha = alpha))
    Appearance.Dark -> ColorProvider(night.copy(alpha = alpha))
  }
}

/**
 * What a surface is filled with: a colour, or a colour resource. On Android 12 and later the
 * see-through System surfaces are resources (res/color/pw_system_*.xml), because only a resource
 * can put an alpha on a Material You colour and still follow the phone's theme and wallpaper by
 * itself. Before Android 12 they are plain colours (see [Ink]).
 */
internal class Fill private constructor(val color: ColorProvider?, @ColorRes val resource: Int) {
  constructor(color: ColorProvider) : this(color, 0)
  constructor(@ColorRes resource: Int) : this(null, resource)
}

internal fun GlanceModifier.fill(fill: Fill): GlanceModifier =
  if (fill.color != null) background(fill.color) else background(fill.resource)

/**
 * Colours that are Pane's own in every appearance. A status colour always means the same state,
 * so these never follow the wallpaper the way a System widget's surfaces and text do (see [Ink]).
 */
internal object Palette {
  /** How strongly a faded row or an out-of-date number is drawn. */
  const val FADE = 0.45f

  val working = Tone(day = Color(0xFF2563EB), night = Color(0xFF58A6FF), systemDay = Color(0xFF0842A0), systemNight = Color(0xFFB9D3FC))
  val amber = Tone(day = Color(0xFF9A6700), night = Color(0xFFD29922), systemDay = Color(0xFF5F3F00), systemNight = Color(0xFFF0C355))
  val ready = Tone(day = Color(0xFF1A7F37), night = Color(0xFF3FB950), systemDay = Color(0xFF0D5221), systemNight = Color(0xFF6FE083))
  val neutral = Tone(day = Color(0xFF6B7280), night = Color(0xFF6E7681))
  val allPanes = Tone(day = Color(0xFFA855F7), night = Color(0xFFC084FC))

  /**
   * Stand-ins for the text colour where it has to be see-through. The theme's own text colour
   * can't have its alpha changed, so faded text, the thin line between rows and the light wash
   * behind a pill use a fixed near-black (light theme) and near-white (dark theme) instead.
   */
  private val text = Tone(day = Color(0xFF1F2328), night = Color(0xFFE6EDF3))
  val fadedText: ColorProvider
    @Composable get() = text.alpha(FADE)
  val hairline: ColorProvider
    @Composable get() = text.alpha(0.11f)
  val wash: ColorProvider
    @Composable get() = text.alpha(0.10f)

  /** A machine's colour from the two hex strings in the snapshot; neutral when one is not a colour. */
  @Composable
  fun machine(color: MachineColor): ColorProvider = themed(parse(color.light), parse(color.dark))

  private fun parse(hex: String): Color =
    try {
      Color(android.graphics.Color.parseColor(hex))
    } catch (e: IllegalArgumentException) {
      Color(0xFF6B7280)
    }
}

/**
 * Surfaces, text and the button. In a System widget they follow Material You through Glance's
 * theme: on Android 12 and later they take the wallpaper's colours, before that Glance's fixed
 * ones, and the surfaces are see-through. A Light or Dark widget uses Pane's own colours, the
 * ones the iPhone widgets use, on a solid surface.
 *
 * Before Android 12 a System surface is Glance's fixed colour with the alpha set here, not the
 * colour resource: there Glance sets a resource as the view's background drawable, and Android 9
 * and older cannot load a colour selector as a drawable, so the widget would not draw at all.
 * There are no wallpaper colours before Android 12, so nothing is lost. The values are Glance's
 * `glance_colorWidgetBackground` and `glance_colorSecondaryContainer` (glance-appwidget 1.1.1).
 */
internal object Ink {
  val text: ColorProvider
    @Composable get() = own(GlanceTheme.colors.onSurface, Color(0xFF1F2328), Color(0xFFE6EDF3))
  val muted: ColorProvider
    @Composable get() = own(GlanceTheme.colors.onSurfaceVariant, Color(0xFF6B7280), Color(0xFF7D8590))
  val container: Fill
    @Composable get() = surface(R.color.pw_system_surface, SYSTEM_SURFACE, Color(0xFFFFFFFF), Color(0xFF0D1117))

  /** The container's colour with nothing showing through: for a shape that must hide what is under it. */
  val containerSolid: ColorProvider
    @Composable get() = own(GlanceTheme.colors.widgetBackground, Color(0xFFFFFFFF), Color(0xFF0D1117))
  val raised: Fill
    @Composable get() = surface(R.color.pw_system_raised, SYSTEM_RAISED, Color(0xFFF6F8FA), Color(0xFF161B22))
  val button: ColorProvider
    @Composable get() = own(GlanceTheme.colors.primary, Color(0xFF2563EB), Color(0xFF1F6FEB))
  val onButton: ColorProvider
    @Composable get() = own(GlanceTheme.colors.onPrimary, Color.White, Color.White)

  @Composable
  private fun own(system: ColorProvider, light: Color, dark: Color): ColorProvider = when (LocalAppearance.current) {
    Appearance.System -> system
    Appearance.Light -> ColorProvider(light)
    Appearance.Dark -> ColorProvider(dark)
  }

  /** The System surfaces before Android 12, with the alphas of res/color/pw_system_*.xml. */
  private val SYSTEM_SURFACE = androidx.glance.color.ColorProvider(day = Color(0xE6E0F3FF), night = Color(0xE620333D))
  private val SYSTEM_RAISED = androidx.glance.color.ColorProvider(day = Color(0x99E8DEF8), night = Color(0x994A4458))

  @Composable
  private fun surface(@ColorRes system: Int, systemBefore12: ColorProvider, light: Color, dark: Color): Fill = when (LocalAppearance.current) {
    Appearance.System -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) Fill(system) else Fill(systemBefore12)
    Appearance.Light -> Fill(ColorProvider(light))
    Appearance.Dark -> Fill(ColorProvider(dark))
  }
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
