import SwiftUI
import WidgetKit

/// Recent Panes: the pinned and recently opened Panes with a status mark each.
/// A tap on a row opens that Pane.
struct RecentWidget: Widget {
  let kind = "PaneRecentWidget"

  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: kind, intent: AppearanceIntent.self, provider: PaneTimelineProvider()) { entry in
      RecentWidgetView(entry: entry)
        .environment(\.appearance, entry.appearance)
    }
    .configurationDisplayName("Recent Panes")
    .description("Your pinned and recent Panes with their latest status. Tap one to open it.")
    .supportedFamilies(PaneFamily.supported)
  }
}

/// What Recent Panes shows, worked out once per entry for all sizes.
private struct RecentContent {
  let snapshot: WidgetSnapshot
  let now: Date

  var rows: [PaneRow] { snapshot.pinned + snapshot.recent }
  var needs: Int { snapshot.counts.needs ?? 0 }
  var working: Int { snapshot.counts.working ?? snapshot.working.count }
  var freshness: Freshness? { snapshot.freshness(now: now) }

  /// The amber note under the rows when a computer can't be reached.
  var note: String? {
    guard let note = snapshot.unreachable?.note, !note.isEmpty else { return nil }
    return note
  }

  /// "2 need you" for the header chip and the small footer; nil when nothing waits.
  var needText: String? {
    needs > 0 ? needYouText(needs) : nil
  }

  /// "Pane, Recent Panes. 2 need you. Updated 3 minutes ago."
  var headerSpoken: String {
    var parts = ["Pane, Recent Panes."]
    if let needText { parts.append(needText + ".") }
    if let freshness { parts.append(freshness.spoken) }
    return parts.joined(separator: " ")
  }

  /// The right-hand text of a one-line row: why it is faded, "Needs you", or its age.
  func trailing(_ row: PaneRow) -> (text: String, amber: Bool) {
    if let detail = row.fadedDetail { return (detail, false) }
    if row.status == .needs && !row.paused { return ("Needs you", true) }
    return (Ages.short(since: row.at, now: now), false)
  }
}

struct RecentWidgetView: View {
  let entry: PaneEntry

  var body: some View {
    let content = RecentContent(snapshot: entry.snapshot, now: entry.now)
    // Before there is a list, the whole widget opens Home (to pair, or to wait).
    WidgetFrame(url: entry.snapshot.state == .ready ? PaneLinks.recent : PaneLinks.home) { family in
      switch family {
      case .inline: RecentInline(content: content)
      case .rectangular: RecentRectangular(content: content)
      case .circular: RecentCircular(content: content)
      case .small, .medium, .large: RecentHome(content: content, family: family)
      }
    }
  }
}

/// The home-screen sizes. Small lists names only and is one tap target;
/// medium adds ages and row links; large splits Pinned from Recent.
private struct RecentHome: View {
  let content: RecentContent
  let family: PaneFamily

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      switch content.snapshot.state {
      case .unpaired:
        UnpairedView(reason: "to see your Panes here.")
      case .loading:
        header(chip: false)
        BoneRows(count: family == .large ? 6 : 3, height: lineHeight)
        Filler()
      case .ready:
        header(chip: family != .small)
        if content.rows.isEmpty {
          CenterMessage(title: "No recent Panes", detail: "Panes and Sessions you open show here.")
        } else {
          list
          Filler()
        }
        if let note = content.note {
          NoteBar(text: note)
        }
        if family == .small {
          FreshFooter(lead: content.needText, freshness: content.freshness)
            .padding(.top, 3)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .modifier(SpokenWhenSmall(sentence: family == .small ? smallSpoken : nil))
  }

  private var lineHeight: CGFloat {
    family == .small ? Metrics.smallLineHeight : Metrics.lineHeight
  }

  /// How many rows fit; the note bar takes the last row's place.
  private var capacity: Int {
    (family == .large ? 6 : 3) - (content.note == nil ? 0 : 1)
  }

  private func header(chip: Bool) -> some View {
    WidgetHeader(
      title: "Recent",
      titleURL: content.snapshot.state == .ready ? PaneLinks.recent : PaneLinks.home,
      titleSpoken: content.headerSpoken,
      chip: chip ? content.needText : nil,
      chipSpoken: "\(content.needText ?? ""). Opens Needs you.",
      freshness: family == .small ? nil : content.freshness
    )
  }

  @ViewBuilder private var list: some View {
    if family == .large {
      let pinned = Array(content.snapshot.pinned.prefix(capacity))
      let recent = Array(content.snapshot.recent.prefix(capacity - pinned.count))
      if !pinned.isEmpty {
        SectionLabel(text: "Pinned")
        detailRows(pinned)
      }
      if !recent.isEmpty {
        SectionLabel(text: "Recent")
        detailRows(recent)
      }
    } else {
      ForEach(Array(content.rows.prefix(capacity).enumerated()), id: \.offset) { item in
        let row = item.element
        let trailing = content.trailing(row)
        Tap(url: row.link, spoken: row.spoken(now: content.now)) {
          LineRow(
            glyph: Glyph(row: row),
            name: row.name,
            trailing: family == .small ? nil : trailing.text,
            trailingAmber: trailing.amber,
            faded: row.faded,
            divider: item.offset > 0,
            height: lineHeight
          )
        }
      }
    }
  }

  private func detailRows(_ rows: [PaneRow]) -> some View {
    ForEach(Array(rows.enumerated()), id: \.offset) { item in
      Tap(url: item.element.link, spoken: item.element.spoken(now: content.now)) {
        DetailRow(row: item.element, now: content.now)
      }
    }
  }

  /// The small widget is one tap target, so it reads as one sentence.
  private var smallSpoken: String {
    switch content.snapshot.state {
    case .unpaired:
      return "Pane. Pair a computer to see your Panes here. Opens Pane."
    case .loading:
      return "Pane, Recent Panes. Loading."
    case .ready:
      var parts = [content.headerSpoken]
      if content.rows.isEmpty {
        parts.append("No recent Panes.")
      }
      parts += content.rows.prefix(capacity).map { "\($0.name), \($0.statusWord)." }
      if let note = content.note { parts.append(note) }
      parts.append("Opens Recent.")
      return parts.joined(separator: " ")
    }
  }
}

/// Gives a view one spoken sentence when there is one; leaves it alone otherwise.
struct SpokenWhenSmall: ViewModifier {
  let sentence: String?

