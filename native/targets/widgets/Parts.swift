import SwiftUI
import WidgetKit

// The pieces the three widgets share: the frame that sets colours and the
// background, the header, rows, pills, loading bars and the states that look
// the same everywhere. Sizes come from the approved drawings.

/// Row and block heights, in points, as drawn for the tallest iPhone widgets.
/// Smaller iPhones give the same widget less height, so rows may shrink to
/// about three quarters of these (`flexibleHeight`) before anything is cut.
enum Metrics {
  static let headerHeight: CGFloat = 22
  static let headerGap: CGFloat = 7
  static let lineHeight: CGFloat = 35
  static let smallLineHeight: CGFloat = 30
  static let rowHeight: CGFloat = 42
  static let sectionHeight: CGFloat = 21
  static let cornerRadius: CGFloat = 15
  static let boneHeight: CGFloat = 11
}

/// Wraps a widget's content: works out the look for this theme and size, gives
/// it to every view below, sets the tap target for the whole widget and the
/// system-managed background.
struct WidgetFrame<Content: View>: View {
  /// Where a tap goes when it lands on no link, or in a size without links.
  let url: URL
  @ViewBuilder let content: (PaneFamily) -> Content

  @Environment(\.widgetFamily) private var widgetFamily
  @Environment(\.widgetRenderingMode) private var renderingMode
  @Environment(\.colorScheme) private var colorScheme
  @Environment(\.appearance) private var appearance
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    let family = PaneFamily(widgetFamily)
    // Light and Dark hold the widget to one palette; System follows the phone.
    let dark = appearance.isDark(in: colorScheme)
    let look = Look.make(
      dark: dark,
      fullColor: renderingMode == .fullColor && !family.isAccessory,
      linksAllowed: family.allowsLinks,
      textScale: Look.textScale(for: dynamicTypeSize)
    )
    content(family)
      .environment(\.look, look)
      // System styles used below (a secondary text colour, say) follow the pick too,
      // where iOS leaves the widget its colours.
      .environment(\.colorScheme, !look.fullColor ? colorScheme : dark ? .dark : .light)
      .widgetURL(url)
      .containerBackground(for: .widget) {
        if family == .circular {
          AccessoryWidgetBackground()
        } else if family.isAccessory {
          Color.clear
        } else {
          look.background
        }
      }
  }
}

/// A part that opens its own link where iOS allows that (medium and large),
/// with the sentence VoiceOver reads for it. In the other sizes it is plain
/// content and the widget's single tap target applies.
struct Tap<Content: View>: View {
  let url: URL
  let spoken: String
  @ViewBuilder let content: () -> Content

  @Environment(\.look) private var look
  @Environment(\.redactionReasons) private var redaction

  var body: some View {
    if look.linksAllowed {
      Link(destination: url) {
        content().contentShape(Rectangle())
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(redaction.contains(.privacy) ? lockedSpoken : spoken)
    } else {
      content()
    }
  }
}

/// The empty space that pushes a footer to the bottom. Its low priority lets
/// the rows above take their full height first; a plain `Spacer` would be
/// handed an equal share and squeeze them.
struct Filler: View {
  var body: some View {
    Spacer(minLength: 0).layoutPriority(-1)
  }
}

extension View {
  /// The drawn height when there is room, down to 72% of it when there is not.
  func flexibleHeight(_ height: CGFloat, alignment: Alignment = .center) -> some View {
    frame(minHeight: height * 0.72, maxHeight: height, alignment: alignment)
  }

  /// Reads a whole widget (or a part without its own link) as one sentence.
  func spokenAsOne(_ sentence: String) -> some View {
    modifier(SpokenAsOne(sentence: sentence))
  }
}

/// What VoiceOver says in place of a sentence while iOS hides private text
/// (the phone is locked): sentences carry Pane names and questions.
let lockedSpoken = "Pane. Unlock to see."

private struct SpokenAsOne: ViewModifier {
  let sentence: String

  @Environment(\.redactionReasons) private var redaction

  func body(content: Content) -> some View {
    content
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(redaction.contains(.privacy) ? lockedSpoken : sentence)
  }
}

/// The amber "need you" chip in a header.
struct NeedChip: View {
  let text: String

  @Environment(\.look) private var look

  var body: some View {
    HStack(spacing: 5) {
      GlyphView(glyph: .needs)
      Text(text)
        .font(look.font(.chip))
        .foregroundStyle(look.needs)
        .lineLimit(1)
        .widgetAccentable()
    }
    .padding(.leading, 7)
    .padding(.trailing, 9)
    .padding(.vertical, 2)
    .background(look.needsWash, in: Capsule())
  }
}

/// The freshness label: muted, amber when the data is old.
struct FreshnessText: View {
  let freshness: Freshness
  var prefix: String = ""

