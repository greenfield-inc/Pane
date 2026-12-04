import { afterEach, describe, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({ widgets: false as boolean | 'fails', supported: false, saved: null as string | null }));

vi.mock('@/auth/secureStore', () => ({ secureStore: { getItem: () => Promise.resolve(phone.saved), setItem: () => Promise.resolve() } }));
vi.mock('../../../modules/pane-widgets', () => ({
  widgetsPlaced: () => (phone.widgets === 'fails' ? Promise.reject(new Error('WidgetListException')) : Promise.resolve(phone.widgets)),
  liveBoardSupported: () => Promise.resolve(phone.supported),
}));

/** The setting as a fresh launch reads it. */
async function launch(state: Partial<typeof phone>) {
  Object.assign(phone, { widgets: false, supported: false, saved: null }, state);
  vi.resetModules();
  return import('./liveBoardSetting');
}

afterEach(() => {
  Object.assign(phone, { widgets: false, supported: false, saved: null });
});

describe('the board\'s switch and the phone\'s registration (F-3)', () => {
  it('with the switch on and no widget placed, the phone wants silent updates', async () => {
    const { silentUpdatesWanted, useLiveBoardSetting } = await launch({ supported: true });
    expect(await silentUpdatesWanted()).toBe(true);
    expect(useLiveBoardSetting.getState()).toMatchObject({ on: true, supported: true });
  });

  it('with the switch off and no widget placed, it does not', async () => {
    const { silentUpdatesWanted, useLiveBoardSetting } = await launch({ supported: true, saved: '0' });
    expect(await silentUpdatesWanted()).toBe(false);
    useLiveBoardSetting.getState().setOn(true);
    expect(await silentUpdatesWanted()).toBe(true);
  });

  it('on a build that can\'t show a board (every build before its native package), only a widget counts and the switch stays hidden', async () => {
    const { silentUpdatesWanted, useLiveBoardSetting } = await launch({ supported: false });
    expect(await silentUpdatesWanted()).toBe(false);
    expect(useLiveBoardSetting.getState().supported).toBe(false);
    const withWidget = await launch({ supported: false, widgets: true });
    expect(await withWidget.silentUpdatesWanted()).toBe(true);
  });

  it('a failed widget check fails the question, so a refresh keeps the background task and the extension\'s computers', async () => {
    const { silentUpdatesWanted } = await launch({ supported: true, widgets: 'fails' });
    await expect(silentUpdatesWanted()).rejects.toThrow('WidgetListException');
  });
});
