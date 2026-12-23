package expo.modules.panecontent

import android.content.ClipDescription
import android.content.Context
import android.view.DragEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import androidx.core.view.ContentInfoCompat
import androidx.core.view.OnReceiveContentListener
import androidx.core.view.ViewCompat
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.util.WeakHashMap

/**
 * Wraps a composer and takes the images and files dropped on it, pasted into
 * its text box or sent from the keyboard. React Native's text box accepts text
 * only, so this registers Android's receive-content listener on every text box
 * inside it and a drop target on itself for the rest of the composer. Text
 * still goes to the text box.
 */
class PaneContentReceiverView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onReceive by EventDispatcher()
  private val onDragActive by EventDispatcher()

  /** The types Android may offer: `image/` + `*` for images only, or any type. */
  var mimeTypes: Array<String> = arrayOf("image/*")
    set(value) {
      field = value
      unwire()
      wire()
    }

  /** False while the composer can't take anything: content then goes where it went before. */
  var receiving: Boolean = true

  private val anyFile: Boolean
    get() = mimeTypes.any { it == "*/*" }

  private val wired = WeakHashMap<EditText, Boolean>()
  private val layoutListener = ViewTreeObserver.OnGlobalLayoutListener { wire() }

  private val contentListener = OnReceiveContentListener { _, payload ->
    if (!receiving) return@OnReceiveContentListener payload
    val split = payload.partition { item -> item.uri != null }
    val files: ContentInfoCompat? = split.first
    if (files != null) {
      // Capturing `files` keeps the keyboard's permission to read its image until the copy is done.
      deliver(ReceivedFiles.uris(files.clip)) { files.clip }
    }
    split.second
  }

  init {
    setOnDragListener { _, event -> onDrag(event) }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    viewTreeObserver.addOnGlobalLayoutListener(layoutListener)
    wire()
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnGlobalLayoutListener(layoutListener)
    unwire()
    super.onDetachedFromWindow()
  }

  /** A drop on the composer outside its text box; the text box takes its own drops through `contentListener`. */
  private fun onDrag(event: DragEvent): Boolean =
    when (event.action) {
      DragEvent.ACTION_DRAG_STARTED -> {
        val accepted = receiving && accepts(event.clipDescription)
        if (accepted) onDragActive(mapOf("active" to true))
        accepted
      }
      DragEvent.ACTION_DROP -> {
        val activity = appContext.currentActivity
        val uris = ReceivedFiles.uris(event.clipData)
        if (activity == null || uris.isEmpty()) {
          false
        } else {
          val permissions = activity.requestDragAndDropPermissions(event)
          deliver(uris) { permissions?.release() }
          true
        }
      }
      DragEvent.ACTION_DRAG_ENDED -> {
        onDragActive(mapOf("active" to false))
        true
      }
      else -> true
    }

  private fun accepts(description: ClipDescription?): Boolean {
    if (description == null) return false
    if (anyFile) {
      // Any file, but not a drag of plain text or a link: those belong to the text box.
      return (0 until description.mimeTypeCount).any { !description.getMimeType(it).startsWith("text/") }
    }
    return mimeTypes.any { description.hasMimeType(it) }
  }

  private fun deliver(uris: List<android.net.Uri>, release: () -> Unit) {
    if (uris.isEmpty()) {
      release()
      return
    }
    ReceivedFiles.copy(context, uris) { files, error ->
      release()
      val event = HashMap<String, Any>()
      event["files"] = files
      if (error != null) event["error"] = error
      onReceive(event)
    }
  }

  /**
   * The types to register on a text box. Android refuses one that starts with a
   * wildcard, so "any file" is spelled as every family but text.
   */
  private fun declaredTypes(): Array<String> {
    val types = if (anyFile) ANY_FILE_TYPES else mimeTypes.filter { !it.startsWith("*") }.toTypedArray()
    return if (types.isEmpty()) arrayOf("image/*") else types
  }

  private fun wire() {
    val types = declaredTypes()
    eachTextBox(this) { box ->
      if (wired.put(box, true) != null) return@eachTextBox
      try {
        ViewCompat.setOnReceiveContentListener(box, types, contentListener)
      } catch (_: IllegalArgumentException) {
        // A type Android won't register: the box keeps taking text only.
        return@eachTextBox
      }
      // The keyboard read the accepted types when it connected; reconnect it so it offers images now.
      if (box.hasFocus()) (context.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager)?.restartInput(box)
    }
  }

  private fun unwire() {
    for (box in wired.keys) ViewCompat.setOnReceiveContentListener(box, null, null)
    wired.clear()
  }

  private fun eachTextBox(view: View, visit: (EditText) -> Unit) {
    if (view is EditText) {
      visit(view)
    } else if (view is ViewGroup) {
      for (index in 0 until view.childCount) eachTextBox(view.getChildAt(index), visit)
    }
  }

  private companion object {
    val ANY_FILE_TYPES = arrayOf("image/*", "video/*", "audio/*", "application/*", "font/*", "model/*", "message/*", "multipart/*")
  }
}
