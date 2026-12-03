import Foundation
import WatchConnectivity

/// Pane's link to its app on a paired Apple Watch (native/targets/watch).
///
/// Out: the status snapshot, cut down to what the watch draws. The watch has
/// no token and never talks to a computer: this is its only data. Each
/// snapshot replaces the last one waiting to be delivered
/// (`updateApplicationContext`), so a watch out of range gets only the newest
/// when it is back. When what the watch face shows changes and a Pane
/// complication is on it, the snapshot is also sent ahead of the queue, which
/// Apple allows 50 times a day.
///
/// In: an answer tapped on the watch. It is held here until the app's
/// JavaScript has sent it to the computer (src/features/watch), and the watch
/// is then told what happened. Nothing is kept for later: a tap that could
/// not be sent now is never sent.
///
/// An app can have only one WatchConnectivity delegate; this is Pane's.
final class WatchLink: NSObject, WCSessionDelegate {
  static let shared = WatchLink()

  private let session: WCSession? = WCSession.isSupported() ? WCSession.default : nil
  private let lock = NSLock()
  /// The newest snapshot as the watch gets it, kept so a watch that gets Pane later is sent it.
  private var latest: String?
  /// What the watch face showed in `latest`: the counts and the top question.
  private var latestFace: String?
  /// Callers waiting to learn whether a watch has Pane, until the session is active.
  private var waiting: [() -> Void] = []

  /// An answer from the watch that has no result yet.
  private struct Tap {
    let question: String
    let value: String
    let reply: ([String: Any]) -> Void
    /// The JavaScript side has it: from here on it may reach the computer.
    var taken = false
  }
  private var taps: [String: Tap] = [:]
  /// Called when a tap arrives, to wake the JavaScript side.
  var onAnswer: (() -> Void)?

