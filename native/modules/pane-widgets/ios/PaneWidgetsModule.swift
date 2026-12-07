import ExpoModulesCore
import Foundation
import UIKit
import WidgetKit

/// Hands the home-screen widgets their data. JavaScript builds one status
/// snapshot (native/src/features/widgets/widgetSnapshot.ts) and passes it here
/// as JSON; this saves it where the widget extension (native/targets/widgets)
/// reads it, asks iOS to redraw the widgets, and sends it to Pane on a paired
/// Apple Watch (WatchLink.swift). The snapshot holds names and counts only: no
/// token ever goes into the shared folder or to the watch. Answers tapped on
/// the watch come back through here for JavaScript to send. The snapshot's
/// `menu` becomes the hold menu on Pane's icon (HoldMenu.swift), and a tapped
/// item's link comes back the same way. The Live Activity board is started,
/// updated and ended through here too (LiveBoard.swift).
public class PaneWidgetsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PaneWidgets")

    // An answer arrived from the watch. It carries nothing: JavaScript asks
    // for the taps, so one that arrived before anything listened is not lost.
    Events("onWatchAnswer", "onMenuLink", "onLiveBoardToken")

    OnCreate {
      WatchLink.shared.onAnswer = { [weak self] in self?.sendEvent("onWatchAnswer", [:]) }
      WatchLink.shared.start()
      // Like a watch answer, the event carries nothing: JavaScript takes the link.
      HoldMenu.onLink = { [weak self] in self?.sendEvent("onMenuLink", [:]) }
      // Like the others, the event carries nothing: JavaScript asks for the tokens.
      LiveBoard.shared.onToken = { [weak self] in self?.sendEvent("onLiveBoardToken", [:]) }
      LiveBoard.shared.start()
    }

    // The Live Activity board (LiveBoard.swift). JavaScript decides what it
    // shows and when; these carry it out.
    AsyncFunction("liveBoardSupported") { () -> Bool in
      LiveBoard.supported
    }

    AsyncFunction("liveBoardBlockedBy") { () -> String? in
      LiveBoard.blockedBy
    }

    AsyncFunction("showLiveBoard") { (json: String, kind: String, alert: Bool) in
      try await LiveBoard.shared.show(json, kind: kind, alert: alert)
    }

    AsyncFunction("endLiveBoard") { (lingerMs: Double) in
      await LiveBoard.shared.end(lingerMs: lingerMs)
    }

    AsyncFunction("takeLiveBoardEnd") { () -> String? in
      LiveBoard.shared.takeEnd()
    }

    AsyncFunction("liveBoardTokens") { () -> [String: String] in
      LiveBoard.shared.tokens()
    }

    AsyncFunction("takeMenuLink") { () -> String? in
      HoldMenu.take()
    }

    AsyncFunction("takeWatchAnswers") { () -> [[String: String]] in
      WatchLink.shared.takeAnswers()
    }

    AsyncFunction("finishWatchAnswer") { (token: String, status: String, message: String) in
      WatchLink.shared.finish(token, status: status, message: message)
    }

    AsyncFunction("setSnapshot") { (json: String) in
      try PaneWidgetSnapshotFile.write(json)
      WidgetCenter.shared.reloadAllTimelines()
      WatchLink.shared.send(json)
      HoldMenu.apply(snapshotJSON: json)
    }

    // Whether anything draws from the snapshot: a Pane widget on the home
    // screen or the lock screen, or Pane on a paired Apple Watch. The app
    // only reads its computers for the snapshot when something does.
    AsyncFunction("hasWidgets") { (promise: Promise) in
      WidgetCenter.shared.getCurrentConfigurations { result in
        switch result {
        case .success(let widgets):
          if !widgets.isEmpty { return promise.resolve(true) }
          // No widget: a watch with Pane still needs the snapshot. Whether
          // there is one is known only once the watch session is active.
          WatchLink.shared.whenKnown { promise.resolve(WatchLink.shared.watchHasPane) }
        case .failure(let error): promise.reject(WidgetListException(error.localizedDescription))
        }
      }
    }

    // Whether a Pane widget is placed on this iPhone, leaving the watch out.
    // Only then is the widget extension given the computers to read by
    // itself: Pane on a watch alone is no reason to keep a second copy of
    // their tokens.
    AsyncFunction("hasPhoneWidgets") { (promise: Promise) in
      WidgetCenter.shared.getCurrentConfigurations { result in
        switch result {
        case .success(let widgets): promise.resolve(!widgets.isEmpty)
        case .failure(let error): promise.reject(WidgetListException(error.localizedDescription))
        }
      }
    }
  }
}

/// Starts the link to the watch as the app launches, before JavaScript runs.
/// A tap on the watch can launch Pane in the background; the tap is held
/// (WatchLink.swift) until JavaScript asks for it, so it must not depend on
/// how soon this module is created.
public class PaneWidgetsAppDelegate: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    WatchLink.shared.start()
    return true
  }
}

/// The snapshot file in the app group the app shares with its widget
/// extension. The group, folder and file name must match `SnapshotStore` in
/// native/targets/widgets/Snapshot.swift.
enum PaneWidgetSnapshotFile {
  static let appGroup = "group.com.dcouple.pane.mobile"
  static let folder = "widgets"
  static let fileName = "snapshot.json"

  /// Replaces the file in one step, so a widget drawing at the same moment
  /// reads either the old snapshot or the new one, never half of one.
  static func write(_ json: String) throws {
    guard let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) else {
      throw WidgetAppGroupMissingException(appGroup)
    }
    let directory = container.appendingPathComponent(folder, isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      // It holds Pane names, approval questions and each computer's last
      // answer: kept out of iCloud and computer backups, as Android keeps
      // its copy in the no-backup folder. Set on every write, so a folder
      // made by an older build is covered too.
      var excluded = URLResourceValues()
      excluded.isExcludedFromBackup = true
      var folder = directory
      try folder.setResourceValues(excluded)
      // Readable after the first unlock, so lock-screen widgets can draw
      // while the phone is locked.
      try Data(json.utf8).write(
        to: directory.appendingPathComponent(fileName),
        options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
      )
      // The widget extension's record of its own last run (`Marker` in
      // native/targets/widgets/Refresh.swift): with a snapshot from the app in
      // place, a run of its own that did not finish no longer holds it back.
      try? FileManager.default.removeItem(at: directory.appendingPathComponent("refresh.json"))
    } catch {
      throw WidgetSnapshotWriteException(error.localizedDescription)
    }
  }
}

/// The build has no access to the app group: the app's entitlements lack it,
/// or the provisioning profile was made without it.
final class WidgetAppGroupMissingException: GenericException<String>, @unchecked Sendable {
  override var reason: String {
    "The widgets' snapshot was not saved because this build has no access to the app group \(param). "
      + "Add it to ios.entitlements[\"com.apple.security.application-groups\"] in app.json and rebuild the app."
  }
}

/// iOS could not say which widgets are placed.
final class WidgetListException: GenericException<String>, @unchecked Sendable {
  override var reason: String {
    "iOS could not list the placed Pane widgets, so they were not refreshed this time: \(param)"
  }
}

/// The shared folder exists but the file could not be written.
final class WidgetSnapshotWriteException: GenericException<String>, @unchecked Sendable {
  override var reason: String {
    "The widgets' snapshot could not be written to the app group folder: \(param)"
  }
}
