import { beforeAll, describe, expect, it, vi } from 'vitest';

import { readOnlyToken } from '@shared/types/accessLevel';

// Android draws a question's alert from a data-only push in the background task; capture both ends.
const native = vi.hoisted(() => ({
  task: undefined as undefined | ((body: { data: unknown }) => Promise<void>),
  schedule: vi.fn((_request: { content: { categoryIdentifier?: string; body?: string; data?: Record<string, unknown> } }) => Promise.resolve('alert-id')),
  profiles: [] as { id: string; token: string; label?: string; baseUrl?: string }[],
  appState: { currentState: 'background' },
  refresh: vi.fn(),
  widgets: vi.fn(() => Promise.resolve()),
  invoke: vi.fn((_client: { profile: string }, _channel: string, _args: unknown[]) => Promise.resolve({ ok: true })),
}));

vi.mock('react-native', () => ({ Platform: { OS: 'android' }, AppState: native.appState }));
vi.mock('expo-task-manager', () => ({
  defineTask: (_name: string, task: typeof native.task) => { native.task = task; },
}));
vi.mock('expo-notifications', () => ({
  AndroidImportance: { HIGH: 4 },
  DEFAULT_ACTION_IDENTIFIER: 'expo.modules.notifications.actions.DEFAULT',
  setNotificationCategoryAsync: () => Promise.resolve(null),
  setNotificationChannelAsync: () => Promise.resolve(null),
  deleteNotificationCategoryAsync: () => Promise.resolve(true),
  registerTaskAsync: () => Promise.resolve(),
  addNotificationResponseReceivedListener: () => ({ remove: () => undefined }),
  addNotificationReceivedListener: () => ({ remove: () => undefined }),
  getLastNotificationResponse: () => null,
  dismissNotificationAsync: () => Promise.resolve(),
  scheduleNotificationAsync: native.schedule,
}));
vi.mock('@/auth/hosts', () => ({ loadHosts: () => Promise.resolve({ profiles: native.profiles }) }));
vi.mock('@/auth/secureStore', () => ({ secureStore: {} }));
vi.mock('@/daemon/createClient', () => ({
  CLIENT_LABEL: 'Pane', DEVICE_LABEL: 'Phone', getRuntimeId: () => Promise.resolve('runtime'),
  // Looked up at each call, so a test can stand in for the computer with vi.stubGlobal.
  streamingFetch: (...args: Parameters<typeof fetch>) => fetch(...args),
  createDaemonClient: (profile: { id: string }) => ({ profile: profile.id }),
}));
vi.mock('@/daemon/invoke', () => ({ invokeChannel: native.invoke }));
vi.mock('@/features/notifications/usePushSetup', () => ({ requestPushRegistration: native.refresh }));
vi.mock('@/features/widgets/widgetSync', () => ({ refreshWidgetsNow: native.widgets }));
vi.mock('@/features/notifications/device', () => ({
  clearPaneNotifications: () => Promise.resolve(), dismissNotifyAlerts: () => Promise.resolve(),
  devicePush: { platform: 'android' }, getInstallationId: () => Promise.resolve('install-1'), LOUD_NOTICE: 'paneNotice',
}));

beforeAll(async () => {
  await import('./notifyBackground');
});

async function alertFor(notifyUi: string, extra: Record<string, string> = {}) {
  native.schedule.mockClear();
  await native.task?.({ data: { data: { hostProfileId: 'host-1', notifyId: `q-${notifyUi}`, notifyUi, notifyTitle: 'Claude asks', notifyBody: 'auth-refactor', ...extra } } });
  expect(native.schedule).toHaveBeenCalledTimes(1);
  return native.schedule.mock.calls[0][0].content;
}

