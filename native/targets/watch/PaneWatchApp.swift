import SwiftUI
import WatchConnectivity
import WatchKit
import WidgetKit

/// Pane on the watch. The iPhone app sends the status snapshot it builds for
/// its own widgets (modules/pane-widgets/ios/WatchLink.swift); this app saves
/// it where the complications read it and shows the same counts. It also
/// holds the watch's only link back to the iPhone, so an answer tapped on the
/// Smart Stack card is sent from here (targets/_shared/WatchAnswer.swift).
@main
struct PaneWatchApp: App {
  @WKApplicationDelegateAdaptor(PaneWatchDelegate.self) private var delegate

  init() {
    // Set before anything else runs: the system may have started the app in
    // the background only to run an answer button's intent.
    WatchAnswerRoute.sender = { question, value, revision in
      await MainActor.run {
        let model = PaneWatchModel.shared
        model.sending = true
        model.say(value == "open" ? "Asking your iPhone…" : "Sending your answer…", .busy, for: nil)
      }
      let outcome = await PaneWatchDelegate.answer(question: question, value: value, revision: revision)
      await MainActor.run {
        let model = PaneWatchModel.shared
        model.sending = false
        model.answer = WatchAnswerRecord(question: question, outcome: outcome, at: Date())
        if outcome.sent {
          model.say("Answer sent", .good)
        } else if outcome.status == "opened" {
          model.say("Look at your iPhone", .good)
        } else {
          model.say(outcome.message.isEmpty ? "Not sent" : outcome.message, .bad, for: 10)
        }
        WKInterfaceDevice.current().play(outcome.sent || outcome.status == "opened" ? .success : .failure)
      }
      return outcome
    }
  }

  var body: some Scene {
    WindowGroup {
      #if DEBUG
      if ProcessInfo.processInfo.arguments.contains("-paneGallery") {
        ComplicationGallery()
      } else {
        HomeView(model: delegate.model)
      }
      #else
      HomeView(model: delegate.model)
      #endif
    }
  }
}

/// The snapshot the screens draw, kept on the main thread.
final class PaneWatchModel: ObservableObject {
  /// One for the app: the answer route starts outside any view.
  static let shared = PaneWatchModel()

  @Published var snapshot = WatchSnapshotStore.load()
  /// An answer is on its way to the iPhone.
  @Published var sending = false
  /// The last answer tapped and what became of it.
  @Published var answer = WatchAnswerStore.load()
  /// The line pinned to the bottom of every screen: what the last tap is
  /// doing or what became of it. No tap in the app is without one.
  @Published var flash: WatchFlash?
  /// The iPhone is in reach of the watch.
  @Published var reachable = false

  /// Shows `text` at the bottom of the screen, for `seconds` or until the
  /// next line replaces it. Main thread only.
  func say(_ text: String, _ tone: WatchFlash.Tone, for seconds: TimeInterval? = 6) {
    let flash = WatchFlash(text: text, tone: tone)
    self.flash = flash
    guard let seconds else { return }
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
      if self?.flash == flash { self?.flash = nil }
    }
  }

  /// Sends `value` for a question, or `open` for a Pane, exactly as the
  /// Smart Stack card's button does. Main thread only.
  func send(_ value: String, to id: String, revision: Int? = nil) {
    WatchLog.note("tap: \(value.hasPrefix("text:") ? "text" : value) for \(id)")
    guard !sending else { return say("Still sending the last one…", .busy) }
    WKInterfaceDevice.current().play(.click)
    // Said here too, before the task starts: the tap must show at once.
    say(value == "open" ? "Asking your iPhone…" : "Sending your answer…", .busy, for: nil)
    Task { await PaneAnswerIntent.run(question: id, value: value, revision: revision) }
  }

  /// Checks the link to the iPhone and says what it found. Main thread only.
  func checkLink() {
    WatchLog.note("tap: check the iPhone link")
    WKInterfaceDevice.current().play(.click)
    say("Checking your iPhone…", .busy, for: nil)
    Task {
      let result = await PaneWatchDelegate.ping()
      await MainActor.run { PaneWatchModel.shared.say(result.text, result.ok ? .good : .bad, for: 10) }
    }
  }
}

