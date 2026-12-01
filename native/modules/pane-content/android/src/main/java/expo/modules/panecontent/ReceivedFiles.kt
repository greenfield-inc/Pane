package expo.modules.panecontent

import android.content.ClipData
import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.Executors

/**
 * Copies content another app handed over (a drop, a paste, a keyboard image, a
 * share) into the app's cache, since the permission to read it ends with the
 * gesture. JavaScript gets each copy's `file://` path, name, type and size.
 */
internal object ReceivedFiles {
  private const val FOLDER = "pane-received"
  private const val KEEP_MS = 24 * 60 * 60 * 1000L
  private val io = Executors.newSingleThreadExecutor()
  private val main = Handler(Looper.getMainLooper())

  /** The `content://` items of a clip; text and other schemes are left to the caller. */
  fun uris(clip: ClipData?): List<Uri> {
    if (clip == null) return emptyList()
    return (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
  }

  /**
   * Copies `uris` off the main thread, then calls `done` on it with the copies
   * and, when any could not be read, one sentence saying so.
   */
  fun copy(context: Context, uris: List<Uri>, done: (files: List<Map<String, Any>>, error: String?) -> Unit) {
    val app = context.applicationContext
    io.execute {
      val files = ArrayList<Map<String, Any>>()
      var failed = 0
      for (uri in uris) {
        try {
          files.add(copyOne(app, uri))
        } catch (_: Exception) {
          failed += 1
        }
      }
      val error = when {
        failed == 0 -> null
        failed == 1 && uris.size == 1 -> "Pane could not read that item. Nothing was added: try again, or attach it with the attach button."
        else -> "Pane could not read $failed of ${uris.size} items. They were not added: try again, or attach them with the attach button."
      }
      main.post { done(files, error) }
    }
  }

  /** Deletes copies older than a day; newer ones may still be uploading. */
  fun sweep(context: Context) {
    val app = context.applicationContext
    io.execute {
      val cutoff = System.currentTimeMillis() - KEEP_MS
      File(app.cacheDir, FOLDER).listFiles()?.forEach { if (it.lastModified() < cutoff) it.deleteRecursively() }
    }
  }

  private fun copyOne(context: Context, uri: Uri): Map<String, Any> {
    // Only another app's content provider: a file path or one of Pane's own providers could name Pane's private
    // files. The one exception serves nothing but images Pane itself put on the clipboard (expo-clipboard).
    if (uri.scheme != ContentResolver.SCHEME_CONTENT) throw IOException("Not a content URI")
    val authority = uri.authority.orEmpty()
    if (authority.startsWith(context.packageName) && authority != "${context.packageName}.ClipboardFileProvider") {
      throw IOException("Pane's own provider")
    }
    val resolver = context.contentResolver
    val mimeType = resolver.getType(uri) ?: "application/octet-stream"
    val name = fileName(displayName(resolver, uri), mimeType)
    val folder = File(File(context.cacheDir, FOLDER), UUID.randomUUID().toString())
    if (!folder.mkdirs()) throw IOException("No room in the cache")
    val file = File(folder, name)
    val input = resolver.openInputStream(uri) ?: throw IOException("The provider gave no data")
    input.use { source -> file.outputStream().use { source.copyTo(it) } }
    return mapOf(
      "uri" to Uri.fromFile(file).toString(),
      "name" to name,
      "mimeType" to mimeType,
      "size" to file.length().toDouble(),
    )
  }

  private fun displayName(resolver: ContentResolver, uri: Uri): String? =
    try {
      resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
        if (cursor.moveToFirst() && !cursor.isNull(0)) cursor.getString(0) else null
      }
    } catch (_: Exception) {
      null
    }

  /** A plain file name: no folders, and an extension the host can tell the type by. */
  private fun fileName(given: String?, mimeType: String): String {
    val base = given.orEmpty().substringAfterLast('/').substringAfterLast('\\').replace(Regex("[\\u0000-\\u001f:*?\"<>|]"), "_").trim().trimStart('.').take(120)
    val extension = MimeTypeMap.getSingleton().getExtensionFromMimeType(mimeType)
    if (base.isEmpty()) return "${if (mimeType.startsWith("image/")) "image" else "file"}-${System.currentTimeMillis()}${if (extension != null) ".$extension" else ""}"
    return if (base.contains('.') || extension == null) base else "$base.$extension"
  }
}
