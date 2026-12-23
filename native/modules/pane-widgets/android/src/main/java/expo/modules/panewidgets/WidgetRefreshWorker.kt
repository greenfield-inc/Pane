package expo.modules.panewidgets

import android.content.Context
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * Redraws the widgets every 15 minutes (the shortest period Android allows), so "3 min ago"
 * keeps counting and a label turns amber once the data is an hour old. It only draws again from
 * the saved file: no network, nothing else.
 */
internal class WidgetRefreshWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
  override suspend fun doWork(): Result {
    WidgetStore.redrawAll(applicationContext)
    // Stops the timer once the last widget has been removed from the home screen.
    sync(applicationContext)
    return Result.success()
  }

  companion object {
    private const val WORK_NAME = "pane-widgets-refresh"

    /** Whether any Pane widget is on the home screen. */
    suspend fun anyPlaced(context: Context): Boolean {
      val manager = GlanceAppWidgetManager(context)
      return manager.getGlanceIds(RecentPanesWidget::class.java).isNotEmpty() ||
        manager.getGlanceIds(NeedsYouWidget::class.java).isNotEmpty() ||
        manager.getGlanceIds(StatusBoardWidget::class.java).isNotEmpty()
    }

    /**
     * Keeps the 15-minute timer running while any Pane widget is on the home screen, and stops
     * it when none is, so a phone without the widgets is never woken for them. Safe to call
     * often: an existing timer is kept as it is.
     */
    suspend fun sync(context: Context) {
      val work = WorkManager.getInstance(context)
      if (anyPlaced(context)) {
        val request = PeriodicWorkRequestBuilder<WidgetRefreshWorker>(15, TimeUnit.MINUTES).build()
        work.enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, request)
      } else {
        work.cancelUniqueWork(WORK_NAME)
      }
    }
  }
}
