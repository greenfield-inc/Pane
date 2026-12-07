// Android: the app draws behind the navigation bar, and with 3-button
// navigation Android would lay a translucent light scrim over it to keep the
// buttons readable, which reads as a grey slab under a dark app. This turns
// that scrim off and tells Android which buttons to draw instead: dark ones in
// the light theme, light ones in the dark theme. The app follows the system
// theme, so the choice lives in a resource Android picks by day or night.
// Gesture navigation is unaffected (its bar was already transparent).
const fs = require('node:fs');
const path = require('node:path');
const { AndroidConfig, withAndroidStyles, withDangerousMod } = require('expo/config-plugins');

const NAME = 'pane_light_navigation_bar';

function bools(lightBar) {
  return `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <bool name="${NAME}">${lightBar}</bool>
</resources>
`;
}

module.exports = function withNavigationBarStyle(config) {
  config = withDangerousMod(config, ['android', (mod) => {
    const res = path.join(mod.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res');
    for (const [folder, lightBar] of [['values', true], ['values-night', false]]) {
      fs.mkdirSync(path.join(res, folder), { recursive: true });
      fs.writeFileSync(path.join(res, folder, `${NAME}.xml`), bools(lightBar));
    }
    return mod;
  }]);
  return withAndroidStyles(config, (mod) => {
    const parent = AndroidConfig.Styles.getAppThemeGroup();
    for (const [name, value] of [
      ['android:enforceNavigationBarContrast', 'false'],
      ['android:windowLightNavigationBar', `@bool/${NAME}`],
    ]) {
      mod.modResults = AndroidConfig.Styles.assignStylesValue(mod.modResults, { add: true, parent, name, value });
    }
    return mod;
  });
};
