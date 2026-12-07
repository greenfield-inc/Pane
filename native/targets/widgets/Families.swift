import WidgetKit

/// The six sizes every Pane widget draws: three on the home screen (StandBy
/// reuses the small one) and three on the lock screen. This file is the only
/// place that names WidgetKit's lock-screen families, so the layouts switch
/// over this enum instead.
enum PaneFamily {
  case small, medium, large, inline, rectangular, circular

  init(_ family: WidgetFamily) {
    switch family {
    case .systemSmall: self = .small
    case .systemMedium: self = .medium
    case .systemLarge: self = .large
    case .accessoryInline: self = .inline
    case .accessoryRectangular: self = .rectangular
    case .accessoryCircular: self = .circular
    // A size we never asked for: the medium layout is the safest to draw.
    default: self = .medium
    }
  }

  static let supported: [WidgetFamily] = [
    .systemSmall, .systemMedium, .systemLarge,
    .accessoryInline, .accessoryRectangular, .accessoryCircular,
  ]

  /// Lock-screen sizes: one colour, no room for rows, one tap target.
  var isAccessory: Bool {
    self == .inline || self == .rectangular || self == .circular
  }

  /// iOS honours `Link` only in the medium and large sizes; the others get one
  /// `widgetURL` for the whole widget.
  var allowsLinks: Bool {
    self == .medium || self == .large
  }
}
