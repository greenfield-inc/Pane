// Watch only: see the note at the top of WatchSnapshot.swift.
#if os(watchOS)
import AppIntents
import Foundation
import WidgetKit

// Answering from the watch. A button on the Smart Stack card runs
// `PaneAnswerIntent`, which opens the watch app and sends the answer from
// there. The watch has no token: the answer goes to the iPhone, which sends
// it to the computer and says what happened
// (modules/pane-widgets/ios/WatchLink.swift). Nothing is queued: an answer
// that can't be sent now is not sent, and the watch says so.

/// What became of a tap, in the iPhone's words (`NotifySendResult` in
/// native/src/features/notify/notifyActions.ts).
struct WatchAnswerOutcome: Equatable {
  /// "sent", or one of the ways it wasn't: "retry", "refused", "unconfirmed".
  var status: String
  var message: String

  var sent: Bool { status == "sent" }

  /// The outcome in the card's one line of about twenty characters. The
  /// watch app, which the tap opened, shows `message` in full.
  var short: String {
    if self == .unreachable { return "iPhone not reachable" }
    if self == .outdated { return "Out of date. Not sent" }
    switch status {
    case "sent": return "Sent"
    case "opened": return "Look at your iPhone"
    case "unconfirmed": return "Check your iPhone"
    // The computer's reason (already answered, withdrawn) is in the app, which a tap opens.
    case "refused": return "Not sent. Tap for why."
    default: return "Not sent. Try again."
    }
  }

  static let unreachable = WatchAnswerOutcome(status: "retry", message: "iPhone not reachable. Not sent.")
  static let outdated = WatchAnswerOutcome(status: "retry", message: "This question may be out of date. Not sent. Answer on your iPhone.")
  static let noReply = WatchAnswerOutcome(status: "unconfirmed", message: "May have been sent. Check your iPhone.")
  /// The tap ran where there is no link to the iPhone: the answer is one tap away in the app.
  static let needsApp = WatchAnswerOutcome(status: "retry", message: "Not sent. Tap to open Pane.")
}

/// The last tap and its outcome, saved beside the snapshot so the card can
/// show it: the snapshot still lists a question for a moment after its answer
/// was sent, and a tap that failed has to say so.
struct WatchAnswerRecord: Equatable {
  var question: String
  var outcome: WatchAnswerOutcome
  var at: Date

  /// A sent answer hides its question until the iPhone's next snapshot drops
  /// it. Should it never be dropped (the answer did not take after all), the
  /// question comes back.
  static let hidesFor: TimeInterval = 10 * 60
  /// A failure is news for a short while, then the card is the question again.
  static let saysFor: TimeInterval = 2 * 60

  func hides(_ id: String, now: Date) -> Bool {
    outcome.sent && question == id && now.timeIntervalSince(at) < WatchAnswerRecord.hidesFor
  }

  /// The computer refused the last tap on this question (already answered,
  /// withdrawn, changed), so another tap would be refused too: the card drops
  /// its buttons until the iPhone's next snapshot drops the question.
  func refused(_ id: String, now: Date) -> Bool {
    outcome.status == "refused" && question == id && now.timeIntervalSince(at) < WatchAnswerRecord.hidesFor
  }

  /// What went wrong with the last tap on this question, while it is news.
  func failure(for id: String, now: Date) -> String? {
    guard !outcome.sent, question == id, now.timeIntervalSince(at) < WatchAnswerRecord.saysFor else { return nil }
    return outcome.short
  }
}

enum WatchAnswerStore {
  private static var file: URL? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: WatchSnapshotStore.appGroup)?
      .appendingPathComponent(WatchSnapshotStore.folder, isDirectory: true)
      .appendingPathComponent("answer.json")
  }

  static func load() -> WatchAnswerRecord? {
    guard
      let file, let data = try? Data(contentsOf: file),
      let fields = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      let question = fields["question"] as? String,
      let status = fields["status"] as? String,
      let at = (fields["at"] as? NSNumber)?.doubleValue
    else { return nil }
    return WatchAnswerRecord(
      question: question,
      outcome: WatchAnswerOutcome(status: status, message: fields["message"] as? String ?? ""),
      at: Date(timeIntervalSince1970: at / 1000)
    )
  }

  static func save(_ record: WatchAnswerRecord) {
    guard let file else { return }
    let fields: [String: Any] = [
      "question": record.question,
      "status": record.outcome.status,
      "message": record.outcome.message,
      "at": Int(record.at.timeIntervalSince1970 * 1000),
    ]
    guard let data = try? JSONSerialization.data(withJSONObject: fields) else { return }
    try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }
}

/// How an answer leaves the watch. Only the watch app has the link to the
/// iPhone, so it sets `sender` when it starts. Where it is nil (the widget
/// extension), nothing can be sent and the tap says to open the app.
enum WatchAnswerRoute {
  static var sender: ((_ question: String, _ value: String, _ revision: Int?) async -> WatchAnswerOutcome)?

  static func send(question: String, value: String, revision: Int?) async -> WatchAnswerOutcome {
    guard let sender else {
      WatchLog.note("no link to the iPhone here (not the watch app): tap not sent")
      return .needsApp
    }
    return await sender(question, value, revision)
  }
}

/// One tap on an answer button. A widget's button normally runs its intent
/// inside the widget extension, which has no link to the iPhone; only the
/// watch app has one. watchOS has no way to run a widget's intent in the app
/// in the background short of calling it audio playback (`LiveActivityIntent`,
/// the usual way on iPhone, does not exist on the watch). So the tap opens
/// the app, the one documented route that runs the intent there, and the app
/// sends the answer at once and shows what became of it: one tap, no second.
struct PaneAnswerIntent: AppIntent {
  static let title: LocalizedStringResource = "Answer in Pane"
  static let isDiscoverable = false
  // The intent runs in the watch app, in front. `openAppWhenRun` is the
  // spelling watchOS 11 to 25 reads; watchOS 26 deprecates it for
  // `supportedModes`, so both are given.
  static let openAppWhenRun = true
  @available(watchOS 26.0, *)
  static var supportedModes: IntentModes { .foreground(.immediate) }

  /// The question's id in the snapshot.
  @Parameter(title: "Question") var question: String
  /// The tapped button's value from the snapshot's `quick` list.
  @Parameter(title: "Answer") var value: String

  init() {}

  init(question: String, value: String) {
    self.question = question
    self.value = value
  }

  func perform() async throws -> some IntentResult {
    WatchLog.note("card button: \(value) for \(question)")
    await PaneAnswerIntent.run(question: question, value: value)
    return .result()
  }

  /// Sends one answer and saves what became of it. The card's button comes
  /// here through `perform`; the watch app's own buttons call it directly.
  static func run(question: String, value: String, revision: Int? = nil) async {
    let outcome = await WatchAnswerRoute.send(question: question, value: value, revision: revision)
    WatchLog.note("outcome: \(outcome.status) \(outcome.message)")
    WatchAnswerStore.save(WatchAnswerRecord(question: question, outcome: outcome, at: Date()))
    // The system redraws the widget whose button was tapped; this covers the
    // other shapes and a tap made in the app.
    WidgetCenter.shared.reloadAllTimelines()
  }
}
#endif