/// One line at the bottom of the screen.
struct WatchFlash: Equatable {
  /// `busy` draws a spinner; `plain` is a fact that is neither good nor bad.
  enum Tone { case busy, good, bad, plain }

  var text: String
  var tone: Tone
  /// Two lines with the same words are still two lines.
  var id = UUID()
}

final class PaneWatchDelegate: NSObject, WKApplicationDelegate, WCSessionDelegate {
  let model = PaneWatchModel.shared
  /// Background wake-ups the system is waiting for us to finish. Main thread only.
  private var pendingTasks: [WKWatchConnectivityRefreshBackgroundTask] = []

  func applicationDidFinishLaunching() {
    #if DEBUG
    // A simulator has no iPhone to send anything: `-paneDemo <state>` loads
    // made-up data so the screens and complications have something to draw.
    if let demo = PaneWatchDemo.json(from: ProcessInfo.processInfo.arguments) {
      save(demo, snapshot: WatchSnapshot.decode(Data(demo.utf8)))
    }
    #endif
    guard WCSession.isSupported() else {
      WatchLog.note("launch: this watch has no link to an iPhone")
      return
    }
    WatchLog.note("launch: starting the link to the iPhone")
    WCSession.default.delegate = self
    WCSession.default.activate()
    #if DEBUG
    // `-paneAnswer <value>` taps the top question's button with that value at
    // launch, and `-paneCheck` taps "Check my iPhone", to check the hop to
    // the iPhone without a finger. Both make the call their button makes.
    let arguments = ProcessInfo.processInfo.arguments
    if let flag = arguments.firstIndex(of: "-paneAnswer"), arguments.indices.contains(flag + 1), let top = WatchSnapshotStore.load().waiting.first {
      model.send(arguments[flag + 1], to: top.id)
    }
    if arguments.contains("-paneCheck") { model.checkLink() }
    #endif
  }

  // MARK: Answers

  /// Sends one answer to the iPhone and waits for what became of it. Nothing
  /// is queued: with the iPhone out of reach the answer is not sent at all,
  /// because one delivered hours later could approve something the person
  /// has since thought better of.
  static func answer(question: String, value: String, revision: Int?) async -> WatchAnswerOutcome {
    WatchLog.note("send: checking the link")
    guard await linkReady() else { return .unreachable }
    // The buttons go away with old data, but a dimmed screen may still show them.
    guard value == "open" || WatchSnapshotStore.load().canAnswer(now: Date()) else { return .outdated }
    let session = WCSession.default
    var answer = ["token": UUID().uuidString, "question": question, "value": value]
    if let revision { answer["revision"] = String(revision) }
    let message: [String: Any] = ["answer": answer]
    WatchLog.note("send: handed to the iPhone, waiting for its reply")
    return await withCheckedContinuation { continuation in
      let once = Once(continuation)
      session.sendMessage(message, replyHandler: { reply in
        WatchLog.note("send: the iPhone replied \(reply["status"] as? String ?? "without a status")")
        guard let status = reply["status"] as? String else { return once.resume(.noReply) }
        once.resume(WatchAnswerOutcome(status: status, message: reply["message"] as? String ?? ""))
      }, errorHandler: { error in
        // The message never left, or the iPhone went away before replying.
        let code = (error as? WCError)?.code
        WatchLog.note("send: failed, \(describe(error))")
        once.resume(code == .notReachable || code == .companionAppNotInstalled ? .unreachable : .noReply)
      })
      // The iPhone answers within 25 seconds (WatchLink.swift); past that, stop waiting.
      DispatchQueue.global().asyncAfter(deadline: .now() + 30) {
        once.resume(.noReply) { WatchLog.note("send: no reply from the iPhone in 30 seconds") }
      }
    }
  }

