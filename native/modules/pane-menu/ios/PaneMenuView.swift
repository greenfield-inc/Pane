import ExpoModulesCore
import UIKit

/// Wraps a button drawn in JavaScript and gives it the system's pull-down menu:
/// opened by a tap, or by a hold while a tap stays the button's own action.
/// An item is `{ id, title, subtitle?, symbol?, checked?, destructive?, disabled? }`;
/// one with `children` is a submenu, or a section in place when `inline` is set.
final class PaneMenuView: ExpoView {
  let onSelect = EventDispatcher()
  let onPress = EventDispatcher()

  private let button = UIButton(type: .custom)

  /// A new array with the same rows changes nothing: a menu that is open stays as it is.
  var items: [[String: Any]] = [] { didSet { if !NSArray(array: items).isEqual(to: oldValue) { rebuild() } } }
  var menuTitle = "" { didSet { if menuTitle != oldValue { rebuild() } } }
  var hold = false { didSet { button.showsMenuAsPrimaryAction = !hold; rebuild() } }
  var label: String? { didSet { button.accessibilityLabel = label } }
  var hint: String? { didSet { button.accessibilityHint = hint } }
  /// For a button that turns something on and off: VoiceOver reads "On" or "Off" after its label.
  var checked: Bool? { didSet { button.accessibilityValue = checked.map { $0 ? "On" : "Off" } } }
  var enabled = true { didSet { button.isEnabled = enabled } }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    button.showsMenuAsPrimaryAction = true
    button.addTarget(self, action: #selector(pressed), for: .touchUpInside)
    button.addTarget(self, action: #selector(dim), for: [.touchDown, .touchDragEnter])
    button.addTarget(self, action: #selector(undim), for: [.touchUpInside, .touchUpOutside, .touchCancel, .touchDragExit])
    button.addTarget(self, action: #selector(undim), for: .menuActionTriggered)
    addSubview(button)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    button.frame = bounds
    bringSubviewToFront(button)
  }

  override func didAddSubview(_ subview: UIView) {
    super.didAddSubview(subview)
    if subview !== button { bringSubviewToFront(button) }
  }

  @objc private func pressed() {
    if hold { onPress([:]) }
  }

  /// The drawn button under this one can't see the touch, so the press shows here.
  @objc private func dim() {
    UIView.animate(withDuration: 0.1) { self.alpha = 0.6 }
  }

  @objc private func undim() {
    UIView.animate(withDuration: 0.2) { self.alpha = 1 }
  }

  private func rebuild() {
    button.menu = items.isEmpty ? nil : UIMenu(title: menuTitle, children: elements(items))
    // A tap runs the button's own action, so VoiceOver reaches the menu's rows as actions on the button.
    button.accessibilityCustomActions = hold ? actions(items) : nil
  }

  private func actions(_ items: [[String: Any]]) -> [UIAccessibilityCustomAction] {
    items.flatMap { item -> [UIAccessibilityCustomAction] in
      if let children = item["children"] as? [[String: Any]] { return actions(children) }
      if item["disabled"] as? Bool == true { return [] }
      let id = item["id"] as? String ?? ""
      let title = item["title"] as? String ?? ""
      return [UIAccessibilityCustomAction(name: title) { [weak self] _ in
        self?.onSelect(["id": id])
        return true
      }]
    }
  }

  private func elements(_ items: [[String: Any]]) -> [UIMenuElement] {
    items.map { item in
      let title = item["title"] as? String ?? ""
      let subtitle = item["subtitle"] as? String
      let image = (item["symbol"] as? String).flatMap { UIImage(systemName: $0) }
      if let children = item["children"] as? [[String: Any]] {
        let inline = item["inline"] as? Bool ?? false
        let menu = UIMenu(title: title, image: image, options: inline ? .displayInline : [], children: elements(children))
        menu.subtitle = subtitle
        return menu
      }
      let id = item["id"] as? String ?? ""
      var attributes: UIMenuElement.Attributes = []
      if item["destructive"] as? Bool == true { attributes.insert(.destructive) }
      if item["disabled"] as? Bool == true { attributes.insert(.disabled) }
      let action = UIAction(title: title, image: image, attributes: attributes, state: item["checked"] as? Bool == true ? .on : .off) { [weak self] _ in
        self?.onSelect(["id": id])
      }
      action.subtitle = subtitle
      return action
    }
  }
}
