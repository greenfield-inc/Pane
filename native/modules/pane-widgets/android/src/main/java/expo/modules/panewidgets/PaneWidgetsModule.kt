package expo.modules.panewidgets

import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * The home-screen widgets' one door from JavaScript: `setSnapshot(json)` saves the status
 * snapshot the app built (src/features/widgets/widgetSnapshot.ts) where the widgets read it,
 * redraws Recent Panes, Needs you and Status board, and keeps their 15-minute redraw timer
 * running while any of them is on the home screen. `hasWidgets()` tells the app whether any is
 * placed. The snapshot's `menu` also becomes the hold menu on Pane's icon (HoldMenu.kt).
 */
class PaneWidgetsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PaneWidgets")

    AsyncFunction("setSnapshot") Coroutine { json: String ->
      val context = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()
      WidgetStore.write(context, json)
      WidgetStore.redrawAll(context)
      WidgetRefreshWorker.sync(context)
      HoldMenu.apply(context, json)
    }

    // A shortcut opens its link as an intent, which the app reads itself, so Android never has a
    // tap to hand over. Present so the app knows this build draws the hold menu.
    Events("onMenuLink")

    AsyncFunction("takeMenuLink") { -> null as String? }

    AsyncFunction("hasWidgets") Coroutine { ->
      val context = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()
      WidgetRefreshWorker.anyPlaced(context)
    }
  }
}
