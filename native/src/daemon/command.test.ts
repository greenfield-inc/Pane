import { describe, expect, it } from 'vitest';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';

import { commandChannel } from './command';

describe('commandChannel', () => {
  const failing = (error: Error) => ({ invoke: () => Promise.reject(error) });

  it('says what to check, and where, when the connection gave up on an answer', async () => {
    const sent = commandChannel(failing(new RemoteUnconfirmedResultError('Delivery unknown: resent for five minutes')), 'orchestration-sessions:create', [], 'Check its Sessions');
    await expect(sent).rejects.toThrow(new RemoteUnconfirmedResultError('Check its Sessions'));
    await expect(sent).rejects.toBeInstanceOf(RemoteUnconfirmedResultError);
  });

  it('keeps the host\'s own reason for a refusal', async () => {
    await expect(commandChannel(failing(new Error('No such profile')), 'orchestration-sessions:create', [], 'Check its Sessions')).rejects.toThrow('No such profile');
  });
});