  func body(content: Content) -> some View {
    if let sentence {
      content.spokenAsOne(sentence)
    } else {
      content
    }
  }
}

// MARK: - Lock screen
// Counts only: the lock screen is read by anyone near the phone, so no Pane
// name is drawn there.

/// Beside the date: "3 working · 2 need you".
private struct RecentInline: View {
  let content: RecentContent

  var body: some View {
    switch content.snapshot.state {
    case .unpaired: Text("Pair a computer")
    case .loading: Text("Pane")
    case .ready:
      Text(dotted(["\(content.working) working", content.needText]))
    }
  }
}

/// How many Panes work and need the person, over how many there are.
private struct RecentRectangular: View {
  let content: RecentContent

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      switch content.snapshot.state {
      case .unpaired:
        Text("Pane").font(.headline).widgetAccentable()
        Text("Pair a computer to see your Panes here.").font(.caption).lineLimit(2)
      case .loading:
        Text("Pane").font(.headline).widgetAccentable()
        Text("Loading").font(.caption)
      case .ready:
        if !content.rows.isEmpty {
          Text("\(content.working) working").font(.headline).lineLimit(1).widgetAccentable()
          if let needText = content.needText {
            Text(needText).font(.caption).lineLimit(1)
          }
          if let all = content.snapshot.counts.all {
            Text(Ages.plural(all, "Pane")).font(.caption).lineLimit(1)
          }
        } else {
          Text("No recent Panes").font(.headline).widgetAccentable()
          Text("Panes you open show here.").font(.caption).lineLimit(2)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// The number of Panes over "panes".
private struct RecentCircular: View {
  let content: RecentContent

  var body: some View {
    CircularCount(
      value: content.snapshot.state == .ready ? content.snapshot.counts.all.map(String.init) : nil,
      caption: "panes",
      spoken: content.snapshot.counts.all.map { "\(Ages.plural($0, "Pane"))." } ?? "Pane."
    )
  }
}

/// A lock-screen circle: a number over a caption, or the Pane mark when there
/// is no number to show.
struct CircularCount: View {
  let value: String?
  let caption: String
  let spoken: String

  var body: some View {
    VStack(spacing: -1) {
      if let value {
        Text(value)
          .font(.system(size: 24, weight: .semibold, design: .rounded))
          .minimumScaleFactor(0.6)
          .lineLimit(1)
          .widgetAccentable()
        Text(caption)
          .font(.system(size: 9.5, weight: .medium))
          .lineLimit(1)
          .minimumScaleFactor(0.7)
      } else {
        PaneMark().frame(width: 34, height: 34)
      }
    }
    .padding(.horizontal, 4)
    .spokenAsOne(spoken)
  }
}
