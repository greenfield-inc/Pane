import { beforeEach, expect, it, vi } from 'vitest';

/** An Android phone: it lets an app ask twice, and reports a first no as it does a phone that was never asked. */
const phone = vi.hoisted(() => ({ asked: 0, allowed: false, answers: 'no' as 'yes' | 'no' | 'nothing', saidNo: false }));
const answer = () => ({ granted: phone.allowed, canAskAgain: phone.asked < 2 });
vi.mock('react-native', () => ({
  Platform: { OS: 'android' },
  TurboModuleRegistry: { get: () => ({ shouldShowRequestPermissionRationale: async () => phone.saidNo }) },
}));
vi.mock('expo-notifications', () => ({
  setNotificationHandler: () => undefined,
  IosAuthorizationStatus: { PROVISIONAL: 3 },
  getPermissionsAsync: async () => answer(),
  requestPermissionsAsync: async () => {
    phone.asked += 1;
    phone.allowed = phone.answers === 'yes';
    phone.saidNo = phone.answers === 'no';
    return answer();
  },
  getDevicePushTokenAsync: async () => ({ data: 'fcm' }),
}));
vi.mock('@/auth/secureStore', () => ({
  secureStore: { getItem: async () => 'install', setItem: async () => undefined },
}));
vi.mock('@/features/liveBoard/liveBoardSetting', () => ({ silentUpdatesWanted: async () => false }));

const ready = { platform: 'android', registration: 'registered', provider: 'ready', code: 'PUSH_READY', message: '' };
/** Registers for alerts with a computer that can send them, as Pane does each time it opens or comes back to the front. */
async function registers() {
  const { devicePush } = await import('./device');
  const { registerForPush } = await import('./registration');
  // SAFETY: both channels the registration calls answer with a push status.
  return (await registerForPush({ ...devicePush, invoke: async <T>() => ready as T }, 'studio', null)).state;
}

beforeEach(() => {
  vi.resetModules();
  Object.assign(phone, { asked: 0, allowed: false, answers: 'no', saidNo: false });
});

it('asks about notifications once: a no stands when Pane comes back to the front, and after a restart', async () => {
  expect(await registers()).toBe('denied');
  expect(await registers()).toBe('denied');
  vi.resetModules();
  expect(await registers()).toBe('denied');
  expect(phone.asked).toBe(1);
});

it('registers once notifications are turned on in Android Settings after a no', async () => {
  await registers();
  phone.allowed = true;
  expect(await registers()).toBe('registered');
  expect(phone.asked).toBe(1);
});

it('registers after a yes', async () => {
  phone.answers = 'yes';
  expect(await registers()).toBe('registered');
});

it('asks again when the question was left open, as by going to the home screen', async () => {
  phone.answers = 'nothing';
  await registers();
  phone.answers = 'yes';
  expect(await registers()).toBe('registered');
  expect(phone.asked).toBe(2);
});
