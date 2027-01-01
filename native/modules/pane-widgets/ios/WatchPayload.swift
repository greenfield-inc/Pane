import Foundation

/// The snapshot as the watch gets it: only the fields the watch reads
/// (native/targets/_shared/WatchSnapshot.swift), and never more than
/// `largestPayload`. The rest (every Pane's link, the computers, their
/// history, all but six Panes of a kind) stays on the phone.
///
/// Foundation only, with nothing of WatchConnectivity in it, so it can be
/// compiled and run on its own.
enum WatchPayload {
  /// The most JSON one snapshot for the watch may be, in bytes.
  /// WatchConnectivity refuses a context that is too large
  /// (`WCError.payloadTooLarge`) and Apple gives no number; refusals are
  /// reported from about 65 KB. The worst snapshot Pane's own limits allow
  /// (six questions with 160-character titles and four choices each, twelve
  /// Panes) is about a third of this: watchContract.test.ts builds it and
  /// checks. Nothing limits a choice's words or a Pane's name, though, so a
  /// snapshot over the limit is cut down here rather than refused there.
  static let largestPayload = 32 * 1024
  /// How many Panes of a kind the watch app's Recents lists. The count above
  /// them says how many there are, and the watch says how many more.
  static let rowsOfAKind = 6

  /// The cut snapshot and what the watch face shows of it (the counts and the
  /// top question), or nil for text that is not the widgets' JSON.
  ///
  /// One over `largestPayload` loses its Recents rows first, then questions
  /// from the end, until it fits: the counts stay, so the watch still says how
  /// many need you, and the first question is the one its face draws.
  static func cut(_ json: String, number: Int64) -> (json: String, face: String, dropped: Dropped?)? {
    guard let root = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] else { return nil }
    var cut: [String: Any] = ["seq": NSNumber(value: number)]
    for key in ["version", "updatedAt", "state"] { cut[key] = root[key] }
    if let unreachable = root["unreachable"] as? [String: Any] { cut["unreachable"] = ["since": unreachable["since"] ?? ""] }
    let counts = root["counts"] as? [String: Any] ?? [:]
    cut["counts"] = ["needs": counts["needs"] ?? NSNull(), "working": counts["working"] ?? NSNull(), "ready": counts["ready"] ?? NSNull()]
    var waiting = (root["waiting"] as? [[String: Any]] ?? []).map { question -> [String: Any] in
      var kept: [String: Any] = [:]
      for key in ["id", "kind", "from", "question", "at", "quick", "options", "reply", "revision"] { kept[key] = question[key] }
      return kept
    }
    cut["waiting"] = waiting
    // The watch app's Recents: a name and a time for the first few Panes of each kind.
    for key in ["working", "ready"] {
      cut[key] = (root[key] as? [[String: Any]] ?? []).prefix(rowsOfAKind).map { row in
        ["name": row["name"] ?? "", "at": row["at"] ?? 0, "open": WatchPayload.openValue(row["link"] as? String)]
      }
    }

    guard var text = WatchPayload.text(cut) else { return nil }
    var dropped: Dropped?
    if text.utf8.count > largestPayload {
      let questions = waiting.count
      for key in ["working", "ready"] { cut[key] = [[String: Any]]() }
      while true {
        guard let smaller = WatchPayload.text(cut) else { return nil }
        text = smaller
        if text.utf8.count <= largestPayload || waiting.isEmpty { break }
        waiting.removeLast()
        cut["waiting"] = waiting
      }
      dropped = Dropped(questions: questions - waiting.count, fits: text.utf8.count <= largestPayload)
    }
    let face = ["needs", "working", "ready"].map { "\(counts[$0] ?? "-")" }.joined(separator: "/") + "/" + (waiting.first?["id"] as? String ?? "")
    return (text, face, dropped)
  }

  /// What was left out of a snapshot that was over the limit: its Recents rows, and this many questions.
  struct Dropped: Equatable {
    let questions: Int
    /// False when even the counts alone are over the limit, which no snapshot the app builds can be.
    let fits: Bool
  }

  private static func text(_ object: [String: Any]) -> String? {
    guard let data = try? JSONSerialization.data(withJSONObject: object) else { return nil }
    return String(data: data, encoding: .utf8)
  }

  /// What the watch sends back to have this iPhone open a Pane: its link
  /// `pane://pane/<id>?host=<computer>` as `<computer>:pane:<id>`, the form
  /// `openTargetForWatch` reads. Empty for a row with no such link.
  static func openValue(_ link: String?) -> String {
    guard
      let link, let parts = URLComponents(string: link), parts.host == "pane",
      let host = parts.queryItems?.first(where: { $0.name == "host" })?.value, !host.isEmpty
    else { return "" }
    let id = parts.path.hasPrefix("/") ? String(parts.path.dropFirst()) : parts.path
    return id.isEmpty ? "" : "\(host):pane:\(id)"
  }
}
