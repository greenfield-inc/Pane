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
 * long-presses a Pane widget and picks its edit button (Android 12 and later). Adding a widget
 * does not open it, because the setting is optional and starts as System; launchers before
 * Android 12 don't know "optional" and open it once as the widget is added.
 */
class WidgetAppearanceActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val widgetId = intent?.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
      ?: AppWidgetManager.INVALID_APPWIDGET_ID
    val answer = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId)
    if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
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
    AlertDialog.Builder(this, theme)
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
