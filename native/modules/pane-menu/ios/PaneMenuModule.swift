import ExpoModulesCore
import UIKit

/// The system's own controls for JavaScript, where a drawn copy never feels right:
/// a settings sheet (`presentSettings`) that slides, drags and dims as every iOS
/// sheet does, and a view (`PaneMenuView`) whose tap or hold opens a pull-down menu.
public class PaneMenuModule: Module {
  private weak var sheet: SettingsSheetController?

  public func definition() -> ModuleDefinition {
    Name("PaneMenu")

    Events("onSettingChange", "onSettingsDismiss")

    Constant("available") { true }

    /// Shows the sheet, or replaces what an open one shows.
    AsyncFunction("presentSettings") { (config: [String: Any]) in
      let settings = SettingsSheet(config)
      if let open = self.sheet {
        open.model.settings = settings
        open.apply(config)
        return
      }
      guard let presenter = Self.topController(self.appContext?.utilities?.currentViewController()) else { return }
      let model = SettingsSheetModel(settings)
      model.onChange = { [weak self] id, value in
        self?.sendEvent("onSettingChange", ["id": id, "value": value])
      }
      let controller = SettingsSheetController(model: model)
      controller.onDismiss = { [weak self] in
        self?.sendEvent("onSettingsDismiss", [:])
      }
      controller.apply(config)
      self.sheet = controller
      presenter.present(controller, animated: true)
    }.runOnQueue(.main)

    /// New values for the sheet that is open; nothing when it has closed.
    AsyncFunction("updateSettings") { (config: [String: Any]) in
      guard let open = self.sheet else { return }
      open.model.settings = SettingsSheet(config)
      open.apply(config)
    }.runOnQueue(.main)

    AsyncFunction("dismissSettings") {
      self.sheet?.dismiss(animated: true)
    }.runOnQueue(.main)

    View(PaneMenuView.self) {
      Events("onSelect", "onPress")

      Prop("items") { (view: PaneMenuView, value: [[String: Any]]) in
        view.items = value
      }
      Prop("title") { (view: PaneMenuView, value: String?) in
        view.menuTitle = value ?? ""
      }
      /// True: a tap is `onPress` and a hold opens the menu. False: a tap opens it.
      Prop("hold") { (view: PaneMenuView, value: Bool?) in
        view.hold = value ?? false
      }
      Prop("label") { (view: PaneMenuView, value: String?) in
        view.label = value
      }
      Prop("hint") { (view: PaneMenuView, value: String?) in
        view.hint = value
      }
      /// Set for a switch: its state is read after the label.
      Prop("checked") { (view: PaneMenuView, value: Bool?) in
        view.checked = value
      }
      Prop("enabled") { (view: PaneMenuView, value: Bool?) in
        view.enabled = value ?? true
      }
    }
  }

  /// The controller in front: a sheet goes over whatever is already presented.
  private static func topController(_ root: UIViewController?) -> UIViewController? {
    var top = root
    while let next = top?.presentedViewController, !next.isBeingDismissed { top = next }
    return top
  }
}

extension UIColor {
  /// `#rrggbb` or `#rrggbbaa`.
  convenience init?(paneHex: String) {
    var text = paneHex.trimmingCharacters(in: .whitespaces)
    if text.hasPrefix("#") { text.removeFirst() }
    guard text.count == 6 || text.count == 8, let number = UInt64(text, radix: 16) else { return nil }
    let value = text.count == 6 ? (number << 8) | 0xff : number
    self.init(
      red: CGFloat((value >> 24) & 0xff) / 255,
      green: CGFloat((value >> 16) & 0xff) / 255,
      blue: CGFloat((value >> 8) & 0xff) / 255,
      alpha: CGFloat(value & 0xff) / 255
    )
  }
}
