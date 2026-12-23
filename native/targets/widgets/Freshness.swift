import Foundation

/// How long ago something happened, in the few characters a row has and in
/// the words VoiceOver says. Same rule as `sinceLabel` in the app
/// (native/src/features/allMachines/allMachinesList.ts).
enum Ages {
  private static let minute: TimeInterval = 60
  private static let hour: TimeInterval = 60 * 60
  private static let day: TimeInterval = 24 * 60 * 60

  /// "now", "9 min", "3 h", "1 day", "2 days".
  static func short(since date: Date, now: Date) -> String {
    let elapsed = max(0, now.timeIntervalSince(date))
    if elapsed < minute { return "now" }
    if elapsed < hour { return "\(Int(elapsed / minute)) min" }
    if elapsed < day { return "\(Int(elapsed / hour)) h" }
    let days = Int(elapsed / day)
    return days == 1 ? "1 day" : "\(days) days"
  }

  /// "now", "4 minutes ago", "1 hour ago", "2 days ago".
  static func spoken(since date: Date, now: Date) -> String {
    let elapsed = max(0, now.timeIntervalSince(date))
    if elapsed < minute { return "now" }
    if elapsed < hour { return "\(plural(Int(elapsed / minute), "minute")) ago" }
    if elapsed < day { return "\(plural(Int(elapsed / hour), "hour")) ago" }
    return "\(plural(Int(elapsed / day), "day")) ago"
  }

  static func plural(_ count: Int, _ unit: String) -> String {
    count == 1 ? "1 \(unit)" : "\(count) \(unit)s"
  }
}

/// The label that says how old the whole snapshot is.
struct Freshness {
  /// "now", "3 min ago", "2 h ago", or "from 9:40" when a computer can't be reached.
  let text: String
  /// The same without "ago", for the small widgets' footers: "3 min".
  let short: String
  /// After "Updated" in the Status board's axis line: "3 min ago", "9:40".
  let afterUpdated: String
  /// A sentence for VoiceOver: "Updated 3 minutes ago."
  let spoken: String
  /// Drawn in amber: the data is over an hour old, or comes from a computer
  /// the phone can't reach right now.
  let amber: Bool
}

extension WidgetSnapshot {
  /// After this long without a fresh read the widgets call the data out of date
  /// (WIDGET_STALE_AFTER_MS in widgetSnapshot.ts).
  static let staleAfter: TimeInterval = 60 * 60

  /// True from the hour mark on, so the timeline entry placed exactly one hour
  /// after `updatedAt` is the one that turns the label amber.
  func isStale(now: Date) -> Bool {
    state == .ready && now.timeIntervalSince(updatedAt) >= WidgetSnapshot.staleAfter
  }

  /// Nil while there is nothing to date: no computer paired, or still loading.
  func freshness(now: Date) -> Freshness? {
    guard state == .ready else { return nil }
    if let unreachable, !unreachable.since.isEmpty {
      return Freshness(
        text: "from \(unreachable.since)",
        short: "from \(unreachable.since)",
        afterUpdated: unreachable.since,
        spoken: "Showing \(unreachable.since).",
        amber: true
      )
    }
    let elapsed = max(0, now.timeIntervalSince(updatedAt))
    let stale = isStale(now: now)
    if elapsed < 60 {
      return Freshness(text: "now", short: "now", afterUpdated: "now", spoken: "Updated just now.", amber: stale)
    }
    let short = elapsed < 3600 ? "\(Int(elapsed / 60)) min" : "\(Int(elapsed / 3600)) h"
    return Freshness(
      text: "\(short) ago",
      short: short,
      afterUpdated: "\(short) ago",
      spoken: "Updated \(Ages.spoken(since: updatedAt, now: now)).",
      amber: stale
    )
  }
}

extension PaneRow {
  /// "Paused" wins over the status, as the pause bars replace the glyph.
  var statusWord: String {
    paused ? "Paused" : status.word
  }

  /// A faded row's machine can't be reached: it shows why in place of its status.
  var fadedDetail: String? {
    guard faded, let detail, !detail.isEmpty else { return nil }
    return detail
  }

  /// The second line of a large row: "Working · now", or the faded row's reason.
  func detailLine(now: Date) -> String {
    fadedDetail ?? "\(statusWord) · \(Ages.short(since: at, now: now))"
  }

  /// "worktree-disk-savings, Working, now, Parsa-DevBox."
  func spoken(now: Date) -> String {
    var parts = [name, statusWord, fadedDetail ?? Ages.spoken(since: at, now: now)]
    if !machineName.isEmpty { parts.append(machineName) }
    return parts.joined(separator: ", ") + "."
  }
}

extension WaitingQuestion {
  /// The question as a sentence, so the words after it don't run into it.
  private var sentence: String {
    guard let last = question.last else { return "" }
    return ".?!".contains(last) ? question : question + "."
  }

  /// "offline-collapse asks: Merge #1812? 4 minutes ago. Opens the approval."
  func spoken(now: Date) -> String {
    if isTerminal {
      return "\(from) is waiting in its terminal: \(sentence) Opens the Pane."
    }
    let age = Ages.spoken(since: at, now: now)
    return "\(from) asks: \(sentence) \(age == "now" ? "Just now" : age.prefix(1).uppercased() + age.dropFirst()). Opens the approval."
  }
}

/// "2 need you", "1 needs you".
func needYouText(_ count: Int) -> String {
  count == 1 ? "1 needs you" : "\(count) need you"
}

/// Joins the parts of a footer or lock-screen line with the app's middle dot.
func dotted(_ parts: [String?]) -> String {
  parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
}
