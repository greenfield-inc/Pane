import AppIntents
import SwiftUI
import WidgetKit

/// How one widget is drawn. The person picks it per widget, in the widget's
/// own Edit Widget sheet.
enum WidgetAppearance: String, AppEnum {
  /// Follows the phone: light or dark with the phone's mode.
  case system
  /// Pane's light colours, whatever the phone is set to.
  case light
  /// Pane's dark colours, whatever the phone is set to.
  case dark

  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Appearance"
  static let caseDisplayRepresentations: [WidgetAppearance: DisplayRepresentation] = [
    .system: "System",
    .light: "Light",
    .dark: "Dark",
  ]

  /// Whether the widget draws in dark colours when the phone's mode is `scheme`.
  func isDark(in scheme: ColorScheme) -> Bool {
    switch self {
    case .system: return scheme == .dark
    case .light: return false
    case .dark: return true
    }
  }
}

/// The settings every Pane widget has. A widget placed before this setting
/// existed has no saved value and gets the default, System, which draws as it
/// did before.
///
/// Light and Dark apply where iOS lets a widget keep its colours. In iOS's
/// tinted and clear home-screen styles, in StandBy's night mode and on the lock
/// screen the system draws every widget in one colour, whatever is picked here.
struct AppearanceIntent: WidgetConfigurationIntent, PaneWidgetIntent {
  static let title: LocalizedStringResource = "Appearance"
  static let description = IntentDescription("How this widget looks.")

  @Parameter(title: "Appearance", default: .system)
  var appearance: WidgetAppearance
}

/// What Recent Panes lists. Only Recent Panes has this setting.
enum RecentShow: String, AppEnum {
  /// The pinned Panes, then the ones last opened: what the widget drew before
  /// the setting existed.
  case pinnedAndRecent
  /// Only the pinned Panes; the large size adds what waits on the person
  /// outside them.
  case pinned

  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Show"
  static let caseDisplayRepresentations: [RecentShow: DisplayRepresentation] = [
    .pinnedAndRecent: "Pinned and recent",
    .pinned: "Pinned",
  ]
}

/// Recent Panes' settings: Appearance, and Show beside it. It is its own type
/// because the other two widgets must not offer Show. A Recent Panes widget
/// placed before this type existed was set up with `AppearanceIntent`; iOS
/// may not carry its Appearance pick over, in which case it starts again
/// from System (the plan's R-4).
struct RecentIntent: WidgetConfigurationIntent, PaneWidgetIntent {
  static let title: LocalizedStringResource = "Recent Panes"
  static let description = IntentDescription("How this widget looks and which Panes it lists.")

  @Parameter(title: "Appearance", default: .system)
  var appearance: WidgetAppearance

  @Parameter(title: "Show", default: .pinnedAndRecent)
  var show: RecentShow
}

/// The settings a Pane widget's timeline reads. Each intent also names
/// `WidgetConfigurationIntent` itself, so the App Intents build step finds it.
protocol PaneWidgetIntent {
  var appearance: WidgetAppearance { get }
  /// Recent Panes' Show; the other widgets have none and list as before.
  var show: RecentShow { get }
}

extension PaneWidgetIntent {
  var show: RecentShow { .pinnedAndRecent }
}

private struct AppearanceKey: EnvironmentKey {
  static let defaultValue = WidgetAppearance.system
}

extension EnvironmentValues {
  /// The appearance picked for the widget being drawn.
  var appearance: WidgetAppearance {
    get { self[AppearanceKey.self] }
    set { self[AppearanceKey.self] = newValue }
  }
}
