import SwiftUI
import WidgetKit

extension Color {
  /// A colour from 0xRRGGBB.
  init(hex: UInt32, opacity: Double = 1) {
    self.init(
      .sRGB,
      red: Double((hex >> 16) & 0xff) / 255,
      green: Double((hex >> 8) & 0xff) / 255,
      blue: Double(hex & 0xff) / 255,
      opacity: opacity
    )
  }

  /// A colour from "#rrggbb", or nil when the text is anything else.
  init?(hexText: String) {
    let digits = hexText.hasPrefix("#") ? String(hexText.dropFirst()) : hexText
    guard digits.count == 6, let value = UInt32(digits, radix: 16) else { return nil }
    self.init(hex: value)
  }
}

/// The roles text plays in the widgets, on the app's type scale.
enum TextRole {
  /// Widget title, 16 semibold.
  case title
  /// A card's question, 16 semibold.
  case question
  /// A row's name, 14 medium.
  case name
  /// Running text, 14.
  case body
  /// A row's second line, a footer, a note, 13.
  case detail
  /// A chip or pill, 13 semibold.
  case chip
  /// Ages, the freshness label, axis text, 12.
  case label
  /// A section label, 12 semibold.
  case section
}

/// Everything a widget view needs to know about how it is being shown: the
/// colours for this theme, whether the system has taken colour away, how much
/// to enlarge text, and whether parts can be tapped on their own.
struct Look {
  var background: Color
  var raised: Color
  var text: Color
  var muted: Color
  var hairline: Color
  var working: Color
  var needs: Color
  var ready: Color
  var neutral: Color
  var allPanes: Color
  var button: Color
  var onButton: Color
  /// The soft fill behind text: pills and loading bars drawn on a raised surface.
  var wash: Color
  /// The amber fill behind the "need you" chip and the note bar.
  var needsWash: Color
  /// False in iOS's tinted and clear home screens, StandBy's night mode and on
  /// the lock screen, where the system draws the widget in one colour. Shapes
  /// and opacity then carry what colour can't.
  var fullColor: Bool
  var dark: Bool
  /// True where `Link` works (medium and large).
  var linksAllowed: Bool
  /// Text grows a little with the phone's text size; rows keep their height.
  var textScale: CGFloat

  static func make(dark: Bool, fullColor: Bool, linksAllowed: Bool, textScale: CGFloat) -> Look {
    guard fullColor else {
      // One colour: white at different strengths, which the system then tints.
      let ink = Color.white
      return Look(
        background: .clear,
        raised: ink.opacity(0.12),
        text: ink,
        muted: ink.opacity(0.62),
        hairline: ink.opacity(0.22),
        working: ink,
        needs: ink,
        ready: ink,
        neutral: ink,
        allPanes: ink,
        button: ink.opacity(0.3),
        onButton: ink,
        wash: ink.opacity(0.12),
        needsWash: ink.opacity(0.16),
        fullColor: false,
        dark: true,
        linksAllowed: linksAllowed,
        textScale: textScale
      )
    }
    if dark {
      let text = Color(hex: 0xe6edf3)
      let amber = Color(hex: 0xd29922)
      return Look(
        background: Color(hex: 0x0d1117),
        raised: Color(hex: 0x161b22),
        text: text,
        muted: Color(hex: 0x7d8590),
        hairline: Color(hex: 0xf0f6fc, opacity: 0.10),
        working: Color(hex: 0x1f6feb),
        needs: amber,
        ready: Color(hex: 0x3fb950),
        neutral: Color(hex: 0x6e7681),
        allPanes: Color(hex: 0xc084fc),
        button: Color(hex: 0x1f6feb),
        onButton: .white,
        wash: text.opacity(0.10),
        needsWash: amber.opacity(0.16),
        fullColor: true,
        dark: true,
        linksAllowed: linksAllowed,
        textScale: textScale
      )
    }
    let text = Color(hex: 0x1f2328)
    let amber = Color(hex: 0x9a6700)
    return Look(
      background: Color(hex: 0xffffff),
      raised: Color(hex: 0xf6f8fa),
      text: text,
      muted: Color(hex: 0x6b7280),
      hairline: Color(hex: 0x1f2328, opacity: 0.12),
      working: Color(hex: 0x2563eb),
      needs: amber,
      ready: Color(hex: 0x1a7f37),
      neutral: Color(hex: 0x6b7280),
      allPanes: Color(hex: 0xa855f7),
      button: Color(hex: 0x2563eb),
      onButton: .white,
      wash: text.opacity(0.10),
      needsWash: amber.opacity(0.16),
      fullColor: true,
      dark: false,
      linksAllowed: linksAllowed,
      textScale: textScale
    )
  }

  func status(_ status: PaneStatus) -> Color {
    switch status {
    case .working: return working
    case .needs: return needs
    case .ready: return ready
    case .idle: return neutral
    }
  }

  /// A machine's own colour for this theme; plain ink when colour is off.
  func machine(_ color: ThemedHex) -> Color {
    guard fullColor else { return text }
    return Color(hexText: dark ? color.dark : color.light) ?? neutral
  }

  func font(_ role: TextRole) -> Font {
    switch role {
    case .title, .question: return .system(size: 16 * textScale, weight: .semibold)
    case .name: return .system(size: 14 * textScale, weight: .medium)
    case .body: return .system(size: 14 * textScale)
    case .detail: return .system(size: 13 * textScale)
    case .chip: return .system(size: 13 * textScale, weight: .semibold)
    case .label: return .system(size: 12 * textScale)
    case .section: return .system(size: 12 * textScale, weight: .semibold)
    }
  }

  /// A number or a small label at a size of its own, still following the text scale.
  func font(size: CGFloat, weight: Font.Weight = .regular) -> Font {
    .system(size: size * textScale, weight: weight)
  }

  /// How much larger than the design text is drawn at the phone's text size.
  /// The cap is low because a widget can't grow or scroll.
  static func textScale(for size: DynamicTypeSize) -> CGFloat {
    if size <= .large { return 1 }
    if size == .xLarge { return 1.05 }
    return 1.1
  }
}

private struct LookKey: EnvironmentKey {
  static let defaultValue = Look.make(dark: true, fullColor: true, linksAllowed: false, textScale: 1)
}

extension EnvironmentValues {
  var look: Look {
    get { self[LookKey.self] }
    set { self[LookKey.self] = newValue }
  }
}
