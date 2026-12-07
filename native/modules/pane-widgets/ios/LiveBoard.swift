import ActivityKit
import ExpoModulesCore
import Foundation
import UIKit

/// Starts, updates and ends the Live Activity board (the live-activity plan's
/// L1). JavaScript decides what the board shows and when
/// (native/src/features/liveBoard); this only carries it out, and reports back
/// what happened to the board while JavaScript was not watching: swiped away
/// by the person, or ended by iOS (the 8-hour limit, Live Activities turned
/// off).
///
/// It also collects the activity's push tokens, which computers will need to
/// update the board (L4) and to start one (L5) with Pane closed. They are kept
/// in memory only, and logged without their value.
final class LiveBoard {
  static let shared = LiveBoard()

  /// Told when a push token arrives or changes. Carries nothing: JavaScript
  /// asks for the tokens, as it asks for the watch's answers.
  var onToken: (() -> Void)?

  private let lock = NSLock()
  /// How the board ended since JavaScript last asked: "dismissed" or "system".
  private var pendingEnd: String?
  /// Boards this app ended itself: their later "ended" and "dismissed" are not news.
  private var endedByApp = Set<String>()
  /// Boards whose state and token updates are being followed.
  private var watched = Set<String>()
  /// Each board's update token by its id: only the board that is up has a live one.
  private var activityTokens: [String: String] = [:]
  private var startToken: String?
  private var started = false

  /// The board this phone shows, kept across launches so a board that went
  /// while Pane was not running is noticed at the next launch.
  private enum Saved {
    static let id = "pane.liveBoard.id"
    static let startedAt = "pane.liveBoard.startedAt"
  }

  /// iOS ends an activity by itself after 8 hours.
  private static let systemLimit: TimeInterval = 8 * 60 * 60

  /// Whether this phone can show a board at all: an iPhone (iPad has no
  /// Live Activities) on iOS 17 or later, where the widget extension that
  /// draws the board runs (native/targets/widgets, deploymentTarget 17.0).
  static var supported: Bool {
    guard #available(iOS 17.0, *) else { return false }
    return UIDevice.current.userInterfaceIdiom == .phone
  }

  /// Why iOS will not show a board now: "system" when Live Activities are
  /// turned off for Pane in iOS Settings, nil when it will.
  static var blockedBy: String? {
    ActivityAuthorizationInfo().areActivitiesEnabled ? nil : "system"
  }

