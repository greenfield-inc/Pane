import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

// The iPhone and Android hold menus have no test target, and a field or icon name that drifts
// leaves the menu short of an item or drawn with the wrong mark with nothing failing. So the
// Swift and Kotlin files are read as text: they must read every field and icon the app writes.
const native = path.join(__dirname, '..', '..', '..');
const module = path.join(native, 'modules', 'pane-widgets');
const swift = readFileSync(path.join(module, 'ios', 'HoldMenu.swift'), 'utf8');
const kotlin = readFileSync(path.join(module, 'android', 'src', 'main', 'java', 'expo', 'modules', 'panewidgets', 'HoldMenu.kt'), 'utf8');
const snapshot = readFileSync(path.join(__dirname, 'widgetSnapshot.ts'), 'utf8');
const iosModule = readFileSync(path.join(module, 'ios', 'PaneWidgetsModule.swift'), 'utf8');
const config = JSON.parse(readFileSync(path.join(module, 'expo-module.config.json'), 'utf8')) as { apple: { appDelegateSubscribers?: string[] } };

const icons = [...(/type WidgetMenuIcon = ([^;]+);/.exec(snapshot)?.[1] ?? '').matchAll(/'([a-z]+)'/g)].map(match => match[1]);

describe('the native hold menus read the menu the app writes', () => {
  it('knows the icons the app can name', () => {
    expect(icons).toEqual(['counts', 'offline', 'approval', 'terminal', 'pane', 'pin', 'new', 'pair']);
    for (const icon of icons) {
      expect(swift).toContain(`case "${icon}":`);
      expect(kotlin).toContain(`"${icon}" -> R.drawable.pw_menu_${icon}`);
    }
  });

  it('reads the fields each platform draws', () => {
    for (const field of ['title', 'subtitle', 'link', 'icon', 'status']) expect(swift).toContain(`entry["${field}"]`);
    for (const field of ['label', 'link', 'icon', 'status']) expect(kotlin).toContain(`item.opt("${field}")`);
    for (const reader of [swift, kotlin]) expect(reader).toMatch(/"menu"/);
  });

  it('registers the iPhone subscriber that hears a tap', () => {
    expect(config.apple.appDelegateSubscribers).toContain('HoldMenuAppDelegateSubscriber');
    expect(swift).toContain('public class HoldMenuAppDelegateSubscriber');
  });

  it('keeps no menu text where a backup can carry it (review F-1)', () => {
    // Android: the change check keeps a SHA-256 of the drawn fields, never the menu's JSON or a label.
    expect(kotlin).toContain('MessageDigest.getInstance("SHA-256")');
    expect(kotlin).toMatch(/putString\(LAST, signature\)/);
    expect(kotlin).not.toMatch(/putString\([^)]*(menu|label|json)/i);
    expect(kotlin).toMatch(/val signature = signature\(menu, night\)/);
    // iPhone: the app group's widgets folder (snapshot, feed, opened Panes) is excluded from backup on every write.
    expect(iosModule).toContain('isExcludedFromBackup = true');
    expect(iosModule).toMatch(/createDirectory\(at: directory[\s\S]*setResourceValues\(excluded\)[\s\S]*\.write\(/);
  });
});
