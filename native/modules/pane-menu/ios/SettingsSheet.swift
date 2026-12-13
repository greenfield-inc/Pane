import SwiftUI
import UIKit

/// What the settings sheet shows: groups of controls, each a list of choices
/// with one checked, or an On/Off switch. Built from the plain values JavaScript sends.
struct SettingsSheet {
  struct Option: Identifiable {
    let value: String
    let title: String
    var id: String { value }
  }

  struct Control: Identifiable {
    let id: String
    let title: String
    /// A switch when both are set: the values that mean on and off.
    let on: String?
    let off: String?
    var value: String
    let options: [Option]
    var isSwitch: Bool { on != nil && off != nil }
  }

  struct Group: Identifiable {
    let id: String
    var controls: [Control]
  }

  var title: String
  var disabled: Bool
  var groups: [Group]

  init(_ config: [String: Any]) {
    title = config["title"] as? String ?? ""
    disabled = config["disabled"] as? Bool ?? false
    let raw = config["groups"] as? [[[String: Any]]] ?? []
    groups = raw.map { group in
      let controls = group.map { control in
        Control(
          id: control["id"] as? String ?? "",
          title: control["title"] as? String ?? "",
          on: control["on"] as? String,
          off: control["off"] as? String,
          value: control["value"] as? String ?? "",
          options: (control["options"] as? [[String: Any]] ?? []).map {
            Option(value: $0["value"] as? String ?? "", title: $0["title"] as? String ?? "")
          }
        )
      }
      return Group(id: controls.map(\.id).joined(separator: "+"), controls: controls)
    }
  }
}

final class SettingsSheetModel: ObservableObject {
  @Published var settings: SettingsSheet
  /// The sheet stands below the iPhone Duo's status column (its half height), so it can run the window's full width.
  @Published var belowColumn = true
  var onChange: (String, String) -> Void = { _, _ in }
  var onDone: () -> Void = {}

  init(_ settings: SettingsSheet) {
    self.settings = settings
  }

  /// Shows the pick at once; JavaScript sends the settings again when the agent has taken it, or not.
  func pick(_ group: Int, _ control: Int, _ value: String) {
    let id = settings.groups[group].controls[control].id
    settings.groups[group].controls[control].value = value
    onChange(id, value)
  }
}

/// A grouped form, as in the Settings app: a section per setting with its choices
/// and a checkmark on the current one, and switches together in one section.
struct SettingsSheetView: View {
  @ObservedObject var model: SettingsSheetModel

  var body: some View {
    NavigationStack {
      Form {
        ForEach(Array(model.settings.groups.enumerated()), id: \.element.id) { groupIndex, group in
          if group.controls.first?.isSwitch == true {
            Section {
              ForEach(Array(group.controls.enumerated()), id: \.element.id) { controlIndex, control in
                Toggle(control.title, isOn: Binding(
                  get: { control.value == control.on },
                  set: { model.pick(groupIndex, controlIndex, ($0 ? control.on : control.off) ?? "") }
                ))
                .accessibilityIdentifier("chat-config-\(control.id)")
              }
            }
          } else {
            ForEach(Array(group.controls.enumerated()), id: \.element.id) { controlIndex, control in
              Section(control.title) {
                ForEach(control.options) { option in
                  let checked = option.value == control.value
                  Button {
                    if !checked { model.pick(groupIndex, controlIndex, option.value) }
                  } label: {
                    HStack {
                      Text(option.title).foregroundStyle(Color.primary)
                      Spacer()
                      if checked {
                        Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(.tint)
                      }
                    }
                    .contentShape(Rectangle())
                  }
                  .accessibilityAddTraits(checked ? .isSelected : [])
                  .accessibilityIdentifier("chat-config-\(control.id)-\(option.value)")
                }
              }
            }
          }
        }
      }
      .disabled(model.settings.disabled)
      .navigationTitle(model.settings.title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("Done") { model.onDone() }
        }
      }
    }
    // The window's side insets are for what stands beside the status column. A half-height sheet is under it.
    .ignoresSafeArea(.container, edges: model.belowColumn ? .horizontal : [])
  }
}

/// The sheet itself: half height first, full height on a pull or when its list is scrolled,
/// and a drag down anywhere on it closes it, as on every system sheet.
final class SettingsSheetController: UIHostingController<SettingsSheetView>, UISheetPresentationControllerDelegate {
  let model: SettingsSheetModel
  var onDismiss: () -> Void = {}

  init(model: SettingsSheetModel) {
    self.model = model
    super.init(rootView: SettingsSheetView(model: model))
    modalPresentationStyle = .pageSheet
    if let sheet = sheetPresentationController {
      sheet.detents = [.medium(), .large()]
      sheet.prefersGrabberVisible = true
      sheet.prefersScrollingExpandsWhenScrolledToEdge = true
      sheet.prefersEdgeAttachedInCompactHeight = true
      sheet.widthFollowsPreferredContentSizeWhenEdgeAttached = true
      sheet.delegate = self
    }
    // On a wide display (the unfolded Duo, landscape) the sheet is a form's width in the middle, not the window's.
    preferredContentSize = CGSize(width: 540, height: 620)
    model.onDone = { [weak self] in self?.dismiss(animated: true) }
  }

  @available(*, unavailable)
  required dynamic init?(coder: NSCoder) {
    fatalError("init(coder:) is not used")
  }

  /// The app's theme, which need not be the phone's: light or dark, and its accent colour.
  func apply(_ config: [String: Any]) {
    switch config["scheme"] as? String {
    case "dark": overrideUserInterfaceStyle = .dark
    case "light": overrideUserInterfaceStyle = .light
    default: overrideUserInterfaceStyle = .unspecified
    }
    if let hex = config["tint"] as? String, let tint = UIColor(paneHex: hex) {
      view.tintColor = tint
    }
  }

  func sheetPresentationControllerDidChangeSelectedDetentIdentifier(_ sheetPresentationController: UISheetPresentationController) {
    let half = sheetPresentationController.selectedDetentIdentifier != .large
    if model.belowColumn != half {
      withAnimation(.easeInOut(duration: 0.2)) { model.belowColumn = half }
    }
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if isBeingDismissed || presentingViewController == nil { onDismiss() }
  }
}
