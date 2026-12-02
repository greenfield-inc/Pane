import SwiftUI
import WidgetKit

/// Status board: Home's four counts, and each machine's last two hours as a
/// strip of bars. A glance, not a list: nothing here opens a single Pane.
struct StatusBoardWidget: Widget {
  let kind = "PaneStatusBoardWidget"

  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: kind, intent: AppearanceIntent.self, provider: PaneTimelineProvider()) { entry in
      StatusBoardWidgetView(entry: entry)
        .environment(\.appearance, entry.appearance)
    }
    .configurationDisplayName("Status board")
    .description("Counts across all your machines, and each machine's last two hours.")
    .supportedFamilies(PaneFamily.supported)
  }
}

/// What the Status board shows, worked out once per entry for all sizes.
private struct BoardContent {
  let snapshot: WidgetSnapshot
  let now: Date

  var counts: PaneCounts { snapshot.counts }
  var loading: Bool { snapshot.state == .loading }
  var freshness: Freshness? { snapshot.freshness(now: now) }
  var stale: Bool { snapshot.isStale(now: now) }
  var offline: Int { snapshot.machines.filter { !$0.reachable }.count }

  /// Whether any of the first `limit` machines draws a strip: the strips' axis
  /// is only labelled when there is one to read it against.
  func hasStrips(limit: Int) -> Bool {
    snapshot.machines.prefix(limit).contains { $0.strip?.isEmpty == false }
  }

  /// A count as a word for the lock screen and VoiceOver: a dash when unknown.
  func text(_ count: Int?) -> String {
    count.map(String.init) ?? "–"
  }

  /// "2 need you", "1 needs you", or "– need you" when the count is unknown.
  var needText: String {
    counts.needs.map(needYouText) ?? "– need you"
  }

  /// "Pane, Status board. Updated 3 minutes ago."
  var headerSpoken: String {
    var parts = ["Pane, Status board."]
    if let freshness { parts.append(freshness.spoken) }
    return parts.joined(separator: " ")
  }

  /// "8 Panes. 2 need you, 3 working, 1 ready."
  var countsSpoken: String {
    guard counts.all != nil || counts.needs != nil else { return "Counts are unknown." }
    return "\(text(counts.all)) Panes. \(text(counts.needs)) need you, \(text(counts.working)) working, \(text(counts.ready)) ready."
  }
}

struct StatusBoardWidgetView: View {
  let entry: PaneEntry

  var body: some View {
    let content = BoardContent(snapshot: entry.snapshot, now: entry.now)
    WidgetFrame(url: PaneLinks.home) { family in
      switch family {
      case .inline: BoardInline(content: content)
      case .rectangular: BoardRectangular(content: content)
      case .circular: BoardCircular(content: content)
      case .small: BoardSmall(content: content)
      case .medium: BoardMedium(content: content)
      case .large: BoardLarge(content: content)
      }
    }
  }
}

/// A count tile that opens Home on that count.
private struct LinkedTile: View {
  let content: BoardContent
  let kind: CountTile.Kind
  var dimmed = false
  var numberSize: CGFloat = 20
  var labelSize: CGFloat = 11
  var glyphSize: CGFloat = 7
  var padding: CGFloat = 8
  var labelGap: CGFloat = 4

  var body: some View {
    let tile = CountTile(
      kind: kind,
      count: kind.count(in: content.counts),
      loading: content.loading,
      dimmed: dimmed,
      numberSize: numberSize,
      labelSize: labelSize,
      glyphSize: glyphSize,
      padding: padding,
      labelGap: labelGap
    )
    Tap(url: kind.url, spoken: tile.spoken) { tile }
  }
}

/// One machine: its square, name and label, and its strip underneath.
/// Opens the app on that machine.
private struct MachineRow: View {
  let machine: MachineLine

  @Environment(\.look) private var look

  var body: some View {
    Tap(url: machine.link, spoken: spoken) {
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 7) {
          GlyphView(glyph: .machine(machine.color))
          Text(machine.name)
            .font(look.font(.name))
            .foregroundStyle(machine.reachable ? look.text : look.muted)
            .lineLimit(1)
          Spacer(minLength: 4)
          Text(machine.label)
            .font(look.font(.label))
            .foregroundStyle(machine.labelNeeds ? look.needs : look.muted)
            .lineLimit(1)
            .layoutPriority(1)
        }
        .flexibleHeight(18)
        if let strip = machine.strip, !strip.isEmpty {
          StripView(strip: strip)
        }
      }
      .padding(.bottom, 3)
    }
  }

  /// "Parsa-DevBox. 2 need you."
  private var spoken: String {
    machine.label.isEmpty ? "\(machine.name)." : "\(machine.name). \(machine.label)."
  }
}

/// A machine line's shape in placeholder bars, for the first load.
private struct MachineBones: View {
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Bone(fraction: 0.4)
      Bone(height: 9)
    }
    .padding(.bottom, 6)
  }
}

/// Small: the four counts as a two by two grid. One tap target, which opens
/// Home. There is no room for a freshness label, so old numbers dim.
private struct BoardSmall: View {
  let content: BoardContent

