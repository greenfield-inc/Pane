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
struct AppearanceIntent: WidgetConfigurationIntent {
  static let title: LocalizedStringResource = "Appearance"
  static let description = IntentDescription("How this widget looks.")

  @Parameter(title: "Appearance", default: .system)
  var appearance: WidgetAppearance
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
