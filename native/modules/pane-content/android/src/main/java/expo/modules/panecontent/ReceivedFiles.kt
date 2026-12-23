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
import java.io.InputStream
import java.io.OutputStream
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
  /** The most one gesture may bring, and the largest single item: a sender can't fill the phone. */
  private const val MAX_ITEMS = 20
  private const val MAX_BYTES = 200L * 1024 * 1024
  // A few threads, so one slow sender does not hold up the next drop, paste or share.
  private val io = Executors.newFixedThreadPool(3)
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
      var tooLarge = 0
      val taken = uris.take(MAX_ITEMS)
      for (uri in taken) {
        try {
          files.add(copyOne(app, uri))
        } catch (_: TooLarge) {
          tooLarge += 1
        } catch (_: Exception) {
          failed += 1
        }
      }
      removeOld(app)
      main.post { done(files, problem(uris.size, taken.size, failed, tooLarge)) }
    }
  }

  /** Deletes copies older than a day; newer ones may still be uploading. Runs at start and after every copy. */
  fun sweep(context: Context) {
    val app = context.applicationContext
    io.execute { removeOld(app) }
  }

  private fun removeOld(context: Context) {
    val cutoff = System.currentTimeMillis() - KEEP_MS
    File(context.cacheDir, FOLDER).listFiles()?.forEach { if (it.lastModified() < cutoff) it.deleteRecursively() }
  }

  /** One sentence on what was left out, or null when everything was copied. */
  private fun problem(offered: Int, taken: Int, failed: Int, tooLarge: Int): String? {
    val parts = ArrayList<String>()
    if (offered > taken) parts.add("Pane takes $MAX_ITEMS items at a time: the other ${offered - taken} were not added.")
    if (tooLarge > 0) parts.add("Not added, because Pane takes up to ${MAX_BYTES / (1024 * 1024)} MB per item: $tooLarge of $taken.")
    if (failed == 1 && taken == 1) {
      parts.add("Pane could not read that item. Nothing was added: try again, or attach it with the attach button.")
    } else if (failed > 0) {
      parts.add("Pane could not read $failed of $taken items. They were not added: try again, or attach them with the attach button.")
    }
    return if (parts.isEmpty()) null else parts.joinToString(" ")
  }

  private class TooLarge : IOException("Over the size limit")

  private fun copyOne(context: Context, uri: Uri): Map<String, Any> {
    // Only another app's content provider: a file path could name Pane's private files, and so could its own providers.
    if (uri.scheme != ContentResolver.SCHEME_CONTENT) throw IOException("Not a content URI")
    // The decoded authority, which is what Android resolves: `0%40<authority>` must read as `0@<authority>` here too.
    val authority = uri.authority
    val owner = if (authority.isNullOrEmpty() || authority.contains('@')) null else context.packageManager.resolveContentProvider(authority, 0)?.packageName
    ContentOwner.refusal(authority, owner, context.packageName)?.let { throw IOException(it) }
    val resolver = context.contentResolver
    val mimeType = resolver.getType(uri) ?: "application/octet-stream"
    val name = fileName(displayName(resolver, uri), mimeType)
    val folder = File(File(context.cacheDir, FOLDER), UUID.randomUUID().toString())
    if (!folder.mkdirs()) throw IOException("No room in the cache")
    val file = File(folder, name)
    try {
      val input = resolver.openInputStream(uri) ?: throw IOException("The provider gave no data")
      input.use { source -> file.outputStream().use { copyCapped(source, it) } }
    } catch (error: Exception) {
      // A copy that stopped part way leaves nothing behind.
      folder.deleteRecursively()
      throw error
    }
    return mapOf(
      "uri" to Uri.fromFile(file).toString(),
      "name" to name,
      "mimeType" to mimeType,
      "size" to file.length().toDouble(),
    )
  }

  private fun copyCapped(source: InputStream, target: OutputStream) {
    val buffer = ByteArray(64 * 1024)
    var total = 0L
    while (true) {
      val read = source.read(buffer)
      if (read < 0) return
      total += read
      if (total > MAX_BYTES) throw TooLarge()
      target.write(buffer, 0, read)
    }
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
