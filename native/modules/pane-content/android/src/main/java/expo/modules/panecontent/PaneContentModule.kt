package expo.modules.panecontent

import android.content.Intent
import android.net.Uri
import androidx.core.content.IntentCompat
import androidx.core.view.WindowCompat
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Content from outside the app for JavaScript. `PaneContentReceiverView` wraps
 * a composer and reports the images and files dropped or pasted into it. A
 * share from another app (Android's Send) raises `onShare`; `takeShared` then
 * hands over its text and copies of its files, once. Two small switches for
 * Android's own chrome live here too: the shade of the 3-button navigation
 * bar's buttons, and whether the system or the app answers Back.
 */
class PaneContentModule : Module() {
  /** A share that arrived while the app was running, until JavaScript takes it. */
  private var arrived: Intent? = null

  override fun definition() = ModuleDefinition {
    Name("PaneContent")

    Events("onShare")

    Constant("available") { true }

    OnCreate {
      appContext.reactContext?.let { ReceivedFiles.sweep(it) }
    }

    OnNewIntent { intent ->
      if (isShare(intent)) {
        arrived = intent
        sendEvent("onShare", emptyMap<String, Any>())
      }
    }

    AsyncFunction("takeShared") { promise: Promise ->
      val intent = arrived ?: launchShare()
      arrived = null
      val context = appContext.reactContext
      if (intent == null || context == null) {
        promise.resolve(null)
        return@AsyncFunction
      }
      intent.putExtra(TAKEN, true)
      val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty()
      ReceivedFiles.copy(context, streams(intent)) { files, error ->
        val shared = HashMap<String, Any>()
        shared["text"] = text
        shared["files"] = files
        if (error != null) shared["error"] = error
        promise.resolve(shared)
      }
    }

    // Dark buttons over a light app, light buttons over a dark one. The theme's resource sets this at start;
    // JavaScript sets it again when the theme changes while the app is open.
    AsyncFunction("setNavigationButtonsDark") { dark: Boolean ->
      val window = appContext.currentActivity?.window ?: return@AsyncFunction
      WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightNavigationBars = dark
    }.runOnQueue(Queues.MAIN)

    // True while Back would leave the app (the first screen, nothing of the app's own to close): Android then
    // answers the gesture itself and shows the home screen behind the app as the finger moves. React Native
    // keeps one callback that always takes Back, which hides that preview, so it is switched off for that time
    // only. Answers whether the switch was reached; when it was not, Back works as it did.
    AsyncFunction("setBackLeavesApp") { leaves: Boolean ->
      enableBackCallback(!leaves)
    }.runOnQueue(Queues.MAIN)

    View(PaneContentReceiverView::class) {
      Events("onReceive", "onDragActive")

      Prop("mimeTypes") { view: PaneContentReceiverView, value: List<String> ->
        view.mimeTypes = value.toTypedArray()
      }

      Prop("receiving") { view: PaneContentReceiverView, value: Boolean ->
        view.receiving = value
      }
    }
  }

  /** The share that started the app, unless it was taken already or Android replayed it from Recents. */
  private fun launchShare(): Intent? {
    val intent = appContext.currentActivity?.intent ?: return null
    if (!isShare(intent) || intent.getBooleanExtra(TAKEN, false)) return null
    if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return null
    return intent
  }

  /**
   * Switches React Native's own Back callback (`ReactActivity.mBackPressedCallback`) on or off. It is private
   * there, so it is reached by name: false when a later React Native has renamed or dropped it.
   */
  private fun enableBackCallback(enabled: Boolean): Boolean {
    val activity = appContext.currentActivity ?: return false
    var type: Class<*>? = activity.javaClass
    while (type != null) {
      try {
        val field = type.getDeclaredField("mBackPressedCallback")
        field.isAccessible = true
        val callback = field.get(activity) ?: return false
        callback.javaClass.getMethod("setEnabled", Boolean::class.javaPrimitiveType).invoke(callback, enabled)
        return true
      } catch (_: NoSuchFieldException) {
        type = type.superclass
      } catch (_: ReflectiveOperationException) {
        return false
      }
    }
    return false
  }

  private fun isShare(intent: Intent?): Boolean =
    intent?.action == Intent.ACTION_SEND || intent?.action == Intent.ACTION_SEND_MULTIPLE

  private fun streams(intent: Intent): List<Uri> =
    if (intent.action == Intent.ACTION_SEND_MULTIPLE) {
      IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
    } else {
      listOfNotNull(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
    }

  private companion object {
    const val TAKEN = "expo.modules.panecontent.TAKEN"
  }
}
