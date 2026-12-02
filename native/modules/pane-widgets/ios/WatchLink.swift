import Foundation
import WatchConnectivity

/// Sends the status snapshot to Pane on a paired Apple Watch
/// (native/targets/watch), which draws its complications from it. The watch
/// has no token and never talks to a computer: this is its only data.
///
/// Each snapshot replaces the last one waiting to be delivered
/// (`updateApplicationContext`), so a watch out of range gets only the newest
/// when it is back. When the counts change and a Pane complication is on the
/// watch face, the snapshot is also sent ahead of the queue, which Apple
/// allows 50 times a day.
///
/// An app can have only one WatchConnectivity delegate; this is Pane's.
final class WatchLink: NSObject, WCSessionDelegate {
  static let shared = WatchLink()

  private let session: WCSession? = WCSession.isSupported() ? WCSession.default : nil
  private let lock = NSLock()
  /// The newest snapshot, kept so a watch that gets Pane later is sent it.
  private var latest: String?
  /// The counts in the last snapshot sent ahead of the queue.
  private var lastUrgentCounts: String?
  /// Callers waiting to learn whether a watch has Pane, until the session is active.
  private var waiting: [() -> Void] = []

  /// Call once, early: the watch's state is unknown until the session is active.
  func start() {
    guard let session, session.delegate == nil else { return }
    session.delegate = self
    session.activate()
  }

  /// Whether a paired watch has Pane installed. False until the session is active.
  var watchHasPane: Bool {
    guard let session, session.activationState == .activated else { return false }
    return session.isPaired && session.isWatchAppInstalled
  }

  /// Calls back once `watchHasPane` can be trusted: at once when the session
  /// is active (or the device has none), otherwise when activation finishes.
  /// Activation takes a moment after a cold launch, and answering "no watch"
  /// before it finishes would skip the snapshot for a watch that has Pane.
  /// It gives up after three seconds, so a caller is never left waiting.
  func whenKnown(_ done: @escaping () -> Void) {
    guard let session, session.activationState != .activated else { return done() }
    lock.lock()
    waiting.append(done)
    lock.unlock()
    // `start()` is normally called first; this covers a caller that beat it.
    start()
    DispatchQueue.global().asyncAfter(deadline: .now() + 3) { [weak self] in self?.answerWaiting() }
  }

  private func answerWaiting() {
    lock.lock()
    let callbacks = waiting
    waiting = []
    lock.unlock()
    callbacks.forEach { $0() }
  }

  func send(_ json: String) {
    lock.lock()
    latest = json
    lock.unlock()
    flush()
  }

  private func flush() {
    guard let session, watchHasPane else { return }
    lock.lock()
    defer { lock.unlock() }
    guard let json = latest else { return }
    let payload = ["snapshot": json]
    // Fails only when the watch went away between the check and the call, or
    // the snapshot is too large; the next snapshot tries again either way.
    try? session.updateApplicationContext(payload)

    let counts = WatchLink.counts(in: json)
    if counts != lastUrgentCounts, session.isComplicationEnabled, session.remainingComplicationUserInfoTransfers > 0 {
      lastUrgentCounts = counts
      session.transferCurrentComplicationUserInfo(payload)
    }
  }

  /// The snapshot's counts as text, to tell whether they changed.
  static func counts(in json: String) -> String? {
    guard
      let root = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any],
      let counts = root["counts"] as? [String: Any]
    else { return nil }
    return ["needs", "working", "ready"].map { "\(counts[$0] ?? "-")" }.joined(separator: "/")
  }

  // MARK: WCSessionDelegate

  func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
    answerWaiting()
    flush()
  }

  /// Pane was installed on the watch, or a watch was paired.
  func sessionWatchStateDidChange(_ session: WCSession) {
    flush()
  }

  func sessionDidBecomeInactive(_ session: WCSession) {}

  /// The person switched to another watch: connect to that one.
  func sessionDidDeactivate(_ session: WCSession) {
    session.activate()
  }
}
