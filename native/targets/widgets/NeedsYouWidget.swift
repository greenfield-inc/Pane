import SwiftUI
import WidgetKit

/// Needs you: what is waiting on the person's answer first, then what the
/// agents are doing. This version doesn't answer from the widget: every card
/// says "Open to answer" and opens the question in the app.
struct NeedsYouWidget: Widget {
  let kind = "PaneNeedsYouWidget"

  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: kind, intent: AppearanceIntent.self, provider: PaneTimelineProvider()) { entry in
      NeedsYouWidgetView(entry: entry)
        .environment(\.appearance, entry.appearance)
    }
    .configurationDisplayName("Needs you")
    .description("What is waiting on your answer, and what your agents are doing.")
    .supportedFamilies(PaneFamily.supported)
  }
}

/// What Needs you shows, worked out once per entry for all sizes.
private struct NeedsContent {
  let snapshot: WidgetSnapshot
  let now: Date

  var waiting: [WaitingQuestion] { snapshot.waiting }
  /// Home's count when the phone vouches for it, else what the list holds.
  var needs: Int { max(snapshot.counts.needs ?? 0, waiting.count) }
  var working: Int { snapshot.counts.working ?? snapshot.working.count }
  var ready: Int { snapshot.counts.ready ?? snapshot.ready.count }
  var freshness: Freshness? { snapshot.freshness(now: now) }
  /// Nothing waits, and the phone knows it: every computer said so within the hour.
  var allClear: Bool { needs == 0 && snapshot.counts.needs != nil && !snapshot.isStale(now: now) }
  /// Nothing is known to wait, but something may: why, in place of "All clear".
  var unsure: UnsureNote? { needs > 0 || allClear ? nil : snapshot.unsure ?? UnsureNote.outOfDate }

  /// "Pane, Needs you. 2 waiting. Updated 3 minutes ago."
  var headerSpoken: String {
    var parts = [allClear ? "Pane, Needs you. All clear." : "Pane, Needs you. \(unsure?.text ?? "\(needs) waiting")."]
    if let freshness { parts.append(freshness.spoken) }
    return parts.joined(separator: " ")
  }

  /// Under the card. A computer that can't be reached, or data over an hour
  /// old, says so here; otherwise the line counts what else is going on.
  var footer: (text: String, amber: Bool)? {
    if let note = snapshot.unreachable?.note, !note.isEmpty { return (note, true) }
    if snapshot.isStale(now: now) { return ("Answers are off until it updates.", true) }
    let more = needs - 1
    let text = dotted([
      more > 0 ? "+\(more) more" : nil,
      working > 0 ? "\(working) working" : nil,
      ready > 0 ? "\(ready) ready" : nil,
    ])
    return text.isEmpty ? nil : (text, false)
  }
}

struct NeedsYouWidgetView: View {
  let entry: PaneEntry

  var body: some View {
    let content = NeedsContent(snapshot: entry.snapshot, now: entry.now)
    WidgetFrame(url: entry.snapshot.state == .ready ? PaneLinks.needs : PaneLinks.home) { family in
      switch family {
      case .inline: NeedsInline(content: content)
      case .rectangular: NeedsRectangular(content: content)
      case .circular: NeedsCircular(content: content)
      case .small: NeedsSmall(content: content)
      case .medium: NeedsMedium(content: content)
      case .large: NeedsLarge(content: content)
      }
    }
  }
}

/// The header all the larger sizes share: "Needs you" with the amber count,
/// or "All clear" when every computer said that nothing waits.
private struct NeedsHeader: View {
  let content: NeedsContent

  var body: some View {
    let ready = content.snapshot.state == .ready
    WidgetHeader(
      title: ready && content.allClear ? "All clear" : "Needs you",
      titleURL: ready ? PaneLinks.needs : PaneLinks.home,
      titleSpoken: ready ? content.headerSpoken : "Pane, Needs you. Loading.",
      chip: ready && content.needs > 0 ? "\(content.needs)" : nil,
      chipSpoken: "\(needYouText(content.needs)). Opens Needs you.",
      freshness: content.freshness
    )
  }
}

/// The card for the question that has waited longest: who asks and for how
/// long, the question, and the "Open to answer" pill. The whole card opens it.
private struct QuestionCard: View {
  let question: WaitingQuestion
  let now: Date
  /// Tighter spacing, for iPhones whose medium widget is shorter.
  var compact = false