  private static let defaults = UserDefaults.standard
  private static let numberKey = "pane.watch.sendNumber"
  private static let faceKey = "pane.watch.urgentFace"
  /// How long the watch waits for a result. The phone's own send gives up after 15 seconds.
  private static let tapTimeout: TimeInterval = 25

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
    // Activation may have finished between the check and the append.
    if session.activationState == .activated { return answerWaiting() }
    DispatchQueue.global().asyncAfter(deadline: .now() + 3) { [weak self] in self?.answerWaiting() }
  }

  private func answerWaiting() {
    lock.lock()
    let callbacks = waiting
    waiting = []
    lock.unlock()
    callbacks.forEach { $0() }
  }

  // MARK: Snapshot out

  func send(_ json: String) {
    guard let cut = WatchLink.forWatch(json, number: WatchLink.nextNumber()) else {
      NSLog("[watch] The snapshot was not sent to the watch: it is not the JSON the widgets use. The watch keeps its last one.")
      return
    }
    lock.lock()
    latest = cut.json
    latestFace = cut.face
    lock.unlock()
    flush()
  }

  private func flush() {
    guard let session, watchHasPane else { return }
    lock.lock()
    defer { lock.unlock() }
    guard let json = latest else { return }
    let payload = ["snapshot": json]
    do {
      try session.updateApplicationContext(payload)
    } catch {
      // The watch went away between the check and the call, or the snapshot is too large.
      NSLog("[watch] The snapshot was not sent to the watch (\(error.localizedDescription)). The watch keeps its last one and says how old it is; the next snapshot is tried again.")
    }

    // Kept across launches: a background launch with nothing new must not spend one of the 50.
    if latestFace != WatchLink.defaults.string(forKey: WatchLink.faceKey), session.isComplicationEnabled, session.remainingComplicationUserInfoTransfers > 0 {
      WatchLink.defaults.set(latestFace, forKey: WatchLink.faceKey)
      session.transferCurrentComplicationUserInfo(payload)
    }
  }

  /// A number that rises with every snapshot sent, so the watch can tell an
  /// older one that arrives late. It starts from the clock, so it keeps rising
  /// after Pane is reinstalled; it never depends on the clock going forwards.
  private static func nextNumber() -> Int64 {
    let last = (defaults.object(forKey: numberKey) as? NSNumber)?.int64Value ?? 0
    let next = max(Int64(Date().timeIntervalSince1970 * 1000), last + 1)
    defaults.set(NSNumber(value: next), forKey: numberKey)
    return next
  }

  /// The snapshot with only the fields the watch reads
  /// (native/targets/_shared/WatchSnapshot.swift), and what its face shows.
  /// The rest (every Pane's name and link, each computer's history) stays on
  /// the phone (links, computers, history, all but six Panes of a kind): the
  /// watch has no use for it, and a smaller message is surer
  /// to fit WatchConnectivity's limit.
  static func forWatch(_ json: String, number: Int64) -> (json: String, face: String)? {
    guard let root = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] else { return nil }
    var cut: [String: Any] = ["seq": NSNumber(value: number)]
    for key in ["version", "updatedAt", "state"] { cut[key] = root[key] }
    if let unreachable = root["unreachable"] as? [String: Any] { cut["unreachable"] = ["since": unreachable["since"] ?? ""] }
    let counts = root["counts"] as? [String: Any] ?? [:]
    cut["counts"] = ["needs": counts["needs"] ?? NSNull(), "working": counts["working"] ?? NSNull(), "ready": counts["ready"] ?? NSNull()]
    let waiting = (root["waiting"] as? [[String: Any]] ?? []).map { question -> [String: Any] in
      var kept: [String: Any] = [:]
      for key in ["id", "kind", "from", "question", "at", "quick", "options", "reply"] { kept[key] = question[key] }
      return kept
    }
    cut["waiting"] = waiting
    // The watch app's Recents: a name and a time for the first few Panes of each kind.
    for key in ["working", "ready"] {
      cut[key] = (root[key] as? [[String: Any]] ?? []).prefix(6).map { row in
        ["name": row["name"] ?? "", "at": row["at"] ?? 0, "open": WatchLink.openValue(row["link"] as? String)]
      }
    }
    guard let data = try? JSONSerialization.data(withJSONObject: cut), let text = String(data: data, encoding: .utf8) else { return nil }
    let face = ["needs", "working", "ready"].map { "\(counts[$0] ?? "-")" }.joined(separator: "/") + "/" + (waiting.first?["id"] as? String ?? "")
    return (text, face)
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

  // MARK: Answers in

  /// The taps still waiting for a result, for the JavaScript side to send.
  func takeAnswers() -> [[String: String]] {
    lock.lock()
    defer { lock.unlock() }
    for token in taps.keys { taps[token]?.taken = true }
    return taps.map { ["token": $0.key, "question": $0.value.question, "value": $0.value.value] }
  }

  /// Tells the watch what became of a tap. Does nothing for one already told.
  func finish(_ token: String, status: String, message: String) {
    lock.lock()
    let tap = taps.removeValue(forKey: token)
    lock.unlock()
    tap?.reply(["status": status, "message": message])
  }

  private func expire(_ token: String) {
    lock.lock()
    let taken = taps[token]?.taken
    lock.unlock()
    guard let taken else { return }
    if taken {
      finish(token, status: "unconfirmed", message: "Your answer may have been sent. Check the question on your iPhone.")
    } else {
      // Nothing took it, so nothing will send it later.
      finish(token, status: "retry", message: "Not sent: Pane on your iPhone didn't respond. Open Pane there, then try again.")
    }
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

  /// The watch sent an answer and waits for the result. The system launches
  /// Pane in the background for this when it is not running.
  func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
    // Launched in the background for this message: nothing has started JavaScript yet.
    DispatchQueue.main.async { PaneBackgroundStart.startIfNeeded() }
    // The watch app's Status screen checks the link: answered here, without
    // JavaScript, so it tells a dead link from an app that is slow to start.
    if message["ping"] != nil {
      NSLog("[watch] The watch checked the link. JavaScript is %@.", onAnswer == nil ? "not listening yet" : "listening")
      return replyHandler(["status": "pong", "listening": onAnswer != nil])
    }
    guard
      let answer = message["answer"] as? [String: Any],
      let token = answer["token"] as? String, !token.isEmpty,
      let question = answer["question"] as? String,
      let value = answer["value"] as? String
    else {
      return replyHandler(["status": "refused", "message": "Not sent: update Pane on your iPhone, then try again."])
    }
    lock.lock()
    let known = taps[token] != nil
    if !known { taps[token] = Tap(question: question, value: value, reply: replyHandler) }
    lock.unlock()
    // The same tap delivered twice is one tap: the first delivery's reply answers it.
    if known { return }
    NSLog("[watch] A tap arrived from the watch (%@). JavaScript is %@.", value.hasPrefix("text:") ? "text" : value.hasPrefix("choice:") ? "choice" : value, onAnswer == nil ? "not listening yet" : "listening")
    onAnswer?()
    DispatchQueue.global().asyncAfter(deadline: .now() + WatchLink.tapTimeout) { [weak self] in self?.expire(token) }
  }

  func sessionDidBecomeInactive(_ session: WCSession) {}

  /// The person switched to another watch: connect to that one.
  func sessionDidDeactivate(_ session: WCSession) {
    session.activate()
  }
}
