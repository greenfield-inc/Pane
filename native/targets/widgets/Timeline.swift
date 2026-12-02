import Foundation
import WidgetKit

/// One moment a widget is drawn for. `now` is the clock the ages and the
/// freshness label count against: the entry's own date, except for the sample
/// in the widget gallery, which keeps the time its made-up data was written for.
struct PaneEntry: TimelineEntry {
  let date: Date
  let snapshot: WidgetSnapshot
  let now: Date
  /// What the person picked for this widget (Appearance.swift).
  let appearance: WidgetAppearance

  init(date: Date, snapshot: WidgetSnapshot, appearance: WidgetAppearance = .system, now: Date? = nil) {
    self.date = date
    self.snapshot = snapshot
    self.appearance = appearance
    self.now = now ?? date
  }

  /// The sample from the design, three minutes after its last update.
  static func sample(date: Date = Date(), appearance: WidgetAppearance = .system) -> PaneEntry {
    let snapshot = SampleSnapshot.snapshot
    return PaneEntry(date: date, snapshot: snapshot, appearance: appearance, now: snapshot.updatedAt.addingTimeInterval(3 * 60))
  }
}

/// The one timeline all three widgets share. WidgetKit can't count time by
/// itself in plain text, so the timeline holds an entry for each moment a
/// label may change: every minute for ten minutes, then every five minutes up
/// to two hours, and one at the exact minute the data turns out of date. The
/// minutes are counted from the snapshot's `updatedAt`, not from when this
/// timeline was made, so two widgets drawing the same snapshot change "now" to
/// "1 min ago" at the same moment and never show different ages for it. The
/// app reloads the timeline whenever it saves a new snapshot; without the app,
/// WidgetKit asks again when the last entry has been shown.
struct PaneTimelineProvider: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> PaneEntry {
    .sample()
  }

  func snapshot(for configuration: AppearanceIntent, in context: Context) async -> PaneEntry {
    // The widget gallery shows the sample, so a phone with nothing paired
    // still previews what the widget is for.
    context.isPreview
      ? .sample(appearance: configuration.appearance)
      : PaneEntry(date: Date(), snapshot: SnapshotStore.load(), appearance: configuration.appearance)
  }

  func timeline(for configuration: AppearanceIntent, in context: Context) async -> Timeline<PaneEntry> {
    let now = Date()
    let snapshot = SnapshotStore.load()
    let updatedAt = snapshot.state == .ready ? snapshot.updatedAt : nil
    let entries = PaneTimelineProvider.entryDates(from: now, updatedAt: updatedAt).map {
      PaneEntry(date: $0, snapshot: snapshot, appearance: configuration.appearance)
    }
    return Timeline(entries: entries, policy: .atEnd)
  }

  /// The dates to draw at, oldest first and without repeats: `now`, then the
  /// whole minutes since `updatedAt` that follow it.
  static func entryDates(from now: Date, updatedAt: Date?) -> [Date] {
    // How long until the snapshot is next a whole number of minutes old.
    var untilMinute: TimeInterval = 0
    if let updatedAt {
      let elapsed = now.timeIntervalSince(updatedAt)
      if elapsed > 0 {
        // Half a second past the minute: an entry a rounding error short of
        // it would still read as the minute before, for a whole minute.
        untilMinute = 60 - elapsed.truncatingRemainder(dividingBy: 60) + 0.5
      }
    }
    var offsets: [TimeInterval] = untilMinute > 0 ? [0] : []
    for minute in 0...10 {
      offsets.append(untilMinute + TimeInterval(minute * 60))
    }
    for minute in stride(from: 15, through: 120, by: 5) {
      offsets.append(untilMinute + TimeInterval(minute * 60))
    }
    if let updatedAt {
      let staleIn = updatedAt.addingTimeInterval(WidgetSnapshot.staleAfter).timeIntervalSince(now)
      if staleIn > 0 && !offsets.contains(staleIn) {
        offsets.append(staleIn)
      }
    }
    return offsets.sorted().map { now.addingTimeInterval($0) }
  }
}

