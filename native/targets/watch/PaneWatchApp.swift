import SwiftUI
import WatchConnectivity
import WatchKit
import WidgetKit

/// Pane on the watch. The iPhone app sends the status snapshot it builds for
/// its own widgets (modules/pane-widgets/ios/WatchLink.swift); this app saves
/// it where the complications read it and shows the same counts.
@main
struct PaneWatchApp: App {
  @WKApplicationDelegateAdaptor(PaneWatchDelegate.self) private var delegate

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
  @Published var snapshot = WatchSnapshotStore.load()
}

final class PaneWatchDelegate: NSObject, WKApplicationDelegate, WCSessionDelegate {
  let model = PaneWatchModel()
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
    // or an answered question would come back. The iPhone stamps every
    // snapshot with the time it was built.
    guard snapshot.updatedAt >= WatchSnapshotStore.load().updatedAt else {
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
  /// `-paneDemo needs | clear | stale | loading | unpaired`.
  static func json(from arguments: [String]) -> String? {
    guard let flag = arguments.firstIndex(of: "-paneDemo"), arguments.indices.contains(flag + 1) else { return nil }
    switch arguments[flag + 1] {
    case "needs": return WatchSample.json(updatedAt: Date().addingTimeInterval(-60))
    case "clear": return WatchSample.json(needs: 0, updatedAt: Date())
    case "stale": return WatchSample.json(updatedAt: Date().addingTimeInterval(-2 * 3600))
    case "loading": return #"{"version":1,"state":"loading"}"#
    case "unpaired": return #"{"version":1,"state":"unpaired"}"#
    default: return nil
    }
  }
}
#endif
