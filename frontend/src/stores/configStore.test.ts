import { describe, expect, it } from 'vitest';
import { htmlFileOpenModeOf, useConfigStore } from './configStore';
import { createDefaultRemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import type { AppConfig } from '../../../shared/types/config';

describe('htmlFileOpenModeOf', () => {
  it('opens the browser preview when the setting is absent or the config has not loaded', () => {
    expect(htmlFileOpenModeOf(null)).toBe('preview');
    expect(htmlFileOpenModeOf({})).toBe('preview');
  });

  it('returns the saved choice', () => {
    expect(htmlFileOpenModeOf({ htmlFileOpenMode: 'source' })).toBe('source');
    expect(htmlFileOpenModeOf({ htmlFileOpenMode: 'preview' })).toBe('preview');
  });
});

describe('each machine\'s config as last read (D-658)', () => {
  it('shows a machine\'s own config again when a host restore names it, and nothing for one never read', () => {
    // A config as read on this computer, or on the saved computer "build".
    const on = (host: string | null): AppConfig => {
      const remoteDaemon = createDefaultRemoteDaemonConfig();
      if (host) remoteDaemon.client = { ...remoteDaemon.client, mode: 'remote', activeProfileId: host, computers: [{ id: host, label: 'Build box', routes: [{ id: 'public:http://127.0.0.1:1', kind: 'public', source: 'link', baseUrl: 'http://127.0.0.1:1', token: 'test-token' }] }] };
      // SAFETY: the store reads only the machine off the config.
      return { remoteDaemon } as AppConfig;
    };
    const here = on(null);
    useConfigStore.setState({ config: here });
    expect(useConfigStore.getState().showKeptConfig('build')).toBe(false);
    useConfigStore.setState({ config: on('build') });

    expect(useConfigStore.getState().showKeptConfig('local')).toBe(true);
    expect(useConfigStore.getState().config).toBe(here);
  });
});
