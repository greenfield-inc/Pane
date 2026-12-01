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
