import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseIncomingLink } from '../links/links';

// The iPhone and Android widgets have no test target, and a field or link that drifts leaves a
// tile on a dash or a tap opening the wrong place with nothing failing. So the Swift and Kotlin
// files are read as text: they must read the fields the app writes for the Pinned count and the
// top pin, and draw the four counts Home draws.
const native = path.join(__dirname, '..', '..', '..');
const swiftDir = path.join(native, 'targets', 'widgets');
const kotlinDir = path.join(native, 'modules', 'pane-widgets', 'android', 'src', 'main', 'java', 'expo', 'modules', 'panewidgets');
const read = (dir: string, file: string) => readFileSync(path.join(dir, file), 'utf8');

const swiftSnapshot = read(swiftDir, 'Snapshot.swift');
const swiftParts = read(swiftDir, 'Parts.swift');
const swiftRecent = read(swiftDir, 'RecentWidget.swift');
const swiftBoard = read(swiftDir, 'StatusBoardWidget.swift');
const swiftAppearance = read(swiftDir, 'Appearance.swift');
const kotlinSnapshot = read(kotlinDir, 'WidgetSnapshot.kt');
const kotlinBoard = read(kotlinDir, 'StatusBoardWidget.kt');
const kotlinParts = read(kotlinDir, 'WidgetParts.kt');
const kotlinShow = read(kotlinDir, 'RecentShow.kt');
const kotlinRecent = read(kotlinDir, 'RecentPanesWidget.kt');

describe('the native widgets read what the app writes for Pinned (hold-menu plan P2)', () => {
  it('read the Pinned count and the top pin', () => {
    expect(swiftSnapshot).toContain('pinned = fields.count("pinned")');
    expect(swiftSnapshot).toContain('topPin = fields.value("topPin", as: PaneRow.self)');
    expect(kotlinSnapshot).toContain('pinned = count(counts, "pinned")');
  });

  it('draw All panes, Needs you, Working and Pinned on the Status board, with no Ready tile', () => {
    expect(swiftParts).toContain('case all, needs, working, pinned');
    expect(swiftParts).toContain('case .pinned: return "Pinned"');
    expect(swiftParts).not.toContain('return "Ready"');
    expect(kotlinBoard).toContain('Tile("Pinned", R.drawable.pw_glyph_pin');
    expect(kotlinBoard).not.toContain('Tile("Ready"');
    expect(swiftBoard).not.toContain('counts.ready');
  });

  it('open Home on Pinned from the Pinned tile', () => {
    const swiftLink = /static let pinned = URL\(string: "([^"]+)"\)/.exec(swiftSnapshot)?.[1];
    const kotlinLink = /const val PINNED = "([^"]+)"/.exec(kotlinParts)?.[1];
    expect(swiftLink).toBe('pane://home?tile=pinned');
    expect(kotlinLink).toBe(swiftLink);
    expect(parseIncomingLink(swiftLink ?? '')).toEqual({ type: 'home', tile: 'pinned' });
  });

  it('offer Show on Recent Panes alone, defaulting to what it drew before', () => {
    expect(swiftAppearance).toContain('@Parameter(title: "Show", default: .pinnedAndRecent)');
    expect(swiftRecent).toContain('intent: RecentIntent.self');
    expect(swiftBoard).toContain('intent: AppearanceIntent.self');
    expect(kotlinShow).toContain('RecentShowStore : WidgetPicks<RecentShow>("pane-widget-show", RecentShow.entries, RecentShow.PinnedAndRecent)');
    expect(kotlinRecent).toContain('RecentShowStore.forget(context, appWidgetIds)');
  });

  it('mark the top pin private on the lock screen', () => {
    expect(swiftRecent).toContain('Text(pin.name).font(.headline).lineLimit(1).widgetAccentable().privacySensitive()');
    expect(swiftRecent).toContain('redaction.contains(.privacy)');
  });
});
