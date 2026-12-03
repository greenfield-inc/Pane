import SwiftUI
import WidgetKit

/// The Pane complication: what needs you, what works and what is ready, in
/// the four shapes a watch face offers. The rectangular one is also the card
/// in the Smart Stack. It draws only from the snapshot the watch app saved
/// (targets/_shared/WatchSnapshot.swift); the views are in
/// targets/_shared/WatchComplicationViews.swift.
@main
struct PaneWatchWidgets: WidgetBundle {
  var body: some Widget {
    PaneCountsComplication()
  }
}

struct PaneCountsComplication: Widget {
  /// Faces remember a complication by this name: changing it removes Pane
  /// from every face it was added to.
  static let kind = "PaneCounts"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: PaneCountsComplication.kind, provider: PaneWatchTimeline()) { entry in
      PaneCountsView(entry: entry)
        .containerBackground(.clear, for: .widget)
    }
    .configurationDisplayName("Pane")
    .description("What needs you, what is working and what is ready.")
    .supportedFamilies([.accessoryCircular, .accessoryCorner, .accessoryRectangular, .accessoryInline])
  }
}

/// One moment a complication is drawn for. `now` is the clock the ages count
/// against: the entry's own date, except for the sample in the complication
/// picker, which keeps the time its made-up data was written for.
struct PaneWatchEntry: TimelineEntry {
  let date: Date
  let snapshot: WatchSnapshot
  /// The last answer tapped on the watch and what became of it.
  var answer: WatchAnswerRecord? = nil
  let now: Date

  static func sample() -> PaneWatchEntry {
    PaneWatchEntry(date: Date(), snapshot: WatchSample.snapshot(), now: WatchSample.updatedAt.addingTimeInterval(60))
  }
}

/// WidgetKit can't count time by itself in plain text, so the timeline holds
/// an entry for each moment an age may change: every minute for ten minutes,
/// then every five minutes up to two hours, and one at the moment the data
/// turns out of date. The watch app reloads the timeline whenever the iPhone
/// sends a new snapshot.
struct PaneWatchTimeline: TimelineProvider {
  func placeholder(in context: Context) -> PaneWatchEntry {
    .sample()
  }

  func getSnapshot(in context: Context, completion: @escaping (PaneWatchEntry) -> Void) {
    // The complication picker shows the sample, so a watch with nothing
    // loaded still previews what the complication is for.
    let now = Date()
    completion(context.isPreview ? .sample() : PaneWatchEntry(date: now, snapshot: WatchSnapshotStore.load(), answer: WatchAnswerStore.load(), now: now))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<PaneWatchEntry>) -> Void) {
    let now = Date()
    let snapshot = WatchSnapshotStore.load()
    let answer = WatchAnswerStore.load()
    let entries = PaneWatchTimeline.entryDates(from: now, snapshot: snapshot).map {
      PaneWatchEntry(date: $0, snapshot: snapshot, answer: answer, now: $0)
    }
    completion(Timeline(entries: entries, policy: .atEnd))
  }

  static func entryDates(from now: Date, snapshot: WatchSnapshot) -> [Date] {
    guard snapshot.state == .ready else {
      // Nothing ages while there is nothing to show; ask again in an hour.
      return [now, now.addingTimeInterval(3600)]
    }
    var offsets: Set<TimeInterval> = [0]
    for minute in 1...10 { offsets.insert(TimeInterval(minute * 60)) }
    for minute in stride(from: 15, through: 120, by: 5) { offsets.insert(TimeInterval(minute * 60)) }
    let staleIn = snapshot.updatedAt.addingTimeInterval(WatchSnapshot.staleAfter).timeIntervalSince(now)
    if staleIn > 0 { offsets.insert(staleIn) }
    // The moment the card stops offering answers.
    let answersEndIn = snapshot.updatedAt.addingTimeInterval(WatchSnapshot.answerWithin).timeIntervalSince(now)
    if answersEndIn > 0 { offsets.insert(answersEndIn) }
    return offsets.sorted().map { now.addingTimeInterval($0) }
  }
}

struct PaneCountsView: View {
  let entry: PaneWatchEntry

  @Environment(\.widgetFamily) private var family
  @Environment(\.widgetRenderingMode) private var renderingMode
  /// True in the Smart Stack, false on a watch face, which takes the
  /// background away. It is how the one rectangular widget tells the two apart.
  @Environment(\.showsWidgetContainerBackground) private var inSmartStack

  var body: some View {
    let look = WatchLook(fullColor: renderingMode == .fullColor)
    Group {
      switch family {
      case .accessoryCircular:
        WatchCircular(snapshot: entry.snapshot, now: entry.now, look: look)
      case .accessoryCorner:
        WatchCorner(snapshot: entry.snapshot, now: entry.now, look: look)
          .widgetLabel(watchCornerLabel(entry.snapshot, now: entry.now))
      case .accessoryInline:
        Text(entry.snapshot.datedSummary(now: entry.now))
      default:
        if inSmartStack {
          WatchCard(snapshot: entry.snapshot, answer: entry.answer, now: entry.now, look: look)
        } else {
          WatchRectangular(snapshot: entry.snapshot, now: entry.now, look: look)
        }
      }
    }
    // A tap opens the watch app.
    .widgetURL(URL(string: "pane-watch://needs"))
  }
}
