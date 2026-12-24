package expo.modules.panewidgets

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/**
 * The status snapshot the app writes for the widgets, as Kotlin values. The fields and what they
 * mean are set in `native/src/features/widgets/widgetSnapshot.ts`; this file only reads them.
 */
internal enum class SnapshotState { Unpaired, Loading, Ready }

internal enum class PaneStatus { Working, Needs, Ready, Idle }

/** A machine's colour, as the two hex strings the app sent ("#7c3aed"). */
internal data class MachineColor(val light: String, val dark: String)

internal data class PaneRow(
  val name: String,
  val status: PaneStatus,
  val paused: Boolean,
  val faded: Boolean,
  val at: Long,
  val detail: String?,
  val machineName: String,
  val machineColor: MachineColor,
  val link: String,
)

internal data class Question(
  /** True for a Pane waiting at a prompt in its terminal, false for an approval. */
  val terminal: Boolean,
  val from: String,
  val question: String,
  val at: Long,
  val link: String,
)

internal data class Machine(
  val name: String,
  val color: MachineColor,
  val reachable: Boolean,
  val label: String,
  val labelNeeds: Boolean,
  val strip: String?,
  val link: String,
)

internal data class Unreachable(val since: String, val note: String)

/**
 * Home's four counts (All panes, Needs you, Working, Pinned), and Ready, which the Needs you widget
 * still draws. Null is a count the phone can't vouch for: it draws as a dash.
 */
internal data class Counts(val all: Int?, val needs: Int?, val working: Int?, val ready: Int?, val pinned: Int?)

internal data class WidgetSnapshot(
  val updatedAt: Long,
  val state: SnapshotState,
  val unreachable: Unreachable?,
  val counts: Counts,
  /** While nothing is known to wait but a computer didn't say: what Needs you says in place of "All clear". */
  val unsure: String?,
  val machines: List<Machine>,
  val pinned: List<PaneRow>,
  val recent: List<PaneRow>,
  val waiting: List<Question>,
  val working: List<PaneRow>,
  val ready: List<PaneRow>,
) {
  companion object {
    private val Empty = WidgetSnapshot(
      updatedAt = 0,
      state = SnapshotState.Loading,
      unreachable = null,
      counts = Counts(null, null, null, null, null),
      unsure = null,
      machines = emptyList(),
      pinned = emptyList(),
      recent = emptyList(),
      waiting = emptyList(),
      working = emptyList(),
      ready = emptyList(),
    )

    /** What the widgets draw before the app has written anything they can read: placeholder bars. */
    val Loading = Empty

    private const val VERSION = 1
    private const val HOME = "pane://home"
    private const val NEUTRAL = "#6b7280"

    /**
     * Reads the snapshot file's text. A missing file, text that is not JSON, another version or a
     * "ready" snapshot without its time all come back as [Loading], so a bad file can never crash
     * a widget. Unknown fields are ignored and a list entry that is not usable is skipped.
     */
    fun parse(text: String?): WidgetSnapshot {
      if (text.isNullOrBlank()) return Loading
      val root = try {
        JSONObject(text)
      } catch (e: JSONException) {
        return Loading
      }
      if (root.optInt("version", 0) != VERSION) return Loading
      return when (string(root, "state")) {
        "unpaired" -> Empty.copy(state = SnapshotState.Unpaired)
        "ready" -> readReady(root)
        else -> Loading
      }
    }

    private fun readReady(root: JSONObject): WidgetSnapshot {
      val updatedAt = root.optLong("updatedAt", 0)
      if (updatedAt <= 0) return Loading
      val counts = root.optJSONObject("counts")
      return WidgetSnapshot(
        updatedAt = updatedAt,
        state = SnapshotState.Ready,
        unreachable = root.optJSONObject("unreachable")?.let {
          Unreachable(since = string(it, "since") ?: "earlier", note = string(it, "note") ?: "Can't reach your computer.")
        },
        counts = Counts(
          all = count(counts, "all"),
          needs = count(counts, "needs"),
          working = count(counts, "working"),
          ready = count(counts, "ready"),
          pinned = count(counts, "pinned"),
        ),
        unsure = root.optJSONObject("unsure")?.let { string(it, "text") },
        machines = list(root, "machines", ::machine),
        pinned = list(root, "pinned", ::paneRow),
        recent = list(root, "recent", ::paneRow),
        waiting = list(root, "waiting", ::question),
        working = list(root, "working", ::paneRow),
        ready = list(root, "ready", ::paneRow),
      )
    }

    private fun paneRow(item: JSONObject): PaneRow? {
      val name = string(item, "name") ?: return null
      return PaneRow(
        name = name,
        status = when (string(item, "status")) {
          "working" -> PaneStatus.Working
          "needs" -> PaneStatus.Needs
          "ready" -> PaneStatus.Ready
          else -> PaneStatus.Idle
        },
        paused = item.optBoolean("paused", false),
        faded = item.optBoolean("faded", false),
        at = item.optLong("at", 0),
        detail = string(item, "detail"),
        machineName = string(item, "machineName") ?: "",
        machineColor = color(item.optJSONObject("machineColor")),
        link = link(item),
      )
    }

    private fun question(item: JSONObject): Question? {
      val from = string(item, "from") ?: return null
      return Question(
        terminal = string(item, "kind") == "terminal",
        from = from,
        question = string(item, "question") ?: "",
        at = item.optLong("at", 0),
        link = link(item),
      )
    }

    private fun machine(item: JSONObject): Machine? {
      val name = string(item, "name") ?: return null
      return Machine(
        name = name,
        color = color(item.optJSONObject("color")),
        reachable = item.optBoolean("reachable", true),
        label = string(item, "label") ?: "",
        labelNeeds = item.optBoolean("labelNeeds", false),
        strip = string(item, "strip"),
        link = link(item),
      )
    }

    private fun <T> list(root: JSONObject, key: String, read: (JSONObject) -> T?): List<T> {
      val array: JSONArray = root.optJSONArray(key) ?: return emptyList()
      return (0 until array.length()).mapNotNull { index -> array.optJSONObject(index)?.let(read) }
    }

    /** A string field, or null when it is missing, JSON null, another type or empty. */
    private fun string(item: JSONObject, key: String): String? =
      (item.opt(key) as? String)?.takeIf { it.isNotEmpty() }

    /** A count, or null when it is missing, JSON null or not a whole number of zero or more. */
    private fun count(counts: JSONObject?, key: String): Int? =
      (counts?.opt(key) as? Number)?.toInt()?.takeIf { it >= 0 }

    private fun color(item: JSONObject?): MachineColor =
      MachineColor(
        light = item?.let { string(it, "light") } ?: NEUTRAL,
        dark = item?.let { string(it, "dark") } ?: NEUTRAL,
      )

    /** A tap only ever opens a `pane://` link in this app; anything else falls back to Home. */
    private fun link(item: JSONObject): String =
      string(item, "link")?.takeIf { it.startsWith("pane://") } ?: HOME
  }
}