describe('Android question alerts', () => {
  it('refresh the home-screen widgets, which show the question too', async () => {
    native.widgets.mockClear();
    await alertFor('approve');
    expect(native.widgets).toHaveBeenCalledTimes(1);
  });

  it('give an approval its Approve and Deny buttons, and a question its Reply field', async () => {
    expect((await alertFor('approve')).categoryIdentifier).toBe('pane.notify.approve');
    expect((await alertFor('ask')).categoryIdentifier).toBe('pane.notify.ask');
  });

  it('keep the version the computer raised the alert for, so a button answers that version', async () => {
    native.schedule.mockClear();
    await native.task?.({ data: { data: { eventId: 'notify:q-9:ask:1:v2', hostProfileId: 'host-1', notifyId: 'q-9', notifyUi: 'approve', notifyTitle: 'Claude asks', notifyBody: 'auth-refactor' } } });
    expect(native.schedule.mock.calls[0]?.[0].content).toMatchObject({ data: { notifyId: 'q-9', notifyVersion: '2' } });
    expect((await alertFor('approve')) as { data?: object }).not.toHaveProperty('data.notifyVersion');
  });

  it('put who asked in the header and the whole subhead in the body, which expands (S-6)', async () => {
    const subhead = 'Checks pass. One small focus issue would ship as known.';
    const content = await alertFor('options', { notifyTitle: 'Merge the desktop launch animation?', notifySubtitle: 'launch-d', notifyBody: subhead, notifyChoices: '["Merge","Fix first","Hold"]' });
    expect(content).toMatchObject({ title: 'Merge the desktop launch animation?', subtitle: 'launch-d', body: subhead });
  });

  it('draw an older desktop\'s alert as before, with no header line', async () => {
    const content = await alertFor('approve');
    expect(content).toMatchObject({ title: 'Claude asks', body: 'auth-refactor' });
    expect(content).not.toHaveProperty('subtitle');
  });

  it('give a secret request no buttons, so its value is never typed into a notification reply', async () => {
    const content = await alertFor('secret');
    expect(content.categoryIdentifier).toBeUndefined();
  });
});

