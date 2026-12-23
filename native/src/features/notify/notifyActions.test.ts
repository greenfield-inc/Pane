import { describe, expect, it, vi } from 'vitest';

import type { RemoteFetch } from '@shared/remoteClient';
import type { NotifyRemoteCommand } from '@shared/types/notify';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import type { NotifyPush } from '@/features/links/links';

import { commandForAction, notifyCategories, optionsCategory, sendDirect, sendNotifyCommand, type NotifySender } from './notifyActions';

const work: RemotePaneConnectionProfile = { id: 'Work Mac:http://127.0.0.1:42157:abcd1234', label: 'Work Mac', baseUrl: 'http://127.0.0.1:42157', token: 'secret', transport: 'http+sse' };
const options: NotifyPush = { host: work.id, notifyId: 'q1', ui: 'options', choices: ['Ship it', 'Wait', 'Cancel'], clear: false };

describe('notifyCategories', () => {
  it('offers Approve and Deny, with Deny destructive, and Reply with a text field; none needs an unlock', () => {
    expect(notifyCategories(false)).toEqual([
      {
        identifier: 'pane.notify.approve',
        actions: [
          { identifier: 'approve', buttonTitle: 'Approve', options: { opensAppToForeground: false, isAuthenticationRequired: false } },
          { identifier: 'deny', buttonTitle: 'Deny', options: { opensAppToForeground: false, isAuthenticationRequired: false, isDestructive: true } },
        ],
      },
      {
        identifier: 'pane.notify.ask',
        actions: [{
          identifier: 'reply', buttonTitle: 'Reply', textInput: { submitButtonTitle: 'Send', placeholder: 'Your answer' },
          options: { opensAppToForeground: false, isAuthenticationRequired: false },
        }],
      },
    ]);
  });

  it('opens the app from every button under the D-13 fallback', () => {
    const actions = notifyCategories(true).flatMap(category => category.actions);
    expect(actions.every(action => action.options?.opensAppToForeground === true)).toBe(true);
  });
});

describe('optionsCategory', () => {
  it('labels one button per choice, at most three, under the question\'s own category', () => {
    expect(optionsCategory('q1', ['Ship it', 'Wait', 'Cancel', 'Later'], false)).toEqual({
      identifier: 'pane.notify.options.q1',
      actions: [
        { identifier: 'choice.0', buttonTitle: 'Ship it', options: { opensAppToForeground: false, isAuthenticationRequired: false } },
        { identifier: 'choice.1', buttonTitle: 'Wait', options: { opensAppToForeground: false, isAuthenticationRequired: false } },
        { identifier: 'choice.2', buttonTitle: 'Cancel', options: { opensAppToForeground: false, isAuthenticationRequired: false } },
      ],
    });
  });
});

describe('commandForAction', () => {
  const approve: NotifyPush = { host: work.id, notifyId: 'q2', ui: 'approve', choices: [], clear: false };
  const ask: NotifyPush = { host: work.id, notifyId: 'q3', ui: 'ask', choices: [], clear: false };

  it('turns Approve and Deny into an approval answer', () => {
    expect(commandForAction(approve, 'approve')).toEqual({ type: 'answer', id: 'q2', answer: { approved: true } });
    expect(commandForAction(approve, 'deny')).toEqual({ type: 'answer', id: 'q2', answer: { approved: false } });
  });

  it('sends the label of the choice pressed', () => {
    expect(commandForAction(options, 'choice.1')).toEqual({ type: 'answer', id: 'q1', answer: { choice: 'Wait' } });
    expect(commandForAction(options, 'choice.7')).toBeNull();
  });

  it('sends a typed reply, trimmed, and nothing for an empty one', () => {
    expect(commandForAction(ask, 'reply', '  use main  ')).toEqual({ type: 'answer', id: 'q3', answer: { text: 'use main' } });
    expect(commandForAction(ask, 'reply', '   ')).toBeNull();
  });

  it('names the version the alert was raised for, and none for an alert that carries none', () => {
    expect(commandForAction({ ...approve, version: 2 }, 'approve')).toEqual({ type: 'answer', id: 'q2', answer: { approved: true }, version: 2 });
    expect(commandForAction({ ...options, version: 1 }, 'choice.0')).toEqual({ type: 'answer', id: 'q1', answer: { choice: 'Ship it' }, version: 1 });
    expect(commandForAction({ ...ask, version: 3 }, 'reply', 'use main')).toEqual({ type: 'answer', id: 'q3', answer: { text: 'use main' }, version: 3 });
    expect(commandForAction(approve, 'approve')).not.toHaveProperty('version');
  });

  it('leaves a plain tap to the sheet', () => {
    expect(commandForAction(approve, 'expo.modules.notifications.actions.DEFAULT')).toBeNull();
  });
});