/// The sample snapshot from the widget contract. It matches the approved
/// drawings, and the widget gallery and the placeholder show it.
enum SampleSnapshot {
  static let snapshot: WidgetSnapshot = SnapshotStore.decode(Data(json.utf8))

  private static let json = #"""
  {"version":1,"updatedAt":1764584460000,"state":"ready","unreachable":null,
   "counts":{"all":8,"needs":2,"working":3,"ready":1},
   "machines":[
    {"key":"h1","name":"Parsa-DevBox","color":{"light":"#7c3aed","dark":"#c4b5fd"},"reachable":true,"label":"2 need you","labelNeeds":true,"strip":"iiwwwwwwbbwwwwwwwwdwwbbw","link":"pane://machine/h1"},
    {"key":"h2","name":"Parsas-MacBook-Pro","color":{"light":"#0e7490","dark":"#67e8f9"},"reachable":false,"label":"Offline since 9:40","labelNeeds":false,"strip":"wwwwwwddiiwwwwwooooooooo","link":"pane://machine/h2"}],
   "pinned":[
    {"id":"h1:pane:p1","name":"worktree-disk-savings","status":"working","paused":false,"faded":false,"at":1764584640000,"detail":null,"machineName":"Parsa-DevBox","machineColor":{"light":"#7c3aed","dark":"#c4b5fd"},"link":"pane://pane/p1?host=h1"},
    {"id":"h1:pane:p2","name":"offline-collapse","status":"needs","paused":false,"faded":false,"at":1764584400000,"detail":null,"machineName":"Parsa-DevBox","machineColor":{"light":"#7c3aed","dark":"#c4b5fd"},"link":"pane://pane/p2?host=h1"}],
   "recent":[
    {"id":"h1:pane:p3","name":"widget-mockups","status":"working","paused":false,"faded":false,"at":1764584580000,"detail":null,"machineName":"Parsa-DevBox","machineColor":{"light":"#7c3aed","dark":"#c4b5fd"},"link":"pane://pane/p3?host=h1"},
    {"id":"h1:pane:p4","name":"issue-triage","status":"ready","paused":false,"faded":false,"at":1764583320000,"detail":null,"machineName":"Parsa-DevBox","machineColor":{"light":"#7c3aed","dark":"#c4b5fd"},"link":"pane://pane/p4?host=h1"},
    {"id":"h2:pane:p5","name":"relay-reconnect","status":"idle","paused":false,"faded":true,"at":1764582000000,"detail":"Offline since 9:40","machineName":"Parsas-MacBook-Pro","machineColor":{"light":"#0e7490","dark":"#67e8f9"},"link":"pane://pane/p5?host=h2"},
    {"id":"h1:pane:p6","name":"release-notes","status":"idle","paused":true,"faded":false,"at":1764573840000,"detail":null,"machineName":"Parsa-DevBox","machineColor":{"light":"#7c3aed","dark":"#c4b5fd"},"link":"pane://pane/p6?host=h1"}],
   "waiting":[
    {"id":"h1:question:n1","kind":"approval","from":"offline-collapse","question":"Merge #1812 now that CI result is green?","at":1764584400000,"choices":["Merge","Wait"],"link":"pane://approval/n1?host=h1"},
    {"id":"h1:pane:p7","kind":"terminal","from":"apk-build-cache","question":"Waiting in its terminal","at":1764584100000,"choices":[],"link":"pane://pane/p7?host=h1"}],
   "working":[
    {"id":"h1:pane:p1","name":"worktree-disk-savings","status":"working","paused":false,"faded":false,"at":1764584640000,"detail":null,"machineName":"Parsa-DevBox","machineColor":{"light":"#7c3aed","dark":"#c4b5fd"},"link":"pane://pane/p1?host=h1"}],
   "ready":[
    {"id":"h1:pane:p4","name":"issue-triage","status":"ready","paused":false,"faded":false,"at":1764583320000,"detail":null,"machineName":"Parsa-DevBox","machineColor":{"light":"#7c3aed","dark":"#c4b5fd"},"link":"pane://pane/p4?host=h1"}]}
  """#
}