  @Environment(\.look) private var look

  var body: some View {
    Tap(url: question.link, spoken: question.spoken(now: now)) {
      VStack(alignment: .leading, spacing: 0) {
        HStack(spacing: 7) {
          GlyphView(glyph: .needs)
          Text(question.from)
            .privacySensitive()
            .font(look.font(.name))
            .foregroundStyle(look.muted)
            .lineLimit(1)
          Spacer(minLength: 4)
          Text(Ages.short(since: question.at, now: now))
            .font(look.font(.label))
            .foregroundStyle(look.muted)
            .lineLimit(1)
            .fixedSize()
        }
        Text(question.question)
          .privacySensitive()
          .font(look.font(.question))
          .foregroundStyle(look.text)
          .lineLimit(1)
          .padding(.top, 2)
          .padding(.bottom, compact ? 4 : 6)
        Text("Open to answer")
          .font(look.font(.chip))
          .foregroundStyle(look.text)
          .lineLimit(1)
          .padding(.horizontal, 14)
          .padding(.vertical, compact ? 3 : 5)
          .background(look.wash, in: Capsule())
      }
      .padding(.horizontal, 11)
      .padding(.top, compact ? 6 : 7)
      .padding(.bottom, compact ? 6 : 9)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(look.raised, in: RoundedRectangle(cornerRadius: Metrics.cornerRadius, style: .continuous))
    }
  }
}

/// The card's shape in placeholder bars, for the first load.
private struct QuestionCardBones: View {
  @Environment(\.look) private var look

  var body: some View {
    VStack(alignment: .leading, spacing: 9) {
      Bone(fraction: 0.4, onRaised: true)
      Bone(fraction: 0.85, onRaised: true)
      Bone(fraction: 0.3, onRaised: true)
    }
    .padding(.horizontal, 11)
    .padding(.vertical, 11)
    .background(look.raised, in: RoundedRectangle(cornerRadius: Metrics.cornerRadius, style: .continuous))
  }
}

/// A working Pane's line: mark, name, age. Opens that Pane.
private struct WorkingLine: View {
  let row: PaneRow
  let now: Date
  let divider: Bool

  var body: some View {
    Tap(url: row.link, spoken: "\(row.name), \(row.statusWord), \(Ages.spoken(since: row.at, now: now)).") {
      LineRow(
        glyph: Glyph(row: row),
        name: row.name,
        trailing: row.fadedDetail ?? Ages.short(since: row.at, now: now),
        faded: row.faded,
        divider: divider
      )
    }
  }
}

/// Small: the count in large amber figures, the first question, and a footer.
/// One tap target, which opens Needs you in the app.
private struct NeedsSmall: View {
  let content: NeedsContent

  @Environment(\.look) private var look

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      switch content.snapshot.state {
      case .unpaired:
        UnpairedView(reason: "to answer agents from here.")
      case .loading:
        RoundedRectangle(cornerRadius: 8, style: .continuous)
          .fill(look.raised)
          .frame(width: 44, height: 44)
          .padding(.bottom, 12)
        Bone(fraction: 0.7).padding(.bottom, 9)
        Bone(fraction: 0.9)
        Filler()
      case .ready:
        if let first = content.waiting.first {
          HStack(spacing: 9) {
            Text("\(content.needs)")
              .font(look.font(size: 50, weight: .bold).monospacedDigit())
              .foregroundStyle(look.needs)
              .lineLimit(1)
              .minimumScaleFactor(0.5)
              .widgetAccentable()
            Text(content.needs == 1 ? "needs\nyou" : "need\nyou")
              .font(look.font(size: 15, weight: .semibold))
              .foregroundStyle(look.needs)
              .lineSpacing(-2)
              .fixedSize()
              .widgetAccentable()
          }
          .frame(height: 48)
          Text(first.from)
            .privacySensitive()
            .font(look.font(.name))
            .foregroundStyle(look.muted)
            .lineLimit(1)
            .padding(.top, 6)
          Text(first.question)
            .privacySensitive()
            .font(look.font(.detail))
            .foregroundStyle(look.text)
            .lineLimit(2)
            .padding(.top, 1)
        } else {
          HStack(spacing: 7) {
            PaneLogo()
            Text(content.allClear ? "All clear" : "Needs you")
              .font(look.font(.title))
              .foregroundStyle(look.text)
              .lineLimit(1)
          }
          .frame(height: Metrics.headerHeight)
          Text(content.unsure?.text ?? (content.working > 0 ? "\(content.working) working" : "Nothing needs you"))
            .privacySensitive(content.unsure != nil)
            .font(look.font(.body))
            .foregroundStyle(content.unsure == nil ? look.muted : look.needs)
            .lineLimit(2)
            .padding(.top, Metrics.headerGap)
        }
        Filler()
        FreshFooter(
          lead: !content.allClear && content.working > 0 ? "\(content.working) working" : nil,
          freshness: content.freshness
        )
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .spokenAsOne(spoken)
  }