  @Environment(\.look) private var look

  var body: some View {
    Text(prefix + freshness.text)
      .font(look.font(.label))
      .foregroundStyle(freshness.amber ? look.needs : look.muted)
      .lineLimit(1)
  }
}

/// The top line of a widget: logo and title, an optional chip, and how fresh
/// the data is. Logo and title open one link, the chip its own.
struct WidgetHeader: View {
  let title: String
  let titleURL: URL
  /// What VoiceOver says for the logo and title.
  let titleSpoken: String
  var chip: String?
  var chipURL: URL = PaneLinks.needs
  var chipSpoken: String = ""
  var freshness: Freshness?

  @Environment(\.look) private var look

  var body: some View {
    HStack(spacing: 7) {
      Tap(url: titleURL, spoken: titleSpoken) {
        HStack(spacing: 7) {
          PaneLogo()
          Text(title)
            .font(look.font(.title))
            .foregroundStyle(look.text)
            .lineLimit(1)
        }
      }
      .layoutPriority(1)
      if let chip {
        Tap(url: chipURL, spoken: chipSpoken) {
          NeedChip(text: chip)
        }
      }
      Spacer(minLength: 0)
      if let freshness {
        FreshnessText(freshness: freshness)
      }
    }
    .frame(height: Metrics.headerHeight)
    .padding(.bottom, Metrics.headerGap)
  }
}

/// A one-line row: mark, name, and a short text at the right (an age, or
/// "Needs you"). When the name doesn't fit, the right text goes before the
/// name is cut short.
struct LineRow: View {
  let glyph: Glyph
  let name: String
  var trailing: String?
  var trailingAmber = false
  var faded = false
  /// A hairline above every row but the first under a header or label.
  var divider = true
  var height: CGFloat = Metrics.lineHeight

  @Environment(\.look) private var look

  var body: some View {
    HStack(spacing: 10) {
      GlyphView(glyph: glyph).frame(width: 12)
      ViewThatFits(in: .horizontal) {
        if let trailing {
          HStack(spacing: 8) {
            nameText.fixedSize()
            Spacer(minLength: 0)
            Text(trailing)
              .font(look.font(.label))
              .foregroundStyle(trailingAmber ? look.needs : look.muted)
              .lineLimit(1)
              .fixedSize()
          }
        }
        HStack(spacing: 0) {
          nameText
          Spacer(minLength: 0)
        }
      }
    }
    .opacity(faded ? 0.45 : 1)
    .flexibleHeight(height)
    .overlay(alignment: .top) {
      if divider {
        Rectangle().fill(look.hairline).frame(height: 1)
      }
    }
  }

  private var nameText: some View {
    Text(name)
      .privacySensitive()
      .font(look.font(.name))
      .foregroundStyle(look.text)
      .lineLimit(1)
      .truncationMode(.tail)
  }
}

/// A two-line row for the large sizes: mark, name over a detail line, and the
/// machine's square at the right.
struct DetailRow: View {
  let row: PaneRow
  let now: Date

  @Environment(\.look) private var look

  var body: some View {
    HStack(spacing: 10) {
      GlyphView(glyph: Glyph(row: row)).frame(width: 12)
      VStack(alignment: .leading, spacing: 1) {
        Text(row.name)
          .privacySensitive()
          .font(look.font(.name))
          .foregroundStyle(look.text)
          .lineLimit(1)
        Text(row.detailLine(now: now))
          .font(look.font(.detail))
          .foregroundStyle(row.status == .needs && !row.faded && !row.paused ? look.needs : look.muted)
          .lineLimit(1)
      }
      Spacer(minLength: 0)
      GlyphView(glyph: .machine(row.machineColor))
    }
    .opacity(row.faded ? 0.45 : 1)
    .flexibleHeight(Metrics.rowHeight)
  }
}

/// "Pinned", "Recent", "Working", "Last 2 hours": sentence case, muted.
struct SectionLabel: View {
  let text: String

  @Environment(\.look) private var look

  var body: some View {
    Text(text)
      .font(look.font(.section))
      .foregroundStyle(look.muted)
      .lineLimit(1)
      .frame(maxWidth: .infinity, alignment: .bottomLeading)
      .flexibleHeight(Metrics.sectionHeight, alignment: .bottom)
      .accessibilityAddTraits(.isHeader)
  }
}

/// The amber bar that says a computer can't be reached.
struct NoteBar: View {
  let text: String

