import { mkdtempSync, readFileSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SHARP_THEMES } from '../../../shared/theme/themeCatalog';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { CustomThemeManager } from '../services/customThemeManager';
import type { AppConfig } from '../types/config';
import { registerCustomThemeHandlers } from './customTheme';

describe('runpane theme read and set (Custom theme corners)', () => {
  let dir: string;
  let registry: PaneCommandRegistry;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'pane-theme-ipc-'));
    const store = {
      config: { gitRepoPath: '', verbose: false, appearanceMode: 'fixed', theme: 'dusk' } satisfies AppConfig,
      getConfig: () => store.config,
      updateConfigWith: async (update: (current: AppConfig) => Partial<AppConfig>) => {
        store.config = { ...store.config, ...update(store.config) };
        return store.config;
      },
    };
    const configManager = { getConfig: store.getConfig, customTheme: new CustomThemeManager(dir, store) };
    registry = new PaneCommandRegistry();
    // SAFETY: the handlers use only getConfig and customTheme, both supplied above.
    registerCustomThemeHandlers({ handle: vi.fn() }, registry, configManager as never, () => null);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reports the Custom theme\'s own corners as the shape on screen', async () => {
    expect(await registry.invoke('runpane:theme:read', [{}])).toMatchObject({ showing: 'dusk', corners: 'rounded' });
    expect(await registry.invoke('runpane:theme:set', [{ corners: 'sharp' }])).toMatchObject({ selected: 'custom', custom: { base: 'dusk', corners: 'sharp' } });
    expect(await registry.invoke('runpane:theme:read', [{}])).toMatchObject({ showing: 'custom', showingPalette: 'dusk', corners: 'sharp' });
  });

  it('refuses a shape that is not sharp or rounded, and --theme with --corners, writing nothing', async () => {
    await expect(registry.invoke('runpane:theme:set', [{ corners: 'round' }])).rejects.toThrow(/corners round is not a shape.*Nothing was changed/);
    await expect(registry.invoke('runpane:theme:set', [{ theme: 'folio', corners: 'sharp' }])).rejects.toThrow(/--theme selects a theme on its own.*--corners/);
    expect(() => readFileSync(path.join(dir, 'custom-theme.json'))).toThrow();
  });

  it('names the sharp themes in the guide, and the modes where --color-glass has no effect', async () => {
    // SAFETY: runpane:theme:read always returns the guide as text (themeReadResult in the runpane contract).
    const { guide } = await registry.invoke('runpane:theme:read', [{}]) as { guide: string };
    expect(guide).toContain(`Sharp themes: ${SHARP_THEMES.join(', ')}.`);
    expect(guide).toMatch(/Reduce transparency.*High contrast and the High Legibility theme draw it solid.*--color-glass has no effect/);
  });
});