  private var spoken: String {
    switch content.snapshot.state {
    case .unpaired:
      return "Pane. Pair a computer to answer agents from here. Opens Pane."
    case .loading:
      return "Pane, Needs you. Loading."
    case .ready:
      var parts = [content.headerSpoken]
      if let first = content.waiting.first {
        parts.append("\(first.from): \(first.question)")
      }
      if content.working > 0 { parts.append("\(content.working) working.") }
      parts.append("Opens Needs you.")
      return parts.joined(separator: " ")
    }
  }
}

/// Medium: the header, the first question's card and a footer; or the working
/// Panes when nothing waits.
private struct NeedsMedium: View {
  let content: NeedsContent

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      switch content.snapshot.state {
      case .unpaired:
        UnpairedView(reason: "to answer agents from here.")
      case .loading:
        NeedsHeader(content: content)
        QuestionCardBones()
        Filler()
      case .ready:
        NeedsHeader(content: content)
        if let first = content.waiting.first {
          // The tallest layout that fits: shorter iPhones get the tighter
          // card, and the shortest lose the footer before the card is cut.
          ViewThatFits(in: .vertical) {
            card(first, compact: false, footer: true)
            card(first, compact: true, footer: true)
            card(first, compact: true, footer: false)
          }
          Filler()
        } else {
          AllClearLines(content: content, limit: 3)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  private func card(_ question: WaitingQuestion, compact: Bool, footer: Bool) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      QuestionCard(question: question, now: content.now, compact: compact)
      if footer, let line = content.footer {
        FooterText(text: line.text, amber: line.amber)
          .padding(.top, compact ? 4 : 5)
      }
    }
  }
}

/// Nothing is known to wait: the working Panes take the space, or one line says
/// so. When a computer didn't answer, a line under them says that.
private struct AllClearLines: View {
  let content: NeedsContent
  let limit: Int

  var body: some View {
    let unsure = content.unsure
    let rows = Array(content.snapshot.working.prefix(unsure == nil ? limit : limit - 1))
    if rows.isEmpty {
      CenterMessage(title: unsure?.text ?? "Nothing needs you")
        .privacySensitive(unsure != nil)
    } else {
      ForEach(Array(rows.enumerated()), id: \.offset) { item in
        WorkingLine(row: item.element, now: content.now, divider: item.offset > 0)
      }
      Filler()
      if let unsure {
        FooterText(text: unsure.text, amber: true)
          .privacySensitive()
      }
    }
  }
}

/// Large: the card, the other questions as one-line rows, then the working
/// Panes for as far as the height allows.
private struct NeedsLarge: View {
  let content: NeedsContent

  @Environment(\.look) private var look

