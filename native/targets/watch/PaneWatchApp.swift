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
    WatchAnswerRoute.sender = { question, value in
      await MainActor.run { PaneWatchModel.shared.sending = true }
      let outcome = await PaneWatchDelegate.answer(question: question, value: value)
      await MainActor.run {
        PaneWatchModel.shared.sending = false
        PaneWatchModel.shared.answer = WatchAnswerRecord(question: question, outcome: outcome, at: Date())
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
    guard WCSession.isSupported() else { return }
    WCSession.default.delegate = self
    WCSession.default.activate()
    #if DEBUG
    // `-paneAnswer <value>` taps the top question's button with that value at
    // launch, to check the hop to the iPhone without a finger.
    let arguments = ProcessInfo.processInfo.arguments
    if let flag = arguments.firstIndex(of: "-paneAnswer"), arguments.indices.contains(flag + 1), let top = WatchSnapshotStore.load().waiting.first {
      let value = arguments[flag + 1]
      Task {
        _ = try? await PaneAnswerIntent(question: top.id, value: value).perform()
        let record = WatchAnswerStore.load()
        NSLog("[pane-watch] -paneAnswer %@: %@ %@", value, record?.outcome.status ?? "no record", record?.outcome.message ?? "")
      }
    }
    #endif
  }

  // MARK: Answers

  /// Sends one answer to the iPhone and waits for what became of it. Nothing
  /// is queued: with the iPhone out of reach the answer is not sent at all,
  /// because one delivered hours later could approve something the person
  /// has since thought better of.
  static func answer(question: String, value: String) async -> WatchAnswerOutcome {
    guard WCSession.isSupported() else { return .unreachable }
    let session = WCSession.default
    // A background launch for a button reaches here before the session is up.
    for _ in 0..<50 where !(session.activationState == .activated && session.isReachable) {
      try? await Task.sleep(nanoseconds: 100_000_000)
    }
    guard session.activationState == .activated, session.isReachable else { return .unreachable }
    let message: [String: Any] = ["answer": ["token": UUID().uuidString, "question": question, "value": value]]
    return await withCheckedContinuation { continuation in
      let once = Once(continuation)
      session.sendMessage(message, replyHandler: { reply in
        guard let status = reply["status"] as? String else { return once.resume(.noReply) }
        once.resume(WatchAnswerOutcome(status: status, message: reply["message"] as? String ?? ""))
      }, errorHandler: { error in
        // The message never left, or the iPhone went away before replying.
        let code = (error as? WCError)?.code
        once.resume(code == .notReachable || code == .companionAppNotInstalled ? .unreachable : .noReply)
      })
      // The iPhone answers within 25 seconds (WatchLink.swift); past that, stop waiting.
      DispatchQueue.global().asyncAfter(deadline: .now() + 30) { once.resume(.noReply) }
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

    func resume(_ outcome: WatchAnswerOutcome) {
      lock.lock()
      let waiting = continuation
      continuation = nil
      lock.unlock()
      waiting?.resume(returning: outcome)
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
      DispatchQueue.main.async { self.finishTasksWhenDelivered() }
      return
    }
    save(json, snapshot: snapshot)
  }

  // MARK: WCSessionDelegate

  func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
    // What the iPhone sent last while this app was not running.
    let latest = session.receivedApplicationContext
    if !latest.isEmpty { receive(latest) }
    DispatchQueue.main.async { self.finishTasksWhenDelivered() }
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
