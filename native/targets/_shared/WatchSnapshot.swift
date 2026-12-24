// Files in targets/_shared are compiled into every target, the iPhone app and
// its extensions included. Everything here is for the watch app and its
// complications only, so the whole file is skipped on any other platform.
#if os(watchOS)
import Foundation

// What the watch draws from: the status snapshot the iPhone app builds for its
// own widgets (native/src/features/widgets/widgetSnapshot.ts is the contract)
// and sends over WatchConnectivity (modules/pane-widgets/ios/WatchLink.swift).
// The watch never talks to a computer. It reads only the fields it draws, and
// reading is forgiving: a missing field falls back, a broken question is
// dropped, and a file it can't read at all draws the loading state.

/// One of the two answers a question takes with a single tap (`quick` in
/// widgetSnapshot.ts). `value` goes back to the iPhone as it came.
struct WatchQuickAnswer: Equatable {
  var label: String
  var value: String
  /// Drawn filled: Approve, or the choice the asker marked as recommended.
  var recommended = false
}

/// Something waiting on the person: an approval, or a Pane at a terminal prompt.
struct WatchQuestion: Equatable {
  var id: String
  var isTerminal: Bool
  var from: String
  var question: String
  var at: Date
  /// The two buttons, the recommended or approving one last. Empty when one tap can't answer.
  var quick: [WatchQuickAnswer] = []
  /// Every one-tap answer, the approving or recommended one first, for the
  /// watch app, which has room for a button each.
  var options: [WatchQuickAnswer] = []
  /// It takes a typed answer, which the watch app can dictate.
  var reply = false
}

/// A Pane under Working or Ready in the watch app's Recents.
struct WatchPaneRow: Equatable {
  var name: String
  /// Its last activity: the row's age counts from here.
  var at: Date
  /// What to send the iPhone to have it open this Pane there
  /// (`<computer>:pane:<id>`). Nil from an iPhone app that sends none.
  var open: String?
}

struct WatchSnapshot: Equatable {
  enum State: String {
    case unpaired, loading, ready
  }

  static let supportedVersion = 1
  /// After this long without a fresh snapshot the watch calls it out of date:
  /// the iPhone widgets' hour (`staleAfter` in targets/widgets/Freshness.swift).
  static let staleAfter: TimeInterval = 60 * 60
  /// One-tap answers are offered only from a snapshot this new. A question
  /// can be reworded on the computer under the same id, and an answer names
  /// only the id: an older card could approve words the person never saw.
  static let answerWithin: TimeInterval = 10 * 60

  /// The iPhone's send number: it rises with every snapshot sent
  /// (WatchLink.swift). Zero for one that carries none.
  var seq: Int64 = 0
  var updatedAt: Date
  var state: State
  /// "9:40" when the iPhone can't reach the computer most rows are on.
  var unreachableSince: String?
  /// Nil is a count the iPhone can't vouch for: it draws a dash.
  var needs: Int?
  var working: Int?
  var ready: Int?
  /// Why the iPhone can't say that nothing more waits: "A computer is offline".
  /// Set whenever a computer didn't say, also beside questions known to wait.
  var unsure: String?
  var waiting: [WatchQuestion]
  /// The first few Panes at work and the first few ready to look at.
  var workingRows: [WatchPaneRow] = []
  var readyRows: [WatchPaneRow] = []

  /// What is drawn before the iPhone has sent anything the watch can read.
  static let loading = WatchSnapshot(
    updatedAt: Date(timeIntervalSince1970: 0),
    state: .loading,
    unreachableSince: nil,
    needs: nil,
    working: nil,
    ready: nil,
    waiting: []
  )

  static func decode(_ data: Data) -> WatchSnapshot {
    guard
      let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      // A file from another version may mean something else by the same fields.
      wholeNumber(root["version"]) == supportedVersion
    else { return .loading }
    let counts = root["counts"] as? [String: Any] ?? [:]
    let unreachable = root["unreachable"] as? [String: Any]
    let since = unreachable?["since"] as? String
    let unsure = root["unsure"] as? [String: Any]
    return WatchSnapshot(
      seq: (root["seq"] as? NSNumber)?.int64Value ?? 0,
      updatedAt: time(root["updatedAt"]),
      state: (root["state"] as? String).flatMap(State.init(rawValue:)) ?? .loading,
      unreachableSince: since.flatMap { $0.isEmpty ? nil : $0 },
      needs: wholeNumber(counts["needs"]),
      working: wholeNumber(counts["working"]),
      ready: wholeNumber(counts["ready"]),
      unsure: unsure?["locked"] as? String,
      waiting: (root["waiting"] as? [Any] ?? []).compactMap(question),
      workingRows: rows(root["working"]),
      readyRows: rows(root["ready"])
    )
  }