  // What each block takes at most, to work out how many rows fit.
  private static let cardHeight: CGFloat = 92
  private static let footerHeight: CGFloat = 22

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      switch content.snapshot.state {
      case .unpaired:
        UnpairedView(reason: "to answer agents from here.")
      case .loading:
        NeedsHeader(content: content)
        QuestionCardBones()
        BoneRows(count: 3).padding(.top, 6)
        Filler()
      case .ready:
        NeedsHeader(content: content)
        if let first = content.waiting.first {
          GeometryReader { space in
            list(first: first, height: space.size.height)
          }
        } else {
          if !content.snapshot.working.isEmpty {
            SectionLabel(text: "Working")
          }
          AllClearLines(content: content, limit: 7)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  /// Fills `height` with the card, then questions, then working Panes.
  private func list(first: WaitingQuestion, height: CGFloat) -> some View {
    let footer = content.footerForLarge
    var room = height - NeedsLarge.cardHeight - (footer == nil ? 0 : NeedsLarge.footerHeight)
    let others = Array(content.waiting.dropFirst().prefix(max(0, min(3, Int(room / Metrics.rowHeight)))))
    room -= CGFloat(others.count) * Metrics.rowHeight
    let workingRoom = Int((room - Metrics.sectionHeight) / Metrics.lineHeight)
    let working = Array(content.snapshot.working.prefix(max(0, workingRoom)))

    return VStack(alignment: .leading, spacing: 0) {
      QuestionCard(question: first, now: content.now)
        .padding(.bottom, 5)
      ForEach(Array(others.enumerated()), id: \.offset) { item in
        QuestionRow(question: item.element, now: content.now)
      }
      if !working.isEmpty {
        SectionLabel(text: "Working")
        ForEach(Array(working.enumerated()), id: \.offset) { item in
          WorkingLine(row: item.element, now: content.now, divider: item.offset > 0)
        }
      }
      Filler()
      if let footer {
        FooterText(text: footer, amber: true)
      }
    }
  }
}

private extension NeedsContent {
  /// The large size lists what else is going on, so its footer only speaks
  /// up when the data can't be trusted.
  var footerForLarge: String? {
    guard let footer, footer.amber else { return nil }
    return footer.text
  }
}

/// A further question in the large size: who asks, the question, "Open".
/// Recent Panes set to Show Pinned lists what waits outside the pins with it.
struct QuestionRow: View {
  let question: WaitingQuestion
  let now: Date

  @Environment(\.look) private var look

  var body: some View {
    Tap(url: question.link, spoken: question.spoken(now: now)) {
      HStack(spacing: 10) {
        GlyphView(glyph: .needs).frame(width: 12)
        VStack(alignment: .leading, spacing: 1) {
          Text(question.from)
            .privacySensitive()
            .font(look.font(.name))
            .foregroundStyle(look.text)
            .lineLimit(1)
          Text(question.question)
            .privacySensitive()
            .font(look.font(.detail))
            .foregroundStyle(look.muted)
            .lineLimit(1)
        }
        Spacer(minLength: 4)
        Pill(text: "Open")
      }
      .flexibleHeight(Metrics.rowHeight)
    }
  }
}

// MARK: - Lock screen

/// Beside the date: "2 need you", "All clear", or why the phone can't say.
private struct NeedsInline: View {
  let content: NeedsContent

  var body: some View {
    switch content.snapshot.state {
    case .unpaired: Text("Pair a computer")
    case .loading: Text("Pane")
    case .ready: Text(content.allClear ? "All clear" : content.unsure?.locked ?? needYouText(content.needs))
    }
  }
}

/// Counts only. The lock screen is read by anyone near the phone, so it never
/// shows who asks or what they ask.
private struct NeedsRectangular: View {
  let content: NeedsContent

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      switch content.snapshot.state {
      case .unpaired:
        Text("Pane").font(.headline).widgetAccentable()
        Text("Pair a computer to answer agents from here.").font(.caption).lineLimit(2)
      case .loading:
        Text("Pane").font(.headline).widgetAccentable()
        Text("Loading").font(.caption)
      case .ready:
        if let unsure = content.unsure {
          Text(unsure.locked).font(.headline).lineLimit(1).minimumScaleFactor(0.8).widgetAccentable()
          Text("Something may need you").font(.caption).lineLimit(1)
        } else if !content.allClear {
          Text(needYouText(content.needs)).font(.headline).lineLimit(1).widgetAccentable()
          if content.working > 0 {
            Text("\(content.working) working").font(.caption).lineLimit(1)
          }
          Text("Open Pane to answer").font(.caption).lineLimit(1)
        } else {
          Text("All clear").font(.headline).widgetAccentable()
          Text(content.working > 0 ? "\(content.working) working" : "Nothing needs you").font(.caption).lineLimit(1)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// The count over "need you", or a dash when the phone can't vouch for a zero.
private struct NeedsCircular: View {
  let content: NeedsContent

  var body: some View {
    CircularCount(
      value: content.snapshot.state == .ready ? (content.unsure == nil ? "\(content.needs)" : "–") : nil,
      caption: content.needs == 1 ? "needs you" : "need you",
      spoken: content.snapshot.state == .ready ? "\(content.unsure?.locked ?? needYouText(content.needs))." : "Pane."
    )
  }
}
