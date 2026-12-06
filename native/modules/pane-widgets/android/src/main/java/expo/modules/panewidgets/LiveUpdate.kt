package expo.modules.panewidgets

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.text.format.DateFormat
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.io.File
import java.io.IOException
import java.util.Date
import java.util.concurrent.TimeUnit
import org.json.JSONException
import org.json.JSONObject

/**
 * The Live Update: one ongoing notification with the Session at a glance (the live-activity plan's
 * package L2). The app works out what it says (native/src/features/liveBoard/liveBoard.ts, the
 * `android` words) and when it goes up and down (liveBoardRules.ts); this only draws it.
 *
 * It asks Android 16 to promote it to a Live Update, with a status-bar chip and a bar split by the
 * counts. Where Android does not promote it (older Android, the person's switch off, or the system's
 * own judgement) it stays an ordinary silent ongoing notification with the same words (S-11). It
 * makes no sound: the question's own alert does that, on its own channel (S-9).
 *
 * It is private: where the person has Android hide sensitive content on a locked phone, only its
 * public version shows there (counts, no Pane name, question or button). With Android's default,
 * which shows all content, the Lock Screen shows the board as it shows the question's own alert:
 * an app can't override that setting (a channel's Lock Screen visibility is the person's to set).
 * Decision D-39 accepts this: the phone's own sensitive-content setting governs.
 * It takes itself down at the board's `removeAt` and redraws as "No update since 9:40" at its
 * `staleAt`, with Pane not running to do either.
 */
internal object LiveUpdate {
  private const val TAG = "PaneLiveUpdate"
  const val CHANNEL = "pane-live-progress"
  private const val ID = 0x5041_4E45 // "PANE": one id, so there is never a second board.
  private const val DIRECTORY = "pane-widgets"
  private const val FILE = "live-board.json"
  private const val PREFS = "pane-widgets-live-update"
  private const val ENDED = "ended"
  private const val STALE_WORK = "pane-live-update-stale"
  const val DISMISSED = "expo.modules.panewidgets.LIVE_UPDATE_DISMISSED"
  private const val EXTRA_REMOVE_AT = "removeAt"
  /** `Notification.EXTRA_REQUEST_PROMOTED_ONGOING`: set as an extra, so builds compiled before its setter still ask. */
  private const val REQUEST_PROMOTED = "android.requestPromotedOngoing"

  /** A board needs channels (Android 8). Older phones keep their alerts and widgets and get no board. */
  val supported: Boolean get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O

  /** Puts the board up or redraws it, and remembers it for the redraw at `staleAt`. */
  fun show(context: Context, json: String) {
    if (!supported) return
    val board = Board.parse(json) ?: throw IllegalArgumentException("The board's content was not readable (version or fields), so the Live Update was left as it was.")
    save(context, json)
    // A board drawn now is not one the person swiped away.
    prefs(context).edit().remove(ENDED).apply()
    draw(context, board)
    scheduleStale(context, board)
  }

  /** Takes the board down and forgets it. */
  fun end(context: Context) {
    manager(context)?.cancel(ID)
    WorkManager.getInstance(context).cancelUniqueWork(STALE_WORK)
    File(File(context.noBackupFilesDir, DIRECTORY), FILE).delete()
  }

  /**
   * How the board went since last asked, once: `dismissed` (swiped away) or `system` (it timed out,
   * or it went with no delete intent: a reboot, a force stop, the channel turned off and on). A
   * board saved but not on screen while the phone can show one is that last case, so the app
   * starts a fresh one instead of trusting what it last sent.
   */
  fun takeEnded(context: Context): String? {
    val prefs = prefs(context)
    val ended = prefs.getString(ENDED, null)
    if (ended != null) {
      prefs.edit().remove(ENDED).apply()
      return ended
    }
    val saved = File(File(context.noBackupFilesDir, DIRECTORY), FILE)
    if (!supported || !saved.exists() || blockedBy(context) != null) return null
    val manager = manager(context) ?: return null
    if (manager.activeNotifications.any { it.id == ID }) return null
    saved.delete()
    WorkManager.getInstance(context).cancelUniqueWork(STALE_WORK)
    return "system"
  }

  /** Why the phone won't show a board: Pane's notifications off, or its "Live progress" channel off. */
  fun blockedBy(context: Context): String? {
    val manager = manager(context) ?: return "notifications"
    if (!manager.areNotificationsEnabled()) return "notifications"
    if (!supported) return null
    val channel = manager.getNotificationChannel(CHANNEL) ?: return null
    return if (channel.importance == NotificationManager.IMPORTANCE_NONE) "channel" else null
  }

