package expo.modules.panewidgets

import android.app.Activity
import android.app.AlertDialog
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.util.TypedValue
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.TextView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/**
 * A widget's settings: its Appearance, and on Recent Panes also what it shows ([RecentShow]). The launcher opens this when the person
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

    val appearanceLabels = listOf(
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
    val builder = AlertDialog.Builder(this, theme).setOnDismissListener { finish() }
    dialog = if (provider?.className == RecentPanesWidgetReceiver::class.java.name) {
      // Recent Panes: two questions in one dialog, each pick redrawing the widget at once.
      val showLabels = listOf(getString(R.string.pw_show_pinned_and_recent), getString(R.string.pw_show_pinned))
      val form = LinearLayout(builder.context).apply { orientation = LinearLayout.VERTICAL }
      form.addChoices(getString(R.string.pw_appearance_title), appearanceLabels, Appearance.entries, AppearanceStore, widgetId)
      form.addChoices(getString(R.string.pw_show_title), showLabels, RecentShow.entries, RecentShowStore, widgetId)
      builder
        .setView(ScrollView(builder.context).apply { addView(form) })
        .setPositiveButton(R.string.pw_settings_done, null)
        .show()
    } else {
      val choices = Appearance.entries
      builder
        .setTitle(R.string.pw_appearance_title)
        .setSingleChoiceItems(appearanceLabels.toTypedArray(), choices.indexOf(AppearanceStore.of(this, widgetId))) { dialog, index ->
          AppearanceStore.save(this, widgetId, choices[index])
          redraw()
          dialog.dismiss()
        }
        .show()
    }
  }

  private fun redraw() {
    val app = applicationContext
    CoroutineScope(Dispatchers.Default).launch { WidgetStore.redrawAll(app) }
  }

  /** A heading and one radio button per choice, the widget's current pick checked. A tap saves it. */
  private fun <T : WidgetChoice> LinearLayout.addChoices(
    heading: String,
    labels: List<String>,
    choices: List<T>,
    store: WidgetPicks<T>,
    widgetId: Int,
  ) {
    val side = dp(24)
    addView(
      TextView(context).apply {
        text = heading
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
        setPadding(side, dp(20), side, dp(4))
      },
    )
    val group = RadioGroup(context).apply { setPadding(dp(16), 0, side, 0) }
    val current = store.of(this@WidgetAppearanceActivity, widgetId)
    choices.forEachIndexed { index, choice ->
      val button = RadioButton(context).apply {
        id = ViewGroup.generateViewId()
        text = labels[index]
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        minHeight = dp(48)
      }
      group.addView(button)
      if (choice == current) group.check(button.id)
      button.setOnClickListener {
        store.save(this@WidgetAppearanceActivity, widgetId, choice)
        redraw()
      }
    }
    addView(group)
  }

  private fun dp(value: Int): Int =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), resources.displayMetrics).toInt()
}
