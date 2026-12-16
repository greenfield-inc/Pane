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
    /// The person may choose which of its choices the sheet lists (the models).
    let hideable: Bool
    var isSwitch: Bool { on != nil && off != nil }
  }

  struct Group: Identifiable {
    let id: String
    var controls: [Control]
  }

  var title: String
  var disabled: Bool
  var groups: [Group]
  /// Why the last change failed.
  var error: String?

  init(_ config: [String: Any]) {
    title = config["title"] as? String ?? ""
    disabled = config["disabled"] as? Bool ?? false
    error = config["error"] as? String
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
          },
          hideable: control["hideable"] as? Bool ?? false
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
  /// The choices the person took off a list, by setting. Kept on this phone.
  @Published private(set) var hidden: [String: Set<String>] = [:]
  /// The setting whose list is being edited.
  @Published var editing: String?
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

  private static func key(_ id: String) -> String { "PaneMenu.hidden.\(id)" }

  private func hiddenValues(_ id: String) -> Set<String> {
    if let known = hidden[id] { return known }
    return Set(UserDefaults.standard.stringArray(forKey: Self.key(id)) ?? [])
  }

  /// A choice is listed unless the person hid it. The current one is always listed.
  func shows(_ control: SettingsSheet.Control, _ option: SettingsSheet.Option) -> Bool {
    !control.hideable || option.value == control.value || !hiddenValues(control.id).contains(option.value)
  }

  /// Whether the person hid this choice, whatever is current.
  func isHidden(_ control: SettingsSheet.Control, _ option: SettingsSheet.Option) -> Bool {
    hiddenValues(control.id).contains(option.value)
  }

  /// Hides a choice or shows it again. The one in use stays, and so does the last one listed.
  func toggleHidden(_ control: SettingsSheet.Control, _ option: SettingsSheet.Option) {
    var values = hiddenValues(control.id)
    if values.contains(option.value) {
      values.remove(option.value)
    } else {
      // The one in use always stays.
      if option.value == control.value { return }
      let left = control.options.filter { $0.value != option.value && !values.contains($0.value) }
      if left.isEmpty { return }
      values.insert(option.value)
    }
    hidden[control.id] = values
    UserDefaults.standard.set(Array(values).sorted(), forKey: Self.key(control.id))
  }
}

/// A grouped form, as in the Settings app: a section per setting with its choices
/// and a checkmark on the current one, and switches together in one section.
struct SettingsSheetView: View {
  @ObservedObject var model: SettingsSheetModel

  var body: some View {
    NavigationStack {
      Form {
        if let error = model.settings.error {
          Section {
            Label(error, systemImage: "exclamationmark.triangle.fill")
              .foregroundStyle(Color(uiColor: .systemRed))
              .textSelection(.enabled)
              .accessibilityIdentifier("chat-config-error")
          }
        }
        ForEach(Array(model.settings.groups.enumerated()), id: \.element.id) { groupIndex, group in
          if group.controls.first?.isSwitch == true {
            Section {
              ForEach(Array(group.controls.enumerated()), id: \.element.id) { controlIndex, control in
                Toggle(control.title, isOn: Binding(
                  get: { control.value == control.on },
                  set: { model.pick(groupIndex, controlIndex, ($0 ? control.on : control.off) ?? "") }
                ))
                .disabled(model.settings.disabled)
                .accessibilityIdentifier("chat-config-\(control.id)")
              }
            }
          } else {
            ForEach(Array(group.controls.enumerated()), id: \.element.id) { controlIndex, control in
              let editing = model.editing == control.id
              Section {
                ForEach(control.options.filter { editing || model.shows(control, $0) }) { option in
                  let checked = option.value == control.value
                  if editing {
                    let listed = !model.isHidden(control, option)
                    Button {
                      model.toggleHidden(control, option)
                    } label: {
                      HStack(spacing: 12) {
                        Image(systemName: listed ? "checkmark.circle.fill" : "circle")
                          .foregroundStyle(listed ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary))
                        Text(option.title).foregroundStyle(Color.primary)
                        Spacer()
                        if checked { Text("In use").foregroundStyle(.secondary) }
                      }
                      .contentShape(Rectangle())
                    }
                    .accessibilityLabel(option.title)
                    .accessibilityValue(listed ? "Shown" : "Hidden")
                    .accessibilityIdentifier("chat-config-\(control.id)-show-\(option.value)")
                  } else {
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
                    .disabled(model.settings.disabled)
                    .accessibilityAddTraits(checked ? .isSelected : [])
                    .accessibilityIdentifier("chat-config-\(control.id)-\(option.value)")
                  }
                }
              } header: {
                HStack {
                  Text(control.title)
                  Spacer()
                  // Worth offering once there is a list to shorten.
                  if control.hideable && control.options.count > 2 {
                    Button(editing ? "Done" : "Edit") {
                      withAnimation { model.editing = editing ? nil : control.id }
                    }
                    .font(.subheadline)
                    .textCase(nil)
                    .accessibilityLabel(editing ? "Done choosing \(control.title)" : "Choose which to show: \(control.title)")
                    .accessibilityIdentifier("chat-config-\(control.id)-edit")
                  }
                }
              } footer: {
                if editing { Text("Choose what this list shows. The one in use always stays.") }
              }
            }
          }
        }
      }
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

/// The sheet itself: half height first and full height on a pull of its grabber, with a list
/// that scrolls at either height. A drag down on its bar closes it.
final class SettingsSheetController: UIHostingController<SettingsSheetView>, UISheetPresentationControllerDelegate {
  let model: SettingsSheetModel
  var onDismiss: () -> Void = {}

  init(model: SettingsSheetModel) {
    self.model = model
    super.init(rootView: SettingsSheetView(model: model))
    // A form sheet keeps its own width on a wide display; a page sheet takes the window's.
    modalPresentationStyle = .formSheet
    if let sheet = sheetPresentationController {
      sheet.detents = [.medium(), .large()]
      sheet.prefersGrabberVisible = true
      // The list scrolls where it is; the grabber makes the sheet taller.
      sheet.prefersScrollingExpandsWhenScrolledToEdge = false
      sheet.prefersEdgeAttachedInCompactHeight = true
      sheet.widthFollowsPreferredContentSizeWhenEdgeAttached = true
      sheet.delegate = self
    }
    // On a wide display (the unfolded Duo, landscape) the sheet is a form's width in the middle, not the window's.
    preferredContentSize = CGSize(width: 440, height: 620)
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
