import Expo
import React
import UIKit

/// Starts React Native when Pane was launched in the background for a tap on
/// the watch. Expo starts it only when a window's scene connects
/// (`ExpoAppSceneDelegate`), and a background launch gets no scene: without
/// this the tap arrives, no JavaScript runs to send it, and the watch is told
/// "Not sent" 25 seconds later.
@MainActor
enum PaneBackgroundStart {
  /// The window React Native draws into while there is none on screen.
  private static var window: UIWindow?
  private static var started = false

  static func startIfNeeded() {
    guard
      !started,
      let provider = UIApplication.shared.delegate as? ExpoReactNativeFactoryProvider,
      // A window means a scene connected, and React Native started with it.
      provider.window == nil,
      let factory = provider.reactNativeFactory
    else { return }
    started = true
    NSLog("[watch] Pane was launched in the background: starting JavaScript with no window.")
    let window = UIWindow(frame: UIScreen.main.bounds)
    self.window = window
    // expo-updates looks the window up here once it has chosen the bundle to run.
    provider.window = window
    factory.startReactNative(withModuleName: provider.reactNativeFactoryModuleName, in: window, launchOptions: nil)
    // When the person opens Pane, the scene starts the app in its own window
    // on the same JavaScript; this copy would be a second app beside it.
    NotificationCenter.default.addObserver(forName: UIScene.willConnectNotification, object: nil, queue: .main) { _ in
      Task { @MainActor in
        guard let old = PaneBackgroundStart.window else { return }
        PaneBackgroundStart.window = nil
        old.isHidden = true
        old.rootViewController = nil
      }
    }
  }
}
