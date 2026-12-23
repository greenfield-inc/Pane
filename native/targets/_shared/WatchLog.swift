// Watch only: see the note at the top of WatchSnapshot.swift.
#if os(watchOS)
import Foundation
import os

/// What the watch app did with each tap and each message from the iPhone, in
/// two places: the system log (subsystem `com.dcouple.pane.mobile.watch`,
/// readable in Console on a Mac) and the last lines kept on the watch, which
/// the app's Status screen shows. Lines carry ids and outcomes, never a
/// question's words or a Pane's name.
enum WatchLog {
  static let subsystem = "com.dcouple.pane.mobile.watch"
  private static let logger = Logger(subsystem: subsystem, category: "taps")
  private static let key = "pane.watch.log"
  private static let keep = 40
  private static let lock = NSLock()

  private static let clock: DateFormatter = {
    let formatter = DateFormatter()
    formatter.dateFormat = "HH:mm:ss"
    return formatter
  }()

  static func note(_ text: String) {
    logger.notice("\(text, privacy: .public)")
    lock.lock()
    defer { lock.unlock() }
    var lines = UserDefaults.standard.stringArray(forKey: key) ?? []
    lines.append("\(clock.string(from: Date())) \(text)")
    UserDefaults.standard.set(Array(lines.suffix(keep)), forKey: key)
  }

  /// The newest lines first.
  static func recent(_ count: Int) -> [String] {
    lock.lock()
    defer { lock.unlock() }
    return Array((UserDefaults.standard.stringArray(forKey: key) ?? []).suffix(count).reversed())
  }
}
#endif