  var body: some View {
    Group {
      if content.snapshot.state == .unpaired {
        UnpairedView(reason: "to see your machines here.")
      } else {
        VStack(spacing: 7) {
          HStack(spacing: 7) {
            tile(.all)
            tile(.needs)
          }
          HStack(spacing: 7) {
            tile(.working)
            tile(.ready)
          }
        }
        .spokenAsOne(spoken)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private func tile(_ kind: CountTile.Kind) -> some View {
    // The narrowest tiles: "Needs you" only fits with tight spacing.
    LinkedTile(content: content, kind: kind, dimmed: content.stale, labelSize: 10, glyphSize: 6, padding: 5, labelGap: 3)
  }

  private var spoken: String {
    if content.loading { return "Pane, Status board. Loading." }
    return "\(content.headerSpoken) \(content.countsSpoken) Opens Pane."
  }
}

/// Medium: the four counts in a row, two machines with their strips, and a
/// footer: what the strips span on the left, when the data was last updated
/// on the right. Without a strip the footer only says when it was updated, so
/// no second time sits beside "Updated now" to be read as the data's age.
private struct BoardMedium: View {
  let content: BoardContent

  @Environment(\.look) private var look

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if content.snapshot.state == .unpaired {
        UnpairedView(reason: "to see your machines here.")
      } else {
        HStack(spacing: 7) {
          ForEach(CountTile.Kind.allCases, id: \.self) { kind in
            LinkedTile(content: content, kind: kind, numberSize: 18, labelSize: 10.5, glyphSize: 6, padding: 7)
          }
        }
        // The tiles keep room for a number over a label; on short iPhones
        // the machine lines give up height first.
        .frame(minHeight: 38, maxHeight: 44)
        .padding(.bottom, 5)
        if content.loading {
          MachineBones()
          MachineBones()
        } else {
          ForEach(Array(content.snapshot.machines.prefix(2).enumerated()), id: \.offset) { item in
            MachineRow(machine: item.element)
          }
        }
        Filler()
        if let freshness = content.freshness {
          HStack {
            if content.hasStrips(limit: 2) {
              Text("Last 2 hours")
                .font(look.font(.label))
                .foregroundStyle(look.muted)
            }
            Spacer(minLength: 4)
            Text("Updated \(freshness.afterUpdated)")
              .font(look.font(.label))
              .foregroundStyle(freshness.amber ? look.needs : look.muted)
              .accessibilityLabel(freshness.spoken)
          }
          .lineLimit(1)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

/// Large: a header, the counts as four tall tiles, then up to four machines
/// under "Last 2 hours".
private struct BoardLarge: View {
  let content: BoardContent

  @Environment(\.look) private var look

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if content.snapshot.state == .unpaired {
        UnpairedView(reason: "to see your machines here.")
      } else {
        WidgetHeader(
          title: "Status",
          titleURL: PaneLinks.home,
          titleSpoken: content.loading ? "Pane, Status board. Loading." : content.headerSpoken,
          freshness: content.freshness
        )
        VStack(spacing: 7) {
          HStack(spacing: 7) {
            tile(.all)
            tile(.needs)
          }
          HStack(spacing: 7) {
            tile(.working)
            tile(.ready)
          }
        }
        .flexibleHeight(135)
        // The heading names the strips; with none drawn, the lines are just the computers.
        SectionLabel(text: content.loading || content.hasStrips(limit: 4) ? "Last 2 hours" : "Computers")
          .padding(.bottom, 2)
        if content.loading {
          MachineBones()
          MachineBones()
        } else {
          ForEach(Array(content.snapshot.machines.prefix(4).enumerated()), id: \.offset) { item in
            MachineRow(machine: item.element)
          }
          if content.hasStrips(limit: 4) {
            HStack {
              Text("2 h ago")
              Spacer(minLength: 4)
              Text("now")
            }
            .font(look.font(.label))
            .foregroundStyle(look.muted)
            .lineLimit(1)
            .accessibilityHidden(true)
          }
        }
        Filler()
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  private func tile(_ kind: CountTile.Kind) -> some View {
    LinkedTile(content: content, kind: kind, numberSize: 24, labelSize: 13, glyphSize: 8, padding: 12)
  }
}

// MARK: - Lock screen
// Counts only: no Pane or machine names here.

/// Beside the date: "2 need you · 3 working · 1 ready".
private struct BoardInline: View {
  let content: BoardContent

  var body: some View {
    switch content.snapshot.state {
    case .unpaired: Text("Pair a computer")
    case .loading: Text("Pane")
    case .ready:
      Text(dotted([
        content.needText,
        "\(content.text(content.counts.working)) working",
        "\(content.text(content.counts.ready)) ready",
      ]))
    }
  }
}

/// The counts on two lines, and a third when a machine is offline.
private struct BoardRectangular: View {
  let content: BoardContent

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      switch content.snapshot.state {
      case .unpaired:
        Text("Pane").font(.headline).widgetAccentable()
        Text("Pair a computer to see your machines here.").font(.caption).lineLimit(2)
      case .loading:
        Text("Pane").font(.headline).widgetAccentable()
        Text("Loading").font(.caption)
      case .ready:
        Text(content.needText).font(.headline).lineLimit(1).widgetAccentable()
        Text("\(content.text(content.counts.working)) working · \(content.text(content.counts.ready)) ready")
          .font(.caption)
          .lineLimit(1)
        if content.offline > 0 {
          Text("\(Ages.plural(content.offline, "machine")) offline").font(.caption).lineLimit(1)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// How many need the person, over "of" all Panes.
private struct BoardCircular: View {
  let content: BoardContent

  var body: some View {
    CircularCount(
      value: content.snapshot.state == .ready ? content.text(content.counts.needs) : nil,
      caption: "of \(content.text(content.counts.all))",
      spoken: content.snapshot.state == .ready ? content.countsSpoken : "Pane."
    )
  }
}