describe('sendNotifyCommand', () => {
  const sender = (fetch: RemoteFetch): NotifySender => ({ fetch, runtimeId: 'pane-native-1', clientLabel: 'Pane for iOS', deviceLabel: 'Parsa’s iPhone' });
  const reply = (status: number, body: unknown): RemoteFetch => vi.fn(async () => ({ ok: status < 300, status, body: null, json: async () => body as never }));

  it('posts the command to /invoke with this phone\'s identity and the token in a header', async () => {
    const fetch = reply(200, { ok: true, result: null });
    await expect(sendNotifyCommand(sender(fetch), work, { type: 'answer', id: 'q1', answer: { choice: 'Wait' } })).resolves.toEqual({ status: 'sent' });
    expect(fetch).toHaveBeenCalledWith('http://127.0.0.1:42157/invoke', expect.objectContaining({
      method: 'POST',
      headers: {
        Authorization: 'Bearer secret',
        'X-Pane-Remote-Runtime-Id': 'pane-native-1',
        'X-Pane-Client-Label': 'Pane for iOS',
        'X-Pane-Client-Device-Label': 'Parsa%E2%80%99s%20iPhone',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ channel: 'notify:remote-command', args: [{ type: 'answer', id: 'q1', answer: { choice: 'Wait' } }], runtimeId: 'pane-native-1', clientLabel: 'Pane for iOS' }),
    }));
  });

  it('passes on the host\'s refusal, such as an answer from another screen', async () => {
    const fetch = reply(409, { ok: false, error: { code: 'ERR_NOTIFY_ANSWERED', message: 'Already answered on Parsa’s MacBook. Nothing was sent.' } });
    await expect(sendNotifyCommand(sender(fetch), work, { type: 'answer', id: 'q1', answer: { approved: true } }))
      .resolves.toEqual({ status: 'refused', message: 'Already answered on Parsa’s MacBook. Nothing was sent.' });
  });

  it('marks a refusal for a question that changed, which still waits with a newer version to read', async () => {
    const fetch = reply(409, { ok: false, error: { code: 'ERR_NOTIFY_CHANGED', message: 'This question changed: api-fix updated it after the version you answered (you saw version 1, it is now version 2). Nothing was sent.', next: 'Review the new version, then answer again.' } });
    await expect(sendNotifyCommand(sender(fetch), work, { type: 'answer', id: 'q1', answer: { approved: true }, version: 1 }))
      .resolves.toEqual({ status: 'refused', changed: true, message: 'This question changed: api-fix updated it after the version you answered (you saw version 1, it is now version 2). Nothing was sent. Next: Review the new version, then answer again.' });
  });

  it('passes on what to do next when the host refuses a read-only phone', async () => {
    const fetch = reply(409, { ok: false, error: { code: 'ERR_READ_ONLY_ACCESS', message: 'This device is paired Read only. Nothing was changed.', next: 'Ask the owner for full access.' } });
    await expect(sendNotifyCommand(sender(fetch), work, { type: 'answer', id: 'q1', answer: { approved: true } }))
      .resolves.toEqual({ status: 'refused', message: 'This device is paired Read only. Nothing was changed. Next: Ask the owner for full access.' });
  });

  it('says the host is unreachable when the request fails', async () => {
    const fetch: RemoteFetch = vi.fn(async () => { throw new TypeError('Network request failed'); });
    await expect(sendNotifyCommand(sender(fetch), work, { type: 'answer', id: 'q1', answer: { approved: true } }))
      .resolves.toEqual({ status: 'retry', message: 'Not sent: can\'t reach Work Mac. Try again when it reconnects.' });
  });

  it('asks to reconnect when the host no longer accepts the token', async () => {
    const fetch = reply(401, { ok: false, error: { code: 'ERR_REMOTE_AUTH', message: 'Unauthorized' } });
    await expect(sendNotifyCommand(sender(fetch), work, { type: 'answer', id: 'q1', answer: { approved: true } }))
      .resolves.toEqual({ status: 'refused', message: 'Not sent: Work Mac no longer accepts this phone. Open Pane and connect to it again.' });
  });

  describe('after the host may have the answer', () => {
    const unconfirmed = { status: 'unconfirmed', message: 'Your answer may have reached Work Mac. Open the question to check before answering again.' };
    const approve: NotifyRemoteCommand = { type: 'answer', id: 'q1', answer: { approved: true } };

    it('says the answer may have arrived when the reply is cut off or unreadable', async () => {
      const cutOff: RemoteFetch = vi.fn(async () => ({ ok: true, status: 200, body: null, json: async () => { throw new TypeError('Network request failed'); } }));
      await expect(sendNotifyCommand(sender(cutOff), work, approve)).resolves.toEqual(unconfirmed);
      await expect(sendNotifyCommand(sender(reply(502, '<html>Bad gateway</html>')), work, approve)).resolves.toEqual(unconfirmed);
    });

    it('says the same when the host takes longer than 15 seconds to reply', async () => {
      vi.useFakeTimers();
      try {
        const slow = vi.fn<RemoteFetch>((_url, init) => new Promise<never>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
        }));
        const result = sendNotifyCommand(sender(slow), work, approve);
        await vi.advanceTimersByTimeAsync(15_000);
        await expect(result).resolves.toEqual(unconfirmed);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe('sendDirect', () => {
  it('waits as long as the caller says, so a create that takes 20 seconds still returns what it made', async () => {
    vi.useFakeTimers();
    try {
      const slowCreate = vi.fn<RemoteFetch>(() => new Promise(resolve => {
        setTimeout(() => resolve({ ok: true, status: 200, body: null, json: async () => ({ ok: true, result: { paneId: 'p7' } }) as never }), 20_000);
      }));
      const sent = sendDirect({ fetch: slowCreate, runtimeId: 'pane-native-1', clientLabel: 'Pane for iOS' }, work, 'runpane:panes:create', [{}], {
        unconfirmed: 'may exist',
        refused: 'refused',
        timeoutMs: 130_000,
      });
      await vi.advanceTimersByTimeAsync(20_000);
      await expect(sent).resolves.toEqual({ status: 'sent', result: { paneId: 'p7' } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('says a command with a request id may have arrived when the connection drops, and sends the id', async () => {
    const dropped = vi.fn<RemoteFetch>(() => Promise.reject(new Error('Network request failed')));
    const sent = sendDirect({ fetch: dropped, runtimeId: 'pane-native-1', clientLabel: 'Pane for iOS' }, work, 'runpane:panes:create', [{}], {
      unconfirmed: 'may exist', refused: 'refused', requestId: 'try-1',
    });
    await expect(sent).resolves.toEqual({ status: 'unconfirmed', message: 'may exist' });
    expect(JSON.parse(dropped.mock.calls[0]?.[1]?.body ?? '')).toMatchObject({ requestId: 'try-1' });
  });
});