  /// Waits up to three seconds for the link: a launch for a card's button
  /// reaches here before the session is up. False when the iPhone is out of
  /// reach, with the reason in the log.
  private static func linkReady() async -> Bool {
    guard WCSession.isSupported() else {
      WatchLog.note("link: this watch has no link to an iPhone")
      return false
    }
    let session = WCSession.default
    for _ in 0..<30 where !(session.activationState == .activated && session.isReachable) {
      try? await Task.sleep(nanoseconds: 100_000_000)
    }
    if session.activationState == .activated && session.isReachable { return true }
    WatchLog.note("link: not ready, \(linkState())")
    return false
  }

  /// The link's state in words, for the log and the Status screen.
  static func linkState() -> String {
    guard WCSession.isSupported() else { return "no link on this watch" }
    let session = WCSession.default
    let active: String
    switch session.activationState {
    case .activated: active = "started"
    case .inactive: active = "starting"
    default: active = "not started"
    }
    return "link \(active), iPhone \(session.isReachable ? "in reach" : "out of reach"), Pane \(session.isCompanionAppInstalled ? "installed" : "not installed") on the iPhone"
  }

  private static func describe(_ error: Error) -> String {
    let error = error as NSError
    return "\(error.domain) \(error.code): \(error.localizedDescription)"
  }

  /// Asks the iPhone app for a one-word reply, which it gives without its
  /// JavaScript: it tells a dead link from an app that is slow to start.
  static func ping() async -> (ok: Bool, text: String) {
    guard await linkReady() else { return (false, "iPhone not reachable. Bring it near, unlocked once since it restarted.") }
    let started = Date()
    return await withCheckedContinuation { continuation in
      let once = FirstOnly()
      let finish: (Bool, String) -> Void = { ok, text in
        guard once.take() else { return }
        WatchLog.note("check: \(text)")
        continuation.resume(returning: (ok, text))
      }
      WCSession.default.sendMessage(["ping": true], replyHandler: { reply in
        let seconds = String(format: "%.1f", Date().timeIntervalSince(started))
        if reply["status"] as? String == "pong" {
          finish(true, "Pane on your iPhone answered in \(seconds) s.")
        } else {
          // An iPhone app from before this check answers "refused" to anything it does not know.
          finish(true, "Your iPhone answered in \(seconds) s. Update Pane there for the newest watch support.")
        }
      }, errorHandler: { error in
        finish(false, "Your iPhone did not answer: \(describe(error))")
      })
      DispatchQueue.global().asyncAfter(deadline: .now() + 15) { finish(false, "Your iPhone did not answer in 15 seconds.") }
    }
  }

  /// True for the first caller only: a reply, an error and a timeout race.
  private final class FirstOnly: @unchecked Sendable {
    private let lock = NSLock()
    private var taken = false

    func take() -> Bool {
      lock.lock()
      defer { lock.unlock() }
      if taken { return false }
      taken = true
      return true
    }
  }

  /// Resumes a continuation the first time only: the reply, the error and the
  /// timeout race, and a continuation resumed twice is a crash.
  private final class Once {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<WatchAnswerOutcome, Never>?

    init(_ continuation: CheckedContinuation<WatchAnswerOutcome, Never>) {
      self.continuation = continuation
    }

    /// `first` runs only when this call is the one that resumed it.
    func resume(_ outcome: WatchAnswerOutcome, first: (() -> Void)? = nil) {
      lock.lock()
      let waiting = continuation
      continuation = nil
      lock.unlock()
      guard let waiting else { return }
      first?()
      waiting.resume(returning: outcome)
    }
  }