  private static func rows(_ value: Any?) -> [WatchPaneRow] {
    (value as? [Any] ?? []).compactMap { item in
      guard let row = item as? [String: Any], let name = row["name"] as? String, !name.isEmpty else { return nil }
      let open = row["open"] as? String
      return WatchPaneRow(name: name, at: time(row["at"]), open: open?.isEmpty == false ? open : nil)
    }
  }

  private static func question(_ value: Any) -> WatchQuestion? {
    guard let fields = value as? [String: Any], let from = fields["from"] as? String, !from.isEmpty else {
      return nil
    }
    return WatchQuestion(
      id: fields["id"] as? String ?? from,
      isTerminal: fields["kind"] as? String == "terminal",
      from: from,
      question: fields["question"] as? String ?? "",
      at: time(fields["at"]),
      quick: quick(fields["quick"]),
      options: answers(fields["options"]),
      reply: fields["reply"] as? Bool ?? false
    )
  }

  /// Exactly two usable buttons, or none: a card never offers half an answer.
  private static func quick(_ value: Any?) -> [WatchQuickAnswer] {
    let both = answers(value)
    return both.count == 2 ? both : []
  }

  private static func answers(_ value: Any?) -> [WatchQuickAnswer] {
    let list = value as? [Any] ?? []
    let answers = list.compactMap { item -> WatchQuickAnswer? in
      guard
        let fields = item as? [String: Any],
        let label = fields["label"] as? String, !label.isEmpty,
        let value = fields["value"] as? String, !value.isEmpty
      else { return nil }
      return WatchQuickAnswer(label: label, value: value, recommended: fields["recommended"] as? Bool ?? false)
    }
    // One that can't be read makes the whole set unsafe to offer: the
    // missing one might be the answer the person wanted.
    return answers.count == list.count ? answers : []
  }

  /// A whole count, or nil for null, a missing field or something that is not a number.
  private static func wholeNumber(_ value: Any?) -> Int? {
    // JSON's true and false also arrive as NSNumber; they are not counts.
    guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
    let double = number.doubleValue
    guard double.isFinite, double >= 0, double < 1_000_000 else { return nil }
    return Int(double)
  }

  /// Epoch milliseconds as a date; a missing time reads as "long ago".
  private static func time(_ value: Any?) -> Date {
    Date(timeIntervalSince1970: ((value as? NSNumber)?.doubleValue ?? 0) / 1000)
  }
}

// MARK: - What the views say

extension WatchSnapshot {
  /// True from the hour mark on.
  func isStale(now: Date) -> Bool {
    state == .ready && now.timeIntervalSince(updatedAt) >= WatchSnapshot.staleAfter
  }

  /// Whether the card may offer one-tap answers: only from fresh data.
  func canAnswer(now: Date) -> Bool {
    state == .ready && unreachableSince == nil && now.timeIntervalSince(updatedAt) < WatchSnapshot.answerWithin
  }

  /// Drawn in amber: over an hour old, or from a computer the iPhone can't reach.
  func isAmber(now: Date) -> Bool {
    state == .ready && (unreachableSince != nil || isStale(now: now))
  }

  /// "now", "3 min ago", "2 h ago", or "from 9:40". Nil while there is nothing to date.
  func ageText(now: Date) -> String? {
    guard state == .ready else { return nil }
    if let unreachableSince { return "from \(unreachableSince)" }
    let short = WatchAges.short(since: updatedAt, now: now)
    return short == "now" ? short : "\(short) ago"
  }

  /// Nothing waits on the person, and the iPhone vouched for that within the hour.
  func allClear(now: Date) -> Bool {
    state == .ready && needs == 0 && unsure == nil && !isAmber(now: now)
  }

  /// The count that needs you, or nil for a zero the iPhone no longer vouches for.
  func knownNeeds(now: Date) -> Int? {
    needs == 0 && !allClear(now: now) ? nil : needs
  }

  /// With no question left to show: why something may wait all the same, in
  /// place of "All clear". Nil when nothing does.
  func doubt(now: Date) -> String? {
    guard state == .ready else { return nil }
    if let unsure { return unsure }
    if needs == nil || unreachableSince != nil { return "Can't reach your computer" }
    if isStale(now: now) { return "Not up to date" }
    // The iPhone cuts the questions from a snapshot too big to send, but not their count.
    return waiting.isEmpty && needs != 0 ? "Open Pane to answer" : nil
  }

