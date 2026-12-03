package expo.modules.panewidgets

import android.app.Activity
import android.app.AlertDialog
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/**
 * A widget's settings: one question, its Appearance. The launcher opens this when the person
 * long-presses a Pane widget and picks its edit button (Android 9 and later). On Android 12 and
 * later adding a widget does not open it, because the setting is optional and starts as System;
 * launchers before Android 12 don't know "optional" and open it as the widget is added, which on
 * Android 7 and 8 is the only time.
 */
class WidgetAppearanceActivity : Activity() {
  private var dialog: AlertDialog? = null

  companion object {
    /**
     * Whether the settings may open for this id: only when it names a widget whose provider is
     * this app. `providerPackage` is null when the system reports no widget for the id.
     */
    fun isOwnWidget(widgetId: Int, providerPackage: String?, ownPackage: String): Boolean =
      widgetId != AppWidgetManager.INVALID_APPWIDGET_ID && providerPackage != null && providerPackage == ownPackage
  }

  override fun onDestroy() {
    // A rotation or a theme change rebuilds the activity: the old dialog goes with it.
    dialog?.setOnDismissListener(null)
    dialog?.dismiss()
    dialog = null
    super.onDestroy()
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val widgetId = intent?.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
      ?: AppWidgetManager.INVALID_APPWIDGET_ID
    val answer = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId)
    // The launcher must be able to start this, so any app can, with any id. It goes on only for
    // an id the system says is one of Pane's own widgets. Android answers `getAppWidgetInfo`
    // only for the widgets of the app that asks, so another app's widget, like an id that names
    // no widget, comes back as null: a check that looked for a foreign provider could never
    // find one. A launcher binds the id to Pane's provider before it opens this, as a widget is
    // added too, so a real request always has one.
    val provider = AppWidgetManager.getInstance(this).getAppWidgetInfo(widgetId)?.provider
    if (!isOwnWidget(widgetId, provider?.packageName, packageName)) {
      setResult(RESULT_CANCELED, answer)
      finish()
      return
    }
    // Leaving without a pick keeps the widget as it is. Where this opens as a widget is added,
    // OK is what lets the launcher place it, so the answer is OK either way.
    setResult(RESULT_OK, answer)

    val choices = Appearance.entries
    val labels = arrayOf(
      getString(R.string.pw_appearance_system),
      getString(R.string.pw_appearance_light),
      getString(R.string.pw_appearance_dark),
    )
    // The phone's own dialog, light or dark with the phone's theme.
    val night = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    val theme = if (night) {
      android.R.style.Theme_DeviceDefault_Dialog_Alert
    } else {
      android.R.style.Theme_DeviceDefault_Light_Dialog_Alert
    }
    dialog = AlertDialog.Builder(this, theme)
      .setTitle(R.string.pw_appearance_title)
      .setSingleChoiceItems(labels, choices.indexOf(AppearanceStore.of(this, widgetId))) { dialog, index ->
        AppearanceStore.save(this, widgetId, choices[index])
        val app = applicationContext
        CoroutineScope(Dispatchers.Default).launch { WidgetStore.redrawAll(app) }
        dialog.dismiss()
      }
      .setOnDismissListener { finish() }
      .show()
  }
}