  /// The system woke the app because the iPhone sent something.
  func handle(_ backgroundTasks: Set<WKRefreshBackgroundTask>) {
    for task in backgroundTasks {
      if let task = task as? WKWatchConnectivityRefreshBackgroundTask {
        pendingTasks.append(task)
      } else {
        task.setTaskCompletedWithSnapshot(false)
      }
    }
    finishTasksWhenDelivered()
    // Never hold a wake-up open: the system budgets them.
    DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in self?.finishTasks() }
  }

  private func finishTasksWhenDelivered() {
    guard !pendingTasks.isEmpty else { return }
    let session = WCSession.default
    if session.activationState == .activated && !session.hasContentPending {
      finishTasks()
    }
  }

  private func finishTasks() {
    pendingTasks.forEach { $0.setTaskCompletedWithSnapshot(false) }
    pendingTasks = []
  }

  /// Saves a snapshot, redraws the complications and updates the screens.
  private func save(_ json: String, snapshot: WatchSnapshot) {
    WatchSnapshotStore.save(json)
    WidgetCenter.shared.reloadAllTimelines()
    DispatchQueue.main.async {
      self.model.snapshot = snapshot
      self.finishTasksWhenDelivered()
    }
  }

  private func receive(_ payload: [String: Any]) {
    // The iPhone sends the snapshot as JSON text under this one key.
    guard let json = payload["snapshot"] as? String else { return }
    let snapshot = WatchSnapshot.decode(Data(json.utf8))
    // The same snapshot can arrive twice, by two routes and out of order (the
    // ahead-of-queue send, then the application context, which is also
    // replayed at every launch). An older one must never replace a newer one,
    // or an answered question would come back. The iPhone numbers every
    // snapshot it sends, rising. A saved number far ahead of this watch's
    // clock is not to be trusted (the numbers start from the phone's clock),
    // so it never blocks anything.
    let saved = WatchSnapshotStore.load().seq
    let ahead = Int64((Date().timeIntervalSince1970 + 3600) * 1000)
    guard snapshot.seq >= saved || saved > ahead else {
      WatchLog.note("status: an older one arrived and was ignored")
      DispatchQueue.main.async { self.finishTasksWhenDelivered() }
      return
    }
    WatchLog.note("status: received (\(snapshot.state.rawValue), \(snapshot.waiting.count) waiting)")
    save(json, snapshot: snapshot)
  }

  // MARK: WCSessionDelegate

  func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
    // What the iPhone sent last while this app was not running.
    WatchLog.note("link: \(PaneWatchDelegate.linkState())\(error.map { ", error \($0.localizedDescription)" } ?? "")")
    let latest = session.receivedApplicationContext
    if !latest.isEmpty { receive(latest) }
    let reachable = session.isReachable
    DispatchQueue.main.async {
      self.model.reachable = reachable
      self.finishTasksWhenDelivered()
    }
  }

  func sessionReachabilityDidChange(_ session: WCSession) {
    let reachable = session.isReachable
    WatchLog.note("link: iPhone \(reachable ? "in reach" : "out of reach")")
    DispatchQueue.main.async { self.model.reachable = reachable }
  }

  func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
    receive(applicationContext)
  }

  /// A count changed while a Pane complication is on the face: the iPhone
  /// sends these ahead of the queue.
  func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
    receive(userInfo)
  }
}

#if DEBUG
enum PaneWatchDemo {
  /// `-paneDemo needs | aging | clear | stale | loading | unpaired`. `aging` is
  /// twenty minutes old: still shown, but too old for one-tap answers.
  static func json(from arguments: [String]) -> String? {
    guard let flag = arguments.firstIndex(of: "-paneDemo"), arguments.indices.contains(flag + 1) else { return nil }
    switch arguments[flag + 1] {
    case "needs": return WatchSample.json(updatedAt: Date().addingTimeInterval(-60))
    case "aging": return WatchSample.json(updatedAt: Date().addingTimeInterval(-20 * 60))
    case "clear": return WatchSample.json(needs: 0, updatedAt: Date())
    case "stale": return WatchSample.json(updatedAt: Date().addingTimeInterval(-2 * 3600))
    case "loading": return #"{"version":1,"state":"loading"}"#
    case "unpaired": return #"{"version":1,"state":"unpaired"}"#
    default: return nil
    }
  }
}
#endif