  /// "3 need you · 4 working", for the line above the time and for VoiceOver.
  /// Once the data is old its age takes the working count's place, so the
  /// line still fits above the time: "3 need you · 2 h ago".
  func datedSummary(now: Date) -> String {
    switch state {
    case .unpaired: return "No computer paired"
    case .loading: return "Open Pane on iPhone"
    case .ready:
      let known = knownNeeds(now: now).map { $0 == 0 ? "All clear" : ($0 == 1 ? "1 needs you" : "\($0) need you") }
      let first = known ?? doubt(now: now) ?? "Not up to date"
      let second = isAmber(now: now) ? ageText(now: now) : working.map { "\($0) working" }
      return [first, second].compactMap { $0 }.joined(separator: " · ")
    }
  }
}

enum WatchAges {
  /// "now", "9 min", "3 h", "1 day", "2 days": the rule the iPhone widgets use.
  static func short(since date: Date, now: Date) -> String {
    let elapsed = max(0, now.timeIntervalSince(date))
    if elapsed < 60 { return "now" }
    if elapsed < 3600 { return "\(Int(elapsed / 60)) min" }
    if elapsed < 86400 { return "\(Int(elapsed / 3600)) h" }
    let days = Int(elapsed / 86400)
    return days == 1 ? "1 day" : "\(days) days"
  }
}

/// A count as text; a dash for one the iPhone can't vouch for.
func watchCountText(_ count: Int?) -> String {
  count.map(String.init) ?? "–"
}

// MARK: - The saved file

/// The snapshot file in the app group the watch app shares with its
/// complications. The group has the same name as the iPhone's, but it is a
/// separate folder on the watch: nothing syncs between the two by itself.
enum WatchSnapshotStore {
  static let appGroup = "group.com.dcouple.pane.mobile"
  static let folder = "widgets"
  static let fileName = "snapshot.json"

  private static var file: URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup)?
      .appendingPathComponent(folder, isDirectory: true)
      .appendingPathComponent(fileName)
  }

  /// The saved snapshot, or the loading state when there is none it can read.
  static func load() -> WatchSnapshot {
    guard let file, let data = try? Data(contentsOf: file) else { return .loading }
    return WatchSnapshot.decode(data)
  }

  /// Replaces the file in one step, so a complication drawing at the same
  /// moment reads the old snapshot or the new one, never half of one.
  /// Returns false when the build has no access to the app group.
  @discardableResult
  static func save(_ json: String) -> Bool {
    guard let file else { return false }
    do {
      try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
      // Readable after the first unlock, so complications draw on a locked watch.
      try Data(json.utf8).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      return true
    } catch {
      return false
    }
  }
}

// MARK: - Sample data

/// Made-up data for the complication gallery, placeholders and debug builds.
/// It matches the approved drawings: 3 need you, 4 working, 1 ready.
enum WatchSample {
  static let updatedAt = Date(timeIntervalSince1970: 1_764_584_460)

  static func json(needs: Int = 3, updatedAt: Date = WatchSample.updatedAt) -> String {
    let at = Int(updatedAt.timeIntervalSince1970 * 1000)
    let waiting = [
      #"{"id":"h1:question:n1","kind":"approval","from":"Checkout redesign","question":"Q-41: Approve plan v2: retry queue with backoff","at":\#(at - 300_000),"choices":[],"quick":[{"label":"Deny","value":"deny"},{"label":"Approve","value":"approve","recommended":true}],"options":[{"label":"Approve","value":"approve","recommended":true},{"label":"Deny","value":"deny"}],"reply":false}"#,
      #"{"id":"h1:question:n2","kind":"approval","from":"Billing sprint 2","question":"Q-38: Which cache for invoice totals?","at":\#(at - 1_320_000),"choices":["Redis","In-memory","Skip caching"],"quick":[],"options":[{"label":"Redis","value":"choice:Redis","recommended":true},{"label":"In-memory","value":"choice:In-memory"},{"label":"Skip caching","value":"choice:Skip caching"}],"reply":false}"#,
      #"{"id":"h1:question:n3","kind":"approval","from":"release-notes","question":"Q-36: What should the changelog title be?","at":\#(at - 2_460_000),"choices":[],"quick":[],"options":[],"reply":true}"#,
    ].prefix(needs).joined(separator: ",")
    let working = [("invoice-pdf", 120_000), ("login-rate-limit", 840_000), ("search-filters", 1_500_000), ("docs-site", 2_700_000)]
      .map { #"{"name":"\#($0.0)","at":\#(at - $0.1),"open":"h1:pane:\#($0.0)"}"# }.joined(separator: ",")
    let ready = #"{"name":"search-index","at":\#(at - 3_600_000)}"#
    return #"{"version":1,"updatedAt":\#(at),"state":"ready","unreachable":null,"counts":{"all":9,"needs":\#(needs),"working":4,"ready":1},"waiting":[\#(waiting)],"working":[\#(working)],"ready":[\#(ready)]}"#
  }

  static func snapshot(needs: Int = 3) -> WatchSnapshot {
    WatchSnapshot.decode(Data(json(needs: needs).utf8))
  }
}
#endif