  /** The person swiped it away, or Android took it down at `removeAt`. */
  fun dismissed(context: Context, removeAt: Long) {
    val ended = if (removeAt > 0 && System.currentTimeMillis() >= removeAt) "system" else "dismissed"
    prefs(context).edit().putString(ENDED, ended).apply()
    WorkManager.getInstance(context).cancelUniqueWork(STALE_WORK)
  }

  /** Redraws the saved board once it is out of date ([StaleWorker]). */
  fun redrawSaved(context: Context) {
    if (!supported) return
    val manager = manager(context) ?: return
    // Swiped away or ended meanwhile: nothing to redraw.
    if (manager.activeNotifications.none { it.id == ID }) return
    val board = read(context)?.let(Board::parse) ?: return
    draw(context, board)
  }

  @RequiresApi(Build.VERSION_CODES.O)
  private fun draw(context: Context, board: Board) {
    val manager = manager(context) ?: return
    ensureChannel(context, manager)
    val now = System.currentTimeMillis()
    if (now >= board.removeAt) {
      manager.cancel(ID)
      return
    }
    val stale = now >= board.staleAt
    val night = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    val since = DateFormat.getTimeFormat(context).format(Date(board.since))
    val question = board.question
    val title = if (stale) "No update since ${board.updatedClock}" else board.title
    // The waiting clock when a question leads, else the clock of the Pane working longest.
    val clock = if (stale) null else question?.at ?: board.lineAt
    val link = question?.link ?: board.link
    val open = activity(context, link, 0)
    val builder = base(context, board, night)
      .setContentTitle(title)
      .setContentText(board.text)
      .setSubText("since $since")
      .setContentIntent(open)
      .setDeleteIntent(dismissIntent(context, board.removeAt))
      .setPublicVersion(locked(context, board, night, stale))
      .setVisibility(Notification.VISIBILITY_PRIVATE)
      .addAction(Notification.Action.Builder(null, if (question != null) "Open" else "Open Home", open).build())
    if (clock != null) builder.setWhen(clock).setShowWhen(true).setUsesChronometer(true) else builder.setShowWhen(false)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA && !stale) builder.setShortCriticalText(board.chip)
    try {
      manager.notify(ID, builder.build())
    } catch (e: SecurityException) {
      // No permission to post (Android 13 and later): the board shows once the person allows notifications.
      Log.w(TAG, "The Live Update was not shown: Pane may not post notifications.")
    }
  }

  /** What every form of the board shares: silent, ongoing, asking for promotion, the bar. */
  @RequiresApi(Build.VERSION_CODES.O)
  private fun base(context: Context, board: Board, night: Boolean): Notification.Builder {
    val builder = Notification.Builder(context, CHANNEL)
      .setSmallIcon(smallIcon(context))
      .setColor(if (night) 0xFF58A6FF.toInt() else 0xFF2563EB.toInt())
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(Notification.CATEGORY_STATUS)
      .setTimeoutAfter(maxOf(1L, board.removeAt - System.currentTimeMillis()))
      .addExtras(Bundle().apply { putBoolean(REQUEST_PROMOTED, true) })
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA) bar(board, night)?.let(builder::setStyle)
    return builder
  }

  /** The Lock Screen's version: counts and the bar; no name, question or button (V-D3). */
  @RequiresApi(Build.VERSION_CODES.O)
  private fun locked(context: Context, board: Board, night: Boolean, stale: Boolean): Notification =
    base(context, board, night)
      .setContentTitle(if (stale) "No update since ${board.updatedClock}" else "Pane")
      .setContentText(board.locked)
      .setShowWhen(false)
      .build()

  /**
   * A bar split by the counts: amber for what needs you, blue for working, grey for the rest. It
   * shows the mix, not progress: agents report no percentage (the plan's F-6).
   */
  @RequiresApi(Build.VERSION_CODES.BAKLAVA)
  private fun bar(board: Board, night: Boolean): Notification.ProgressStyle? {
    val counts = board.counts ?: return null
    if (counts.all <= 0) return null
    val needs = counts.needs.coerceIn(0, counts.all)
    val working = counts.working.coerceIn(0, counts.all - needs)
    val rest = counts.all - needs - working
    val segments = listOf(
      needs to if (night) 0xFFD29922.toInt() else 0xFF9A6700.toInt(),
      working to if (night) 0xFF58A6FF.toInt() else 0xFF2563EB.toInt(),
      rest to if (night) 0xFF8B949E.toInt() else 0xFF6B7280.toInt(),
    ).filter { it.first > 0 }.map { (length, color) -> Notification.ProgressStyle.Segment(length).setColor(color) }
    return Notification.ProgressStyle()
      .setStyledByProgress(false)
      .setProgressSegments(segments)
      .setProgress(counts.all)
  }

  /**
   * "Live progress": no sound, no vibration, no badge. Turning it off in Android's settings leaves
   * the question alerts on (V-D5). Default importance, not low: Android leaves low ("silent")
   * notifications off the Lock Screen, where the board's counts belong.
   */
  @RequiresApi(Build.VERSION_CODES.O)
  private fun ensureChannel(context: Context, manager: NotificationManager) {
    if (manager.getNotificationChannel(CHANNEL) != null) return
    val channel = NotificationChannel(CHANNEL, "Live progress", NotificationManager.IMPORTANCE_DEFAULT).apply {
      description = context.getString(R.string.pw_live_channel_description)
      setShowBadge(false)
      setSound(null, null)
      enableVibration(false)
      enableLights(false)
    }
    manager.createNotificationChannel(channel)
  }

  /** The app's own notification icon (expo-notifications' `notification_icon`), else the app icon. */
  private fun smallIcon(context: Context): Int {
    val id = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
    return if (id != 0) id else context.applicationInfo.icon
  }

  /** Opens a `pane://` link in the app, which reads it like any other link. */
  private fun activity(context: Context, link: String, request: Int): PendingIntent {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return PendingIntent.getActivity(context, request, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  private fun dismissIntent(context: Context, removeAt: Long): PendingIntent {
    val intent = Intent(context, LiveUpdateDismissReceiver::class.java).setAction(DISMISSED).putExtra(EXTRA_REMOVE_AT, removeAt)
    return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  fun removeAtOf(intent: Intent): Long = intent.getLongExtra(EXTRA_REMOVE_AT, 0)

  /** Redraws the board as out of date at `staleAt`, with Pane not running to do it. */
  private fun scheduleStale(context: Context, board: Board) {
    val delay = board.staleAt - System.currentTimeMillis()
    val work = WorkManager.getInstance(context)
    if (delay <= 0 || board.staleAt >= board.removeAt) {
      work.cancelUniqueWork(STALE_WORK)
      return
    }
    val request = OneTimeWorkRequestBuilder<StaleWorker>().setInitialDelay(delay, TimeUnit.MILLISECONDS).build()
    work.enqueueUniqueWork(STALE_WORK, ExistingWorkPolicy.REPLACE, request)
  }

  private fun manager(context: Context): NotificationManager? = context.getSystemService(NotificationManager::class.java)

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  /** The board holds Pane names and questions, so it is kept where backups don't reach, like the snapshot. */
  private fun save(context: Context, json: String) {
    val directory = File(context.noBackupFilesDir, DIRECTORY)
    if (!directory.isDirectory && !directory.mkdirs()) throw IOException("Could not create ${directory.path} for the Live Update.")
    File(directory, FILE).writeText(json, Charsets.UTF_8)
  }

  private fun read(context: Context): String? = try {
    File(File(context.noBackupFilesDir, DIRECTORY), FILE).readText(Charsets.UTF_8)
  } catch (e: IOException) {
    null
  }

  /** The parts of the app's board (liveBoard.ts `LiveBoard`) the notification draws. */
  private class Board(
    val since: Long,
    val staleAt: Long,
    val removeAt: Long,
    val updatedClock: String,
    val counts: Counts?,
    val lineAt: Long?,
    val question: Question?,
    val title: String,
    val text: String,
    val locked: String,
    val chip: String,
    val link: String,
  ) {
    class Counts(val all: Int, val needs: Int, val working: Int)
    class Question(val at: Long, val link: String)

    companion object {
      fun parse(json: String): Board? = try {
        val root = JSONObject(json)
        if (root.optInt("version", 0) != 1) {
          null
        } else {
          val android = root.getJSONObject("android")
          val counts = root.optJSONObject("counts")?.let { Counts(it.getInt("all"), it.getInt("needs"), it.getInt("working")) }
          val question = root.optJSONObject("question")?.let { Question(it.getLong("at"), it.getString("link")) }
          Board(
            since = root.getLong("since"),
            staleAt = root.getLong("staleAt"),
            removeAt = root.optLong("removeAt", root.getLong("staleAt") + 15 * 60_000L),
            updatedClock = root.getString("updatedClock"),
            counts = counts,
            lineAt = root.optJSONObject("line")?.getLong("at"),
            question = question,
            title = android.getString("title"),
            text = android.getString("text"),
            locked = android.getString("locked"),
            chip = android.getString("chip"),
            link = root.getString("link"),
          )
        }
      } catch (e: JSONException) {
        null
      }
    }
  }

  /** Redraws the board as "No update since 9:40" when its data runs out of date. */
  internal class StaleWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
      redrawSaved(applicationContext)
      return Result.success()
    }
  }
}

/** The board was swiped away (S-12) or timed out: the app reads which at its next run. */
internal class LiveUpdateDismissReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != LiveUpdate.DISMISSED) return
    LiveUpdate.dismissed(context, LiveUpdate.removeAtOf(intent))
  }
}
