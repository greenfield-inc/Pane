// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useConfigStore } from '../stores/configStore';
import type { AppConfig, SettingsFileProblem } from '../../../shared/types/config';
import { SettingsFileBanner } from './SettingsFileBanner';

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  act(() => root.render(<SettingsFileBanner />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useConfigStore.setState({ config: null });
  vi.unstubAllGlobals();
});

const show = (settingsFileProblem?: SettingsFileProblem) => {
  // SAFETY: The bar reads only this field of the config.
  act(() => useConfigStore.setState({ config: { settingsFileProblem } as AppConfig }));
  return container.textContent;
};

describe('SettingsFileBanner', () => {
  const problem = { path: '/home/ann/.pane/config.json', reason: 'Unexpected token } in JSON at position 120', neverRead: true };

  it('says where the file is, why it cannot be read, and that Pane uses default settings', () => {
    const text = show(problem);
    expect(text).toContain("Pane can't read its settings file on this computer, so it is using default settings.");
    expect(text).toContain('/home/ann/.pane/config.json: Unexpected token } in JSON at position 120');
    expect(text).toContain('lost if you quit first');
  });

  it('does not claim default settings for a file that broke while Pane runs, and goes away once it is fixed', () => {
    const text = show({ ...problem, neverRead: false });
    expect(text).toContain("Pane can't read its settings file on this computer.");
    expect(text).not.toContain('default settings');
    expect(show()).toBe('');
  });
});
