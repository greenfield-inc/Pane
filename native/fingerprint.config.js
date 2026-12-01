// The Expo fingerprint of native code, which the native-runtime PR check
// compares (.github/workflows/native-runtime.yml). Version and build numbers
// change with every store build without changing native code, so they don't
// count. The extensions in targets/ (the notification service and the
// home-screen widgets) are native code that @bacons/apple-targets adds at
// prebuild, outside the default sources.
const { SourceSkips } = require('@expo/fingerprint');

/** @type {import('@expo/fingerprint').Config} */
module.exports = {
  sourceSkips: SourceSkips.ExpoConfigVersions | SourceSkips.ExpoConfigRuntimeVersionIfString,
  extraSources: [{ type: 'dir', filePath: 'targets', reasons: ['appleTargets'] }],
};
