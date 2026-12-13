import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useConfigStore } from '../stores/configStore';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import type { AppConfig } from '../../../shared/types/config';
import { createDefaultRemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import { profileChangeBlockedReason, shownProfileHost } from './sessionProfileHost';

const request = { ref: 'greenfield/reviewer', expect: { agent: 'claude' as const, effect: 'new-conversation' as const } };
const showing = (computerId: string | null) => {
  const remoteDaemon = createDefaultRemoteDaemonConfig();
  if (computerId) {
    const baseUrl = `https://${computerId}.example:8443`;
    remoteDaemon.client = { ...remoteDaemon.client, mode: 'remote', activeProfileId: computerId,
      computers: [{ id: computerId, label: computerId, routes: [{ id: `public:${baseUrl}`, kind: 'public', source: 'manual', baseUrl, token: 'paired' }] }] };
  }
  const config: AppConfig = { gitRepoPath: '', verbose: false, remoteDaemon };
  useConfigStore.setState({ config });
};

describe('where a profile change goes (T-220)', () => {
  const before = useOrchestrationSessionStore.getState();
  const switchProfile = vi.fn();
  const reloadProfile = vi.fn();
  beforeEach(() => useOrchestrationSessionStore.setState({ switchProfile, reloadProfile }));
  afterEach(() => { useOrchestrationSessionStore.setState(before); useConfigStore.setState({ config: null }); vi.clearAllMocks(); });

  it('never sends this computer\'s change to another one the window moved to while the confirmation waited', async () => {
    const host = shownProfileHost('local', 'This computer');
    showing('studio');
    await expect(host.switchProfile('s1', request)).rejects.toThrow('Nothing was sent.');
    await expect(host.reloadProfile('s1', { expect: { agent: 'claude' } })).rejects.toThrow('Nothing was sent.');
    expect(switchProfile).not.toHaveBeenCalled();
    expect(reloadProfile).not.toHaveBeenCalled();

    showing(null);
    await host.switchProfile('s1', request);
    expect(switchProfile).toHaveBeenCalledWith('s1', request);
  });

  it('keeps the reason an older Pane always had, and gives its own when the computer says no', () => {
    expect(profileChangeBlockedReason('local', 'This computer', undefined)).toBeNull();
    expect(profileChangeBlockedReason('studio', 'Studio', true)).toBeNull();
    expect(profileChangeBlockedReason('studio', 'Studio', undefined)).toBe('This Session runs on Studio, and its profile changes only there. Open Pane on Studio and right-click the Session.');
    expect(profileChangeBlockedReason('studio', 'Studio', false)).toContain('turn on This is my computer');
  });
});