describe('a button pressed on an alert', () => {
  const press = (data: Record<string, string>) => native.task?.({
    data: { actionIdentifier: 'approve', notification: { request: { identifier: `alert-${data.notifyId}`, content: { title: 'auth-refactor', data }, trigger: null } } },
  });
  const refuse = (error: { code: string; message: string; next?: string }) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: false, error }), { status: 409 })));

  it('sends the version the alert was raised for, and when the question changed since, says so in a notice that opens the question', async () => {
    native.profiles = [{ id: 'host-1', token: 't', label: 'Work Mac', baseUrl: 'http://127.0.0.1:42157' }];
    native.schedule.mockClear();
    refuse({ code: 'ERR_NOTIFY_CHANGED', message: 'This question changed: auth-refactor updated it after the version you answered (you saw version 1, it is now version 2). Nothing was sent.', next: 'Review the new version, then answer again.' });
    try {
      await press({ hostProfileId: 'host-1', notifyId: 'q-changed', notifyUi: 'approve', notifyVersion: '1' });
      const [, sent] = vi.mocked(fetch).mock.calls[0] ?? [];
      expect(JSON.parse(String(sent?.body))).toMatchObject({ channel: 'notify:remote-command', args: [{ type: 'answer', id: 'q-changed', answer: { approved: true }, version: 1 }] });
      expect(native.schedule.mock.calls[0]?.[0].content).toMatchObject({
        body: expect.stringContaining('This question changed'),
        data: { hostProfileId: 'host-1', notifyId: 'q-changed' },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('opens the Pane, not the question, from the notice for one that was already answered', async () => {
    native.profiles = [{ id: 'host-1', token: 't', label: 'Work Mac', baseUrl: 'http://127.0.0.1:42157' }];
    native.schedule.mockClear();
    refuse({ code: 'ERR_NOTIFY_ANSWERED', message: 'Already answered by you on MacBook. Nothing was sent.' });
    try {
      await press({ hostProfileId: 'host-1', notifyId: 'q-answered', notifyUi: 'approve', notifyVersion: '1', paneId: 'p1' });
      expect(native.schedule.mock.calls[0]?.[0].content).toMatchObject({ data: { hostProfileId: 'host-1', paneId: 'p1' } });
      expect(native.schedule.mock.calls[0]?.[0].content).not.toHaveProperty('data.notifyId');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('a button pressed again after the question came back', () => {
  // Both phones keep one identifier per question, so the second alert replaces the first.
  const pressOn = (alert: object) => native.task?.({ data: { actionIdentifier: 'approve', notification: { request: { identifier: 'tag-q-undone', ...alert } } } });
  const raised = (notifyId: string, round: number) => ({ hostProfileId: 'host-1', notifyId, notifyUi: 'approve', notifyTag: 'tag-q-undone', eventId: `notify:${notifyId}:ask:${round}:v1`, notifyTitle: 'Claude asks', notifyBody: 'auth-refactor' });

  it.each([
    // iOS draws the alert itself and hands back what the computer sent.
    ['iPhone', 'q-iphone', async (payload: ReturnType<typeof raised>) => ({ content: { title: 'Claude asks', data: null }, trigger: { type: 'push', payload } })],
    ['Android', 'q-android', async (alert: ReturnType<typeof raised>) => {
      native.schedule.mockClear();
      await native.task?.({ data: { data: alert } });
      return { content: native.schedule.mock.calls[0]?.[0].content, trigger: null };
    }],
  ])('answers once per alert on %s: a repeat of the same press is dropped, and a press on the alert raised after an Undo is sent', async (_phone, notifyId, draw) => {
    native.profiles = [{ id: 'host-1', token: 't', label: 'Work Mac', baseUrl: 'http://127.0.0.1:42157' }];
    const first = await draw(raised(notifyId, 1));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, result: null }), { status: 200 })));
    try {
      await pressOn(first);
      await pressOn(first);
      expect(fetch).toHaveBeenCalledTimes(1);

      // Undone on the computer: the question waits again.
      await pressOn(await draw(raised(notifyId, 2)));
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('any push from a computer', () => {
  const refreshedBy = async (data: Record<string, unknown>) => {
    native.widgets.mockClear();
    native.schedule.mockClear();
    await native.task?.({ data: { data } });
    return native.widgets.mock.calls.length;
  };

  it('refreshes the widgets for the silent push a computer sends when its agents change state, and draws nothing', async () => {
    expect(await refreshedBy({ eventId: 'widgets:4', hostProfileId: 'host-1' })).toBe(1);
    expect(native.schedule).not.toHaveBeenCalled();
  });

  it('refreshes the widgets behind a blocked or finished alert', async () => {
    expect(await refreshedBy({ eventId: 'pane:p1:t1:needs-input:7', hostProfileId: 'host-1', paneId: 'p1', panelId: 't1', sessionPaneId: 'p1' })).toBe(1);
  });

  it('waits for the refresh, so a background launch is not suspended before the snapshot is saved', async () => {
    let saved = false;
    native.widgets.mockImplementationOnce(() => new Promise<void>(resolve => setTimeout(() => { saved = true; resolve(); }, 20)));
    await native.task?.({ data: { data: { eventId: 'widgets:5', hostProfileId: 'host-1' } } });
    expect(saved).toBe(true);
  });

  it('leaves the widgets alone for a push that names no computer', async () => {
    expect(await refreshedBy({ campaign: 'spring' })).toBe(0);
  });
});

describe('relay grants', () => {
  it('hands the grant to the paired computer the push names, and to no other', async () => {
    native.profiles = [{ id: 'host-1', token: 't' }, { id: 'host-2', token: 't' }];
    native.schedule.mockClear();
    await native.task?.({ data: { data: { hostProfileId: 'host-1', paneGrant: 'studio.sig' } } });
    expect(native.invoke.mock.calls).toEqual([[{ profile: 'host-1' }, 'mobile:push-grant', [{ platform: 'android', installationId: 'install-1', grant: 'studio.sig' }]]]);
    expect(native.schedule).not.toHaveBeenCalled();

    // A grant for a computer this phone never paired with goes nowhere.
    native.invoke.mockClear();
    await native.task?.({ data: { data: { hostProfileId: 'stranger', paneGrant: 'other.sig' } } });
    expect(native.invoke).not.toHaveBeenCalled();
  });

  it('hands nothing to a computer this phone is paired Read only with', async () => {
    native.profiles = [{ id: 'host-1', token: readOnlyToken('a') }];
    native.invoke.mockClear();
    await native.task?.({ data: { data: { hostProfileId: 'host-1', paneGrant: 'studio.sig' } } });
    expect(native.invoke).not.toHaveBeenCalled();
  });

  it('refreshes the alert rows once the computer keeps the grant while Pane is open', async () => {
    native.profiles = [{ id: 'host-1', token: 't' }];
    native.appState.currentState = 'active';
    native.refresh.mockClear();
    native.invoke.mockResolvedValueOnce({ ok: false });
    await native.task?.({ data: { data: { hostProfileId: 'host-1', paneGrant: 'other.sig' } } });
    expect(native.refresh).not.toHaveBeenCalled();
    await native.task?.({ data: { data: { hostProfileId: 'host-1', paneGrant: 'studio.sig' } } });
    expect(native.refresh).toHaveBeenCalledTimes(1);
    native.appState.currentState = 'background';
  });
});
