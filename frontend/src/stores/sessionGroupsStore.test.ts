import { afterEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '../../../shared/types/config';
import { useConfigStore } from './configStore';
import { chosenGroupIdNow, useSessionGroupsStore } from './sessionGroupsStore';

// SAFETY: chosenGroupIdNow reads only sessionGroupsEnabled from the config.
const configWith = (patch: Partial<AppConfig>) => patch as AppConfig;

describe('Session Groups switch (D-673)', () => {
  afterEach(() => {
    useConfigStore.setState({ config: null });
    useSessionGroupsStore.setState({ chosenGroupId: null });
  });

  it('filters and starts Sessions in the chosen group only while Session Groups is on, and keeps the choice while it is off', () => {
    useSessionGroupsStore.setState({ chosenGroupId: 'platform' });
    // Off by default, and off when the setting was never saved.
    useConfigStore.setState({ config: configWith({}) });
    expect(chosenGroupIdNow()).toBeNull();
    useConfigStore.setState({ config: configWith({ sessionGroupsEnabled: false }) });
    expect(chosenGroupIdNow()).toBeNull();
    useConfigStore.setState({ config: configWith({ sessionGroupsEnabled: true }) });
    expect(chosenGroupIdNow()).toBe('platform');
  });
});
