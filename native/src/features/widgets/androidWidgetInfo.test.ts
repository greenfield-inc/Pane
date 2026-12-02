import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const RES = join(__dirname, '../../../modules/pane-widgets/android/src/main/res');
const WIDGETS = ['pw_needs_info.xml', 'pw_recent_info.xml', 'pw_status_info.xml'];

/** The `<appwidget-provider …/>` element, without the comment above it. */
function provider(folder: string, file: string): string {
  const text = readFileSync(join(RES, folder, file), 'utf8').replace(/\r\n/g, '\n');
  return text.slice(text.indexOf('<appwidget-provider'));
}

// The widgets draw Pane names and approval questions. Android 16 and newer offer every widget on
// the lock screen unless it opts out, so each widget must carry `not_keyguard` there.
describe('the Android widgets stay off the lock screen', () => {
  it.each(WIDGETS)('%s opts out of the lock screen on Android 16 and newer', file => {
    expect(provider('xml-v36', file)).toContain('android:widgetCategory="home_screen|not_keyguard"');
  });

  it.each(WIDGETS)('%s is otherwise the same on older Android', file => {
    expect(provider('xml', file)).toContain('android:widgetCategory="home_screen"');
    expect(provider('xml-v36', file).replace('home_screen|not_keyguard', 'home_screen')).toBe(provider('xml', file));
  });
});

// The launcher shows a widget's settings only when its info names the screen and the manifest
// declares it; a rename that misses one of them would leave Appearance unreachable without an error.
describe('the Android widgets open their Appearance setting', () => {
  const ACTIVITY = 'expo.modules.panewidgets.WidgetAppearanceActivity';

  it.each(WIDGETS)('%s names the settings screen and makes it optional', file => {
    for (const folder of ['xml', 'xml-v36']) {
      expect(provider(folder, file)).toContain(`android:configure="${ACTIVITY}"`);
      expect(provider(folder, file)).toContain('android:widgetFeatures="reconfigurable|configuration_optional"');
    }
  });

  it('the manifest declares that screen for the launcher to open', () => {
    const manifest = readFileSync(join(RES, '..', 'AndroidManifest.xml'), 'utf8');
    const activity = manifest.slice(manifest.indexOf('<activity'), manifest.indexOf('</activity>'));
    expect(activity).toContain(`android:name="${ACTIVITY}"`);
    expect(activity).toContain('android:exported="true"');
    expect(activity).toContain('android.appwidget.action.APPWIDGET_CONFIGURE');
  });
});
