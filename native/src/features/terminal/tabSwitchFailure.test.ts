import { describe, expect, it } from 'vitest';

import { PaneError } from '@shared/paneError';
import { RemoteUnconfirmedResultError } from '@shared/remoteClient';

import { tabSwitchRefused } from './tabSwitchFailure';

describe('whether a failed tab switch is worth an alert', () => {
  it('says so when the computer answered and refused', () => {
    expect(tabSwitchRefused(new Error('Panel not found'), 'connected')).toBe(true);
  });

  it('stays quiet while the connection is coming back, in the grace window and after it', () => {
    for (const status of ['reconnecting', 'connecting', 'restoring', 'local', 'error']) {
      expect(tabSwitchRefused(new Error('Network request failed'), status)).toBe(false);
    }
  });

  it('stays quiet when the answer was lost on the way, even if the connection is back by then', () => {
    expect(tabSwitchRefused(new RemoteUnconfirmedResultError('Delivery unknown'), 'connected')).toBe(false);
    expect(tabSwitchRefused(new PaneError('ERR_REMOTE_DELIVERY_UNKNOWN', 'Delivery unknown'), 'connected')).toBe(false);
  });

  it('stays quiet for a request the app itself cancelled', () => {
    const aborted = new Error('Aborted');
    aborted.name = 'AbortError';
    expect(tabSwitchRefused(aborted, 'connected')).toBe(false);
  });
});
