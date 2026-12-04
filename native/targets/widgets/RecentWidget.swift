import SwiftUI
import WidgetKit

/// Recent Panes: the pinned and recently opened Panes with a status mark each.
/// A tap on a row opens that Pane. Set to Show Pinned (RecentIntent) it lists
/// only the pins, and the large size adds what waits outside them.
struct RecentWidget: Widget {
  let kind = "PaneRecentWidget"

  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: kind, intent: RecentIntent.self, provider: RecentTimelineProvider()) { entry in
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
  let show: RecentShow

  var pinnedOnly: Bool { show == .pinned }
  var rows: [PaneRow] { pinnedOnly ? snapshot.pinned : snapshot.pinned + snapshot.recent }
  var needs: Int { snapshot.counts.needs ?? 0 }
  /// The header's word, and where it and the small widget go.
  var title: String { pinnedOnly ? "Pinned" : "Recent" }
  var titleURL: URL {
    guard snapshot.state == .ready else { return PaneLinks.home }
    return pinnedOnly ? PaneLinks.pinned : PaneLinks.recent
  }

  /// What waits on the person outside the pins, for the large Pinned list. A
  /// pinned Pane's own terminal prompt is left out: its row already says "Needs you".
  var waitingOutsidePins: [WaitingQuestion] {
    let pinned = Set(snapshot.pinned.map(\.link))
    return snapshot.waiting.filter { !pinned.contains($0.link) }
  }

  /// The empty list's message, which differs by what the widget lists.
  var emptyTitle: String { pinnedOnly ? "Pin a Pane to keep it here" : "No recent Panes" }
  var emptyDetail: String { pinnedOnly ? "Long-press a Pane in Pane and pick Pin." : "Panes and Sessions you open show here." }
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

  /// "Pane, Recent Panes. 2 need you. Updated 3 minutes ago.", or "Pane, Pinned. ..."
  var headerSpoken: String {
    var parts = [pinnedOnly ? "Pane, Pinned." : "Pane, Recent Panes."]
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
    let content = RecentContent(snapshot: entry.snapshot, now: entry.now, show: entry.show)
    // Before there is a list, the whole widget opens Home (to pair, or to wait).
    WidgetFrame(url: content.titleURL) { family in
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

  @Environment(\.look) private var look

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
        if content.rows.isEmpty && (family != .large || content.waitingOutsidePins.isEmpty || !content.pinnedOnly) {
          CenterMessage(title: content.emptyTitle, detail: family == .small ? nil : content.emptyDetail)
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
      title: content.title,
      titleURL: content.titleURL,
      titleSpoken: content.headerSpoken,
      chip: chip ? content.needText : nil,
      chipSpoken: "\(content.needText ?? ""). Opens Needs you.",
      freshness: family == .small ? nil : content.freshness
    )
  }

  @ViewBuilder private var list: some View {
    if family == .large && content.pinnedOnly {
      // The pins, then what waits outside them; a question row is a little
      // taller than a pin's, so the questions get what room is left.
      let pinned = Array(content.snapshot.pinned.prefix(capacity))
      let waiting = Array(content.waitingOutsidePins.prefix(max(0, capacity - pinned.count)))
      if pinned.isEmpty {
        SectionLabel(text: "Pinned")
        Text("Pin a Pane to keep it here")
          .font(look.font(.detail))
          .foregroundStyle(look.muted)
          .flexibleHeight(Metrics.lineHeight, alignment: .leading)
      } else {
        detailRows(pinned)
      }
      if !waiting.isEmpty {
        SectionLabel(text: "Needs you")
        ForEach(Array(waiting.enumerated()), id: \.offset) { item in
          QuestionRow(question: item.element, now: content.now)
        }
      }
    } else if family == .large {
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
        parts.append("\(content.emptyTitle).")
      }
      parts += content.rows.prefix(capacity).map { "\($0.name), \($0.statusWord)." }
      if let note = content.note { parts.append(note) }
      parts.append("Opens \(content.title).")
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
// The lock screen is read by anyone near the phone. Only the rectangular size
// names a Pane, the top pin, and marks it private so iOS hides it while the
// phone is locked; the other sizes draw counts.

/// Beside the date: "2 need you · 4 working · 3 pinned". The Status board's
/// inline size draws the same line.
struct LockInline: View {
  let state: WidgetSnapshot.State
  let counts: PaneCounts

  var body: some View {
    switch state {
    case .unpaired: Text("Pair a computer")
    case .loading: Text("Pane")
    case .ready:
      Text(dotted([
        counts.needs.map(needYouText) ?? "– need you",
        "\(counts.working.map(String.init) ?? "–") working",
        "\(counts.pinned.map(String.init) ?? "–") pinned",
      ]))
    }
  }
}

private struct RecentInline: View {
  let content: RecentContent

  var body: some View {
    LockInline(state: content.snapshot.state, counts: content.snapshot.counts)
  }
}

/// The top pin's name and status over "+2 pinned · 2 need you". With no pin
/// it draws the counts, as before.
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
        if let pin = content.snapshot.topPin {
          TopPinLines(pin: pin, content: content)
        } else if !content.rows.isEmpty || !content.snapshot.recent.isEmpty {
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

/// The top pin on the lock screen. Its name and status are private: while the
/// phone is locked iOS hides them, and when it says so (`redactionReasons`)
/// the counts take their place. The counts line is never private.
private struct TopPinLines: View {
  let pin: PaneRow
  let content: RecentContent

  @Environment(\.redactionReasons) private var redaction

  var body: some View {
    if redaction.contains(.privacy) {
      Text(content.needText ?? "\(content.working) working").font(.headline).lineLimit(1).widgetAccentable()
    } else {
      Text(pin.name).font(.headline).lineLimit(1).widgetAccentable().privacySensitive()
      Text(pin.detailLine(now: content.now)).font(.caption).lineLimit(1).privacySensitive()
    }
    Text(countsLine).font(.caption).lineLimit(1)
  }

  /// "+2 pinned · 2 need you", or "3 working" when neither has anything to say.
  private var countsLine: String {
    let pinned = content.snapshot.counts.pinned ?? content.snapshot.pinned.count
    let line = dotted([pinned > 1 ? "+\(pinned - 1) pinned" : nil, content.needText])
    return line.isEmpty ? "\(content.working) working" : line
  }
}

/// The number that needs the person, over "need you".
private struct RecentCircular: View {
  let content: RecentContent

  var body: some View {
    let ready = content.snapshot.state == .ready
    CircularCount(
      value: ready ? content.snapshot.counts.needs.map(String.init) ?? "–" : nil,
      caption: "need you",
      spoken: ready ? "\(content.needText ?? "None need you")." : "Pane."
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
