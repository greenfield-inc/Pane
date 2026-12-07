// The Apple Watch complications (and the Smart Stack card, which is the
// rectangular one). It lives inside the watch app (targets/watch) and only
// reads the snapshot that app saves in the watch's app group, so the group
// listed here must match the watch app's.
/** @type {import('@bacons/apple-targets/app.plugin').Config} */
module.exports = {
  type: 'watch-widget',
  name: 'PaneWatchWidgets',
  displayName: 'Pane',
  bundleIdentifier: '.watch.widgets',
  deploymentTarget: '11.0',
  entitlements: {
    'com.apple.security.application-groups': ['group.com.dcouple.pane.mobile'],
  },
};