  /// Follows the boards already up (from an earlier launch, or started by a
  /// computer) and the start token. Safe to call more than once.
  func start() {
    lock.lock()
    let first = !started
    started = true
    lock.unlock()
    guard first else { return }
    for activity in Activity<PaneBoardAttributes>.activities { watch(activity) }
    Task { [weak self] in
      for await activity in Activity<PaneBoardAttributes>.activityUpdates { self?.watch(activity) }
    }
    if #available(iOS 17.2, *) {
      Task { [weak self] in
        for await data in Activity<PaneBoardAttributes>.pushToStartTokenUpdates {
          self?.setToken(start: true, data, board: nil)
        }
      }
    }
  }

  /// Puts `json` (a `LiveBoard`) on the board. `kind` is "start", "update"
  /// or "renew" (end the board and start a fresh one, for the 8-hour limit).
  /// `alert` makes the update loud: the Dynamic Island opens and the Lock
  /// Screen lights, for a new question only (S-5).
  func show(_ json: String, kind: String, alert: Bool) async throws {
    let board = try Self.decode(json)
    let content = ActivityContent(
      state: board,
      staleDate: PaneBoardContent.date(board.staleAt),
      relevanceScore: board.needsYou ? 100 : 50
    )
    let running = tidy()
    if kind == "renew", let running {
      await end(running, content: nil, policy: .immediate)
    } else if let running {
      // "start" with a board already up (two starts in a row, or one a
      // computer started) updates it: there is only ever one board.
      await running.update(content, alertConfiguration: alert ? Self.alert : nil)
      return
    } else if kind == "update" {
      // The board went while Pane was not watching; `takeEnd` says how.
      return
    }
    // An ended board's card can linger on the Lock Screen (15 minutes after
    // "All clear", hours after iOS's 8-hour end). Take it down first, so the
    // new board never shows beside an old card: there is only ever one.
    for old in Activity<PaneBoardAttributes>.activities where !Self.isUp(old) {
      await end(old, content: nil, policy: .immediate)
    }
    let activity: Activity<PaneBoardAttributes>
    do {
      activity = try Activity<PaneBoardAttributes>.request(attributes: PaneBoardAttributes(), content: content, pushType: .token)
    } catch {
      // A build without push (a local build with no aps-environment) can
      // still show a board; it just can't be pushed to.
      guard let plain = try? Activity<PaneBoardAttributes>.request(attributes: PaneBoardAttributes(), content: content, pushType: nil) else {
        throw LiveBoardStartException(error.localizedDescription)
      }
      activity = plain
    }
    UserDefaults.standard.set(activity.id, forKey: Saved.id)
    UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: Saved.startedAt)
    watch(activity)
    // A new board with a question waiting: iOS shows a new activity's island
    // by itself, so no alert is needed to open it.
  }

  /// Takes the board down. iOS leaves its last card on the Lock Screen for
  /// `lingerMs` (0: at once).
  func end(lingerMs: Double) async {
    let policy: ActivityUIDismissalPolicy = lingerMs <= 0 ? .immediate : .after(Date().addingTimeInterval(lingerMs / 1000))
    for activity in Activity<PaneBoardAttributes>.activities {
      await end(activity, content: activity.content, policy: policy)
    }
    UserDefaults.standard.removeObject(forKey: Saved.id)
    UserDefaults.standard.removeObject(forKey: Saved.startedAt)
  }

  /// How the board ended since the last call: "dismissed" (swiped away),
  /// "system" (iOS ended it), or nil. A board that went while Pane was not
  /// running is judged at the next call: iOS ended it if Live Activities are
  /// off or it was 8 hours old, otherwise the person swiped it away.
  func takeEnd() -> String? {
    lock.lock()
    var end = pendingEnd
    pendingEnd = nil
    lock.unlock()
    let defaults = UserDefaults.standard
    if let id = defaults.string(forKey: Saved.id), !Activity<PaneBoardAttributes>.activities.contains(where: { $0.id == id && Self.isUp($0) }) {
      lock.lock()
      let endedHere = endedByApp.contains(id)
      lock.unlock()
      if end == nil, endedHere {
        // This process ended it (a renewal whose new board then failed to
        // start): not a swipe. "system" lets the next run start a fresh one.
        end = "system"
      } else if end == nil {
        let startedAt = defaults.double(forKey: Saved.startedAt)
        let old = startedAt > 0 && Date().timeIntervalSince1970 - startedAt >= Self.systemLimit
        end = Self.blockedBy != nil || old ? "system" : "dismissed"
      }
      defaults.removeObject(forKey: Saved.id)
      defaults.removeObject(forKey: Saved.startedAt)
    }
    return end
  }

  /// The tokens collected so far, as hex. Nil until iOS hands one over.
  func tokens() -> [String: String] {
    lock.lock()
    defer { lock.unlock() }
    var tokens: [String: String] = [:]
    if let id = UserDefaults.standard.string(forKey: Saved.id) { tokens["activity"] = activityTokens[id] }
    tokens["start"] = startToken
    return tokens
  }

  // MARK: - Private

  private static let alert = AlertConfiguration(title: "Pane", body: "Something needs you", sound: .default)

  private static func decode(_ json: String) throws -> PaneBoardContent {
    let board: PaneBoardContent
    do {
      board = try JSONDecoder().decode(PaneBoardContent.self, from: Data(json.utf8))
    } catch {
      throw LiveBoardContentException(error.localizedDescription)
    }
    guard board.version == PaneBoardContent.knownVersion else {
      throw LiveBoardContentException("version \(board.version), and this build draws version \(PaneBoardContent.knownVersion)")
    }
    return board
  }

  private static func isUp(_ activity: Activity<PaneBoardAttributes>) -> Bool {
    activity.activityState == .active || activity.activityState == .stale
  }

  /// The board that is up, after ending any second one (two computers can
  /// each start one, L5): the one this phone saved is kept, else the first.
  private func tidy() -> Activity<PaneBoardAttributes>? {
    let up = Activity<PaneBoardAttributes>.activities.filter(Self.isUp)
    let saved = UserDefaults.standard.string(forKey: Saved.id)
    let keep = up.first { $0.id == saved } ?? up.first
    for extra in up where extra.id != keep?.id {
      Task { await self.end(extra, content: nil, policy: .immediate) }
    }
    if let keep, keep.id != saved {
      UserDefaults.standard.set(keep.id, forKey: Saved.id)
      UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: Saved.startedAt)
    }
    return keep
  }

  private func end(_ activity: Activity<PaneBoardAttributes>, content: ActivityContent<PaneBoardContent>?, policy: ActivityUIDismissalPolicy) async {
    lock.lock()
    endedByApp.insert(activity.id)
    activityTokens[activity.id] = nil
    lock.unlock()
    await activity.end(content, dismissalPolicy: policy)
  }

  private func watch(_ activity: Activity<PaneBoardAttributes>) {
    lock.lock()
    let isNew = watched.insert(activity.id).inserted
    lock.unlock()
    guard isNew else { return }
    Task { [weak self] in
      for await state in activity.activityStateUpdates {
        self?.changed(activity.id, to: state)
      }
    }
    Task { [weak self] in
      for await data in activity.pushTokenUpdates {
        self?.setToken(start: false, data, board: activity.id)
      }
    }
  }

  private func changed(_ id: String, to state: ActivityState) {
    let news: String?
    switch state {
    case .dismissed: news = "dismissed"
    case .ended: news = "system"
    default: news = nil
    }
    guard let news else { return }
    // Only the board this phone shows is news: an older card lingering from
    // an earlier launch, or a second board, ending says nothing about the
    // board that is up, and reporting it would make the app forget that one.
    let current = UserDefaults.standard.string(forKey: Saved.id) == id
    lock.lock()
    // An end the app asked for is not news; nor is the dismissal that
    // follows an end iOS already reported.
    let known = endedByApp.contains(id)
    if !known {
      if current { pendingEnd = news }
      endedByApp.insert(id)
    }
    activityTokens[id] = nil
    lock.unlock()
    guard !known, current else { return }
    UserDefaults.standard.removeObject(forKey: Saved.id)
    UserDefaults.standard.removeObject(forKey: Saved.startedAt)
  }

  private func setToken(start: Bool, _ data: Data, board id: String?) {
    let hex = data.map { String(format: "%02x", $0) }.joined()
    lock.lock()
    let changed: Bool
    if start {
      changed = startToken != hex
      startToken = hex
    } else if let id, !endedByApp.contains(id) {
      changed = activityTokens[id] != hex
      activityTokens[id] = hex
    } else {
      changed = false
    }
    lock.unlock()
    guard changed else { return }
    // Never the value: it lets anyone with Pane's push key draw on this board.
    NSLog("[liveBoard] Received the board's \(start ? "push-to-start" : "update") token (\(data.count) bytes).")
    onToken?()
  }
}

/// The JSON handed to the board is not a board this build can draw.
final class LiveBoardContentException: GenericException<String>, @unchecked Sendable {
  override var reason: String {
    "The Live Activity was not changed because its content could not be read: \(param). Update Pane from the App Store or TestFlight."
  }
}

/// iOS refused to start the board.
final class LiveBoardStartException: GenericException<String>, @unchecked Sendable {
  override var reason: String {
    "iOS did not start the Live Activity: \(param). Check that Live Activities are on for Pane in iOS Settings, and open Pane to try again."
  }
}
