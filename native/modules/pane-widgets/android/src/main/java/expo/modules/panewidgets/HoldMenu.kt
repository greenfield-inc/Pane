package expo.modules.panewidgets

import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffColorFilter
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.annotation.DrawableRes
import java.security.MessageDigest
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/**
 * The hold menu on Pane's icon (launcher shortcuts). The app works out its items and puts them in
 * the widgets' snapshot as `menu` (native/src/features/widgets/holdMenu.ts); this hands them to the
 * launcher as dynamic shortcuts. Each one opens its `pane://` link, which the app reads like any
 * other link, whether Pane was closed or in the background. A shortcut's id is its link, so one
 * dragged to the home screen keeps opening the same place after the menu moves on.
 *
 * Android limits how often an app in the background may rewrite its shortcuts, so a list that has
 * not changed is not written again.
 */
internal object HoldMenu {
  private const val TAG = "PaneHoldMenu"
  private const val PREFS = "pane-widgets-hold-menu"
  private const val LAST = "last"
  private const val ITEMS = 4

  /** Updates the shortcuts from the snapshot's text. Anything unreadable leaves them as they are. */
  fun apply(context: Context, json: String) {
    // Adaptive icons need Android 8; Pane's shortcuts start there.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val root = try {
      JSONObject(json)
    } catch (e: JSONException) {
      return
    }
    if (root.optInt("version", 0) != 1) return
    val menu = root.optJSONArray("menu") ?: return
    val manager = context.getSystemService(ShortcutManager::class.java) ?: return
    val night = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    try {
      // First, so a shortcut turned off earlier is back on before the menu may list it again.
      retire(manager, root)
      write(context, manager, menu, night)
    } catch (e: RuntimeException) {
      // The launcher refused (rate limit, a locked user): the next snapshot tries again.
      Log.w(TAG, "The hold menu was not updated (${e.javaClass.simpleName}). It keeps its last items.")
    }
  }

  private fun write(context: Context, manager: ShortcutManager, menu: JSONArray, night: Boolean) {
    val signature = signature(menu, night)
    val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    if (prefs.getString(LAST, null) == signature) return
    if (manager.isRateLimitingActive) return
    val limit = minOf(ITEMS, manager.maxShortcutCountPerActivity)
    val shortcuts = (0 until menu.length())
      .mapNotNull { menu.optJSONObject(it) }
      .mapNotNull { shortcut(context, it, night) }
      .distinctBy { it.first }
      .take(limit)
      .mapIndexed { rank, (_, builder) -> builder.setRank(rank).build() }
    if (manager.setDynamicShortcuts(shortcuts)) prefs.edit().putString(LAST, signature).apply()
  }

  /**
   * What the launcher draws, as a hash: each item's link, label, icon and status, and the theme the
   * icons follow. A change Android doesn't draw (an iPhone subtitle) spends none of its rewrite
   * limit, and the kept value holds no question or name (the preferences are backed up).
   */
  private fun signature(menu: JSONArray, night: Boolean): String {
    val drawn = (0 until menu.length()).mapNotNull { menu.optJSONObject(it) }
      .joinToString("\n") { item -> listOf("link", "label", "icon", "status").joinToString("\t") { item.opt(it)?.toString() ?: "" } }
    val digest = MessageDigest.getInstance("SHA-256").digest("$night\n$drawn".toByteArray(Charsets.UTF_8))
    return digest.joinToString("") { "%02x".format(it) }
  }

  /** One item as its id (its link) and the shortcut being built. */
  private fun shortcut(context: Context, item: JSONObject, night: Boolean): Pair<String, ShortcutInfo.Builder>? {
    val link = (item.opt("link") as? String)?.takeIf { it.startsWith("pane://") } ?: return null
    val label = (item.opt("label") as? String)?.takeIf { it.isNotBlank() } ?: return null
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(context.packageName)
    val builder = ShortcutInfo.Builder(context, link)
      .setShortLabel(label)
      .setLongLabel(label)
      .setIcon(icon(context, glyph(item.opt("icon") as? String), tint(item.opt("status") as? String, night), night))
      .setIntent(intent)
    return link to builder
  }

  @DrawableRes
  private fun glyph(icon: String?): Int = when (icon) {
    "counts" -> R.drawable.pw_menu_counts
    "offline" -> R.drawable.pw_menu_offline
    "approval" -> R.drawable.pw_menu_approval
    "terminal" -> R.drawable.pw_menu_terminal
    "pane" -> R.drawable.pw_menu_pane
    "pin" -> R.drawable.pw_menu_pin
    "new" -> R.drawable.pw_menu_new
    "pair" -> R.drawable.pw_menu_pair
    else -> R.drawable.pw_menu_counts
  }

  /** The status colours the widgets draw a row's glyph in (WidgetPalette.kt), or plain text for none. */
  private fun tint(status: String?, night: Boolean): Int = when (status) {
    "working" -> if (night) 0xFF58A6FF.toInt() else 0xFF2563EB.toInt()
    "needs" -> if (night) 0xFFD29922.toInt() else 0xFF9A6700.toInt()
    "ready" -> if (night) 0xFF3FB950.toInt() else 0xFF1A7F37.toInt()
    "idle" -> if (night) 0xFF8B949E.toInt() else 0xFF6B7280.toInt()
    else -> if (night) 0xFFE6EDF3.toInt() else 0xFF1F2328.toInt()
  }

  /**
   * An adaptive icon: the glyph in its colour on a plain surface, inside the circle every launcher
   * keeps (the middle 72 of 108 dp).
   */
  private fun icon(context: Context, @DrawableRes glyph: Int, color: Int, night: Boolean): Icon {
    val size = (108 * context.resources.displayMetrics.density).toInt().coerceAtLeast(108)
    val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    canvas.drawColor(if (night) 0xFF22272E.toInt() else 0xFFF6F8FA.toInt())
    val drawable = context.getDrawable(glyph)?.mutate()
    if (drawable != null) {
      val inset = size * 30 / 108
      drawable.setBounds(inset, inset, size - inset, size - inset)
      drawable.colorFilter = PorterDuffColorFilter(color, PorterDuff.Mode.SRC_IN)
      drawable.draw(canvas)
    }
    return Icon.createWithAdaptiveBitmap(bitmap)
  }

  /**
   * A shortcut dragged to the home screen outlives the menu. Once its computer is no longer saved
   * on this phone it is turned off, so it can't open a Pane there; it comes back if the computer
   * is paired again.
   */
  private fun retire(manager: ShortcutManager, root: JSONObject) {
    val state = root.opt("state") as? String
    if (state != "ready" && state != "unpaired") return
    val machines = root.optJSONArray("machines")
    val saved = (0 until (machines?.length() ?: 0)).mapNotNull { machines?.optJSONObject(it)?.opt("key") as? String }.toSet()
    val (gone, kept) = manager.pinnedShortcuts.filter { hostOf(it.id) != null }.partition { hostOf(it.id) !in saved }
    val off = gone.filter { it.isEnabled }.map { it.id }
    if (off.isNotEmpty()) manager.disableShortcuts(off, "Its computer was removed from Pane.")
    val on = kept.filter { !it.isEnabled }.map { it.id }
    if (on.isNotEmpty()) manager.enableShortcuts(on)
  }

  /** The computer a link names (`host=`), or null for links that name none (Home, Pair). */
  private fun hostOf(link: String): String? = Uri.parse(link).getQueryParameter("host")
}
