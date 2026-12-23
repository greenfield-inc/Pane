// The iPhone widget extension: Recent Panes, Needs you and Status board, for
// the home screen, StandBy and the lock screen. It draws the snapshot saved in
// the app group (see Snapshot.swift) and, while the app is closed, reads the
// computers itself to renew it (see Refresh.swift), with the addresses and
// tokens the app leaves in the keychain group of the same name. So the group
// listed here must also be in the app's own entitlements (`ios.entitlements`
// in app.json).
// The `widget` type already links WidgetKit and SwiftUI. Its name must differ
// from the app's own module (modules/pane-widgets, `PaneWidgets`): Xcode puts
// both Swift modules in one folder, and the second would replace the first.
/** @type {import('@bacons/apple-targets/app.plugin').Config} */
module.exports = {
  type: 'widget',
  name: 'PaneWidgetsExtension',
  displayName: 'Pane',
  bundleIdentifier: '.widgets',
  deploymentTarget: '17.0',
  entitlements: {
    'com.apple.security.application-groups': ['group.com.dcouple.pane.mobile'],
  },
};
