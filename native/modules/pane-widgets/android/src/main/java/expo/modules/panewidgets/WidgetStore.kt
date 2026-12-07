package expo.modules.panewidgets

import android.content.Context
import androidx.glance.appwidget.updateAll
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext

/**
 * Where the snapshot lives on the phone (`<no-backup files>/pane-widgets/snapshot.json`) and what
 * the widgets are drawing right now. It holds Pane names and questions, so it is kept in the
 * folder Android leaves out of backups and device transfers. The widgets only ever read this file: they never use the
 * network and never see a token.
 */
internal object WidgetStore {
  private const val DIRECTORY = "pane-widgets"
  private const val FILE = "snapshot.json"

  /** One drawing of the widgets: the snapshot, and the time its ages are counted from. */
  data class Frame(val snapshot: WidgetSnapshot, val now: Long)

  private val frames = MutableStateFlow(Frame(WidgetSnapshot.Loading, 0))

  /**
   * The widgets draw from this, not from the file directly. A widget that is already on screen
   * keeps its drawing code alive for a while, and asking Glance to update it does not run that
   * code again unless something it watches has changed. Publishing each new frame here is what
   * makes it redraw.
   */
  val frame: StateFlow<Frame> = frames

  /**
   * Saves a new snapshot. It is written to a temporary file first and then renamed over the old
   * one, so a widget reading at the same moment sees the old file or the new one, never half.
   */
  suspend fun write(context: Context, json: String) = withContext(Dispatchers.IO) {
    val directory = File(context.noBackupFilesDir, DIRECTORY)
    if (!directory.isDirectory && !directory.mkdirs()) {
      throw IOException("Could not create ${directory.path} for the widget snapshot.")
    }
    val temporary = File(directory, "$FILE.tmp")
    FileOutputStream(temporary).use { stream ->
      stream.write(json.toByteArray(Charsets.UTF_8))
      stream.fd.sync()
    }
    if (!temporary.renameTo(File(directory, FILE))) {
      temporary.delete()
      throw IOException("Could not move the new widget snapshot into place in ${directory.path}.")
    }
  }

  /** Reads the file again and publishes it with the current time, so the ages are fresh too. */
  suspend fun reload(context: Context) {
    val text = withContext(Dispatchers.IO) {
      try {
        File(File(context.noBackupFilesDir, DIRECTORY), FILE).readText(Charsets.UTF_8)
      } catch (e: IOException) {
        // No snapshot yet, or one that can't be read: the widgets draw their loading state.
        null
      }
    }
    frames.value = Frame(WidgetSnapshot.parse(text), System.currentTimeMillis())
  }

  /** Redraws every Pane widget on the home screen from the file. Does nothing when there is none. */
  suspend fun redrawAll(context: Context) {
    reload(context)
    RecentPanesWidget().updateAll(context)
    NeedsYouWidget().updateAll(context)
    StatusBoardWidget().updateAll(context)
  }
}
