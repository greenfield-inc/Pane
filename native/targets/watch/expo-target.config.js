// The Apple Watch app. It ships inside the iPhone app and needs it: the
// iPhone sends the status snapshot over WatchConnectivity
// (modules/pane-widgets/ios/WatchLink.swift) and this app saves it in the
// watch's app group, where the complications (targets/watch-widgets) read it.
// React Native does not run on the watch: everything here is SwiftUI.
// The bundle ID must start with the iPhone app's, and the complications' must
// start with this one. This folder's name must sort before `watch-widgets`:
// @bacons/apple-targets adds targets in folder order, and it puts the
// complications inside the iPhone app if the watch app doesn't exist yet.
/** @type {import('@bacons/apple-targets/app.plugin').Config} */
module.exports = {
  type: 'watch',
  name: 'PaneWatch',
  displayName: 'Pane',
  bundleIdentifier: '.watch',
  deploymentTarget: '11.0',
  icon: '../../assets/images/icon.png',
  entitlements: {
    'com.apple.security.application-groups': ['group.com.dcouple.pane.mobile'],
  },
};
