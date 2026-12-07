import ExpoModulesCore
import Foundation
import UIKit

/// The hold menu on Pane's icon (quick actions). JavaScript works out its
/// items and puts them in the widgets' snapshot as `menu`
/// (native/src/features/widgets/holdMenu.ts); this only hands them to iOS
/// and passes a tapped item's link back. Items carry names and questions,
/// never a token. iOS shows the menu only on an unlocked phone.
enum HoldMenu {
  /// The quick action type every item shares; the link rides in `userInfo`.
  static let itemType = "com.dcouple.pane.mobile.menu"
  /// iOS shows four of an app's own items.
  private static let limit = 4

  private static let lock = NSLock()
  private static var pending: String?
  /// Set by the module while JavaScript can hear about a tap.
  static var onLink: (() -> Void)?

  /// Replaces the menu with the snapshot's items. A snapshot with another
  /// version, or without a menu, leaves the menu as it is.
  static func apply(snapshotJSON json: String) {
    guard
      let object = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any],
      object["version"] as? Int == 1,
      let menu = object["menu"] as? [[String: Any]]
    else { return }
    let items = menu.prefix(limit).compactMap(item)
    DispatchQueue.main.async { UIApplication.shared.shortcutItems = items }
  }

  private static func item(_ entry: [String: Any]) -> UIApplicationShortcutItem? {
    guard let title = entry["title"] as? String, !title.isEmpty, let link = entry["link"] as? String, !link.isEmpty else { return nil }
    return UIApplicationShortcutItem(
      type: itemType,
      localizedTitle: title,
      localizedSubtitle: entry["subtitle"] as? String,
      icon: UIApplicationShortcutIcon(systemImageName: symbol(entry["icon"] as? String, status: entry["status"] as? String)),
      userInfo: ["link": link as NSString]
    )
  }

  /// One colour on iPhone, so the shape says it. Something that waits on
  /// the person draws the needs-you diamond, as its row's glyph does.
  private static func symbol(_ icon: String?, status: String?) -> String {
    switch icon {
    case "counts": return "square.grid.2x2"
    case "offline": return "wifi.slash"
    case "approval": return "diamond.fill"
    case "terminal": return "apple.terminal"
    case "pane": return status == "needs" ? "diamond.fill" : "arrow.uturn.backward"
    case "pin": return status == "needs" ? "diamond.fill" : "pin"
    case "new": return "plus"
    case "pair": return "qrcode.viewfinder"
    default: return "circle"
    }
  }

  /// A tapped item, while Pane runs or as it launches. Kept until
  /// JavaScript takes it, so the tap that launched Pane is not lost.
  static func received(_ shortcutItem: UIApplicationShortcutItem) -> Bool {
    guard shortcutItem.type == itemType, let link = shortcutItem.userInfo?["link"] as? String else { return false }
    lock.lock()
    pending = link
    lock.unlock()
    onLink?()
    return true
  }

  static func take() -> String? {
    lock.lock()
    defer { lock.unlock() }
    let link = pending
    pending = nil
    return link
  }
}

/// Hears quick-action taps. Expo forwards them here from the app delegate
/// and, with scenes, from the scene delegate, the tap that cold-starts Pane
/// included.
public class HoldMenuAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    performActionFor shortcutItem: UIApplicationShortcutItem,
    completionHandler: @escaping (Bool) -> Void
  ) {
    completionHandler(HoldMenu.received(shortcutItem))
  }
}
