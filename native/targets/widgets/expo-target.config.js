// The iPhone widget extension: Recent Panes, Needs you and Status board, for
// the home screen, StandBy and the lock screen. It only reads the snapshot the
// app saves in the app group (see Snapshot.swift), so the group listed here
// must also be in the app's own entitlements (`ios.entitlements` in app.json).
// The `widget` type already links WidgetKit and SwiftUI.
/** @type {import('@bacons/apple-targets/app.plugin').Config} */
module.exports = {
  type: 'widget',
  name: 'PaneWidgets',
  displayName: 'Pane',
  bundleIdentifier: '.widgets',
  deploymentTarget: '17.0',
  entitlements: {
    'com.apple.security.application-groups': ['group.com.dcouple.pane.mobile'],
  },
};
