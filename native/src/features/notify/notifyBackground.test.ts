import { beforeAll, describe, expect, it, vi } from 'vitest';

import { readOnlyToken } from '@shared/types/accessLevel';

// Android draws a question's alert from a data-only push in the background task; capture both ends.
const native = vi.hoisted(() => ({
  task: undefined as undefined | ((body: { data: unknown }) => Promise<void>),
  schedule: vi.fn((_request: { content: { categoryIdentifier?: string } }) => Promise.resolve('alert-id')),
  profiles: [] as { id: string; token: string }[],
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
  CLIENT_LABEL: 'Pane', DEVICE_LABEL: 'Phone', getRuntimeId: () => Promise.resolve('runtime'), streamingFetch: fetch,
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

async function alertFor(notifyUi: string) {
  native.schedule.mockClear();
  await native.task?.({ data: { data: { hostProfileId: 'host-1', notifyId: `q-${notifyUi}`, notifyUi, notifyTitle: 'Claude asks', notifyBody: 'auth-refactor' } } });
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

  it('give a secret request no buttons, so its value is never typed into a notification reply', async () => {
    const content = await alertFor('secret');
    expect(content.categoryIdentifier).toBeUndefined();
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