  @Environment(\.look) private var look

  var body: some View {
    Text(text)
      .font(look.font(.detail))
      .foregroundStyle(look.needs)
      .lineLimit(1)
      .padding(.horizontal, 10)
      .padding(.vertical, 5)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(look.needsWash, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
  }
}

/// A footer line: muted, one line.
struct FooterText: View {
  let text: String
  var amber = false

  @Environment(\.look) private var look

  var body: some View {
    Text(text)
      .font(look.font(.detail))
      .foregroundStyle(amber ? look.needs : look.muted)
      .lineLimit(1)
      .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// A small widget's footer: a muted part, then the freshness, which turns
/// amber alone when the data is old.
struct FreshFooter: View {
  var lead: String?
  let freshness: Freshness?

  @Environment(\.look) private var look

  var body: some View {
    // "3 min ago" when it fits beside the lead, else the shorter "3 min".
    ViewThatFits(in: .horizontal) {
      line(freshness?.text)
      line(freshness?.short)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func line(_ fresh: String?) -> some View {
    HStack(spacing: 4) {
      if let lead {
        Text(lead).foregroundStyle(look.muted)
        if fresh != nil {
          Text("·").foregroundStyle(look.muted)
        }
      }
      if let fresh {
        Text(fresh)
          .foregroundStyle(freshness?.amber == true ? look.needs : look.muted)
      }
    }
    .font(look.font(.detail))
    .lineLimit(1)
  }
}

/// A rounded label that looks like a button. `primary` is the filled "Open
/// Pane"; the quiet one is "Open to answer". The tap belongs to whatever
/// contains it.
struct Pill: View {
  let text: String
  var primary = false

  @Environment(\.look) private var look

  var body: some View {
    Text(text)
      .font(look.font(.chip))
      .foregroundStyle(primary ? look.onButton : look.text)
      .lineLimit(1)
      .padding(.horizontal, 14)
      .padding(.vertical, 5)
      .background(primary ? look.button : look.wash, in: Capsule())
  }
}

/// A grey placeholder bar, `fraction` of the available width.
struct Bone: View {
  var fraction: CGFloat = 1
  var height: CGFloat = Metrics.boneHeight
  /// On a raised surface the bar needs the wash to show against it.
  var onRaised = false

  @Environment(\.look) private var look

  var body: some View {
    GeometryReader { space in
      RoundedRectangle(cornerRadius: 5, style: .continuous)
        .fill(onRaised ? look.wash : look.raised)
        .frame(width: max(0, space.size.width * fraction))
    }
    .frame(height: height)
    .accessibilityHidden(true)
  }
}

/// Placeholder rows in the shape of a list, for the first load.
struct BoneRows: View {
  var count = 3
  var height: CGFloat = Metrics.lineHeight

  private static let widths: [CGFloat] = [0.62, 0.78, 0.5, 0.7, 0.56, 0.74]

  var body: some View {
    VStack(spacing: 0) {
      ForEach(0..<count, id: \.self) { index in
        Bone(fraction: BoneRows.widths[index % BoneRows.widths.count])
          .flexibleHeight(height)
      }
    }
  }
}

/// No computer paired: the logo, one sentence and "Open Pane", centred. The
/// same in every home-screen size; the whole widget opens the app.
struct UnpairedView: View {
  /// What follows "Pair a computer": "to see your Panes here."
  let reason: String

  @Environment(\.look) private var look

  var body: some View {
    VStack(spacing: 3) {
      PaneLogo(size: 26)
      Text("Pair a computer")
        .font(look.font(.title))
        .foregroundStyle(look.text)
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .padding(.top, 2)
      Text(reason)
        .font(look.font(.detail))
        .foregroundStyle(look.muted)
        .multilineTextAlignment(.center)
        .lineLimit(2)
        .minimumScaleFactor(0.85)
        .padding(.bottom, 4)
      Pill(text: "Open Pane", primary: true)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .spokenAsOne("Pane. Pair a computer \(reason) Opens Pane.")
  }
}

/// A centred two-line message for an empty widget.
struct CenterMessage: View {
  let title: String
  var detail: String?

  @Environment(\.look) private var look

  var body: some View {
    VStack(spacing: 4) {
      Text(title)
        .font(look.font(size: 14, weight: .semibold))
        .foregroundStyle(look.text)
        .multilineTextAlignment(.center)
      if let detail {
        Text(detail)
          .font(look.font(.detail))
          .foregroundStyle(look.muted)
          .multilineTextAlignment(.center)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

/// A machine's last two hours as 24 small bars, oldest at the left. Height
/// says what happened even without colour: tall when the machine needed the
/// person, mid while working or ready, low when idle, hollow when offline.
struct StripView: View {
  let strip: String

  @Environment(\.look) private var look

  private static let slots = 24
  private static let boxHeight: CGFloat = 9

  var body: some View {
    HStack(alignment: .bottom, spacing: 1.5) {
      ForEach(Array(StripView.letters(strip).enumerated()), id: \.offset) { slot in
        bar(slot.element).frame(maxWidth: .infinity)
      }
    }
    .frame(height: StripView.boxHeight, alignment: .bottom)
    .widgetAccentable()
    .accessibilityHidden(true)
  }

  /// Exactly 24 letters: the newest 24 of a longer strip, and unknown slots
  /// added at the old end of a shorter one.
  static func letters(_ strip: String) -> [Character] {
    let newest = Array(strip.suffix(slots))
    return Array(repeating: Character("o"), count: slots - newest.count) + newest
  }

  @ViewBuilder private func bar(_ letter: Character) -> some View {
    let shape = RoundedRectangle(cornerRadius: 1.5)
    switch letter {
    case "b": shape.fill(look.needs).frame(height: 9)
    case "w": shape.fill(look.working).frame(height: 5)
    case "d": shape.fill(look.ready).opacity(look.fullColor ? 1 : 0.7).frame(height: 5)
    case "i": shape.fill(look.neutral.opacity(0.45)).frame(height: 2)
    // Offline, or a letter this version doesn't know.
    default: shape.strokeBorder(look.neutral.opacity(0.6), lineWidth: 1).frame(height: 5)
    }
  }
}

/// One of Home's four counts as a tile.
struct CountTile: View {
  enum Kind: CaseIterable {
    case all, needs, working, pinned

    var label: String {
      switch self {
      case .all: return "All panes"
      case .needs: return "Needs you"
      case .working: return "Working"
      case .pinned: return "Pinned"
      }
    }

    var glyph: Glyph {
      switch self {
      case .all: return .allPanes
      case .needs: return .needs
      case .working: return .working
      case .pinned: return .pinned
      }
    }

    var url: URL {
      switch self {
      case .all: return PaneLinks.all
      case .needs: return PaneLinks.needs
      case .working: return PaneLinks.working
      case .pinned: return PaneLinks.pinned
      }
    }

    func count(in counts: PaneCounts) -> Int? {
      switch self {
      case .all: return counts.all
      case .needs: return counts.needs
      case .working: return counts.working
      case .pinned: return counts.pinned
      }
    }
  }

  let kind: Kind
  /// Nil draws a dash: a count the phone can't vouch for.
  let count: Int?
  var loading = false
  /// Old data in the small size, which has no freshness label: the number dims.
  var dimmed = false
  var numberSize: CGFloat = 20
  var labelSize: CGFloat = 11
  var glyphSize: CGFloat = 7
  var padding: CGFloat = 8
  var labelGap: CGFloat = 4

  @Environment(\.look) private var look

  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      if loading {
        RoundedRectangle(cornerRadius: 5, style: .continuous)
          .fill(look.wash)
          .frame(width: numberSize, height: numberSize * 0.8)
          .padding(.vertical, numberSize * 0.15)
      } else {
        Text(count.map(String.init) ?? "–")
          .font(look.font(size: numberSize, weight: .semibold).monospacedDigit())
          .foregroundStyle(kind == .needs && (count ?? 0) > 0 ? look.needs : look.text)
          .lineLimit(1)
          .minimumScaleFactor(0.6)
          .opacity(dimmed ? 0.45 : 1)
          .widgetAccentable(kind == .needs && (count ?? 0) > 0)
      }
      HStack(spacing: labelGap) {
        GlyphView(glyph: kind.glyph, size: glyphSize)
        Text(kind.label)
          .font(look.font(size: labelSize))
          .foregroundStyle(look.muted)
          .lineLimit(1)
          .minimumScaleFactor(0.6)
      }
    }
    .padding(.horizontal, padding)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    .background(look.raised, in: RoundedRectangle(cornerRadius: Metrics.cornerRadius, style: .continuous))
  }

  /// "Needs you, 2. Opens Needs you."
  var spoken: String {
    if loading { return "\(kind.label), loading." }
    let value = count.map(String.init) ?? "unknown"
    return "\(kind.label), \(value). Opens \(kind.label)."
  }
}
