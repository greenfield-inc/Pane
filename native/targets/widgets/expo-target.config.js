// The iPhone widget extension: Recent Panes, Needs you and Status board, for
// the home screen, StandBy and the lock screen. It only reads the snapshot the
// app saves in the app group (see Snapshot.swift), so the group listed here
// must also be in the app's own entitlements (`ios.entitlements` in app.json).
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
