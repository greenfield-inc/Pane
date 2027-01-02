import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
  HANDOFF_COMPUTER_PREFIX,
  HANDOFF_GROUP,
  HANDOFF_INDEX,
  HANDOFF_LARGEST_COUNT,
  HANDOFF_SERVICE,
  HANDOFF_VERSION,
  handoffComputerItem,
  handoffFor,
  handoffIndexItem,
  saveWidgetHandoff,
  widgetHandoffSaver,
  type HandoffComputer,
  type HandoffStore,
  type WidgetHandoff,
} from './extensionHandoff';

function memoryStore() {
  const items = new Map<string, string>();
  /** Every change in order, to check what an extension reading halfway would find. */
  const steps: string[] = [];
  const store: HandoffStore = {
    getItem: async key => items.get(key) ?? null,
    setItem: async (key, value) => { steps.push(`set ${key}`); items.set(key, value); },
    deleteItem: async key => { steps.push(`delete ${key}`); items.delete(key); },
  };
  return { store, items, steps };
}

const computer = (id: string): HandoffComputer => ({ id, name: id, color: { light: '#7c3aed', dark: '#c4b5fd' }, readOnly: false, baseUrl: `https://${id}.example.test`, token: `token-${id}` });
const handoff = (...ids: string[]): WidgetHandoff => ({ runtimeId: 'install-1', clientLabel: 'Pane for iOS', computers: ids.map(computer) });

describe('saveWidgetHandoff', () => {
  it('saves one item per computer and an index that counts them', async () => {
    const { store, items } = memoryStore();
    await saveWidgetHandoff(store, handoff('studio', 'laptop'));
    expect(JSON.parse(items.get('index') ?? '')).toEqual({ version: 1, runtimeId: 'install-1', clientLabel: 'Pane for iOS', count: 2 });
    expect(JSON.parse(items.get('computer.1') ?? '')).toEqual(computer('laptop'));
    expect([...items.keys()].sort()).toEqual(['computer.0', 'computer.1', 'index']);
  });

  it('hands over the key a relay computer must show', async () => {
    const { store, items } = memoryStore();
    await saveWidgetHandoff(store, { ...handoff(), computers: [{ ...computer('studio'), fingerprint: 'studio-key' }] });
    expect(JSON.parse(items.get('computer.0') ?? '')).toMatchObject({ fingerprint: 'studio-key' });
  });

  it('takes the index away before it changes a computer, and puts it back last', async () => {
    const { store, steps } = memoryStore();
    await saveWidgetHandoff(store, handoff('studio', 'laptop'));
    steps.length = 0;
    await saveWidgetHandoff(store, handoff('laptop'));
    expect(steps).toEqual(['delete computer.1', 'delete index', 'set computer.0', 'set index']);
  });

  it('removes a computer left behind by a save that stopped after the index was taken away', async () => {
    const { store, items } = memoryStore();
    await saveWidgetHandoff(store, handoff('studio', 'laptop'));
    // The app was ended inside a save: the index is gone, both computers' tokens are still there.
    items.delete('index');
    await saveWidgetHandoff(store, null);
    expect(items.size).toBe(0);

    await saveWidgetHandoff(store, handoff('studio', 'laptop'));
    items.delete('index');
    await saveWidgetHandoff(store, handoff('studio'));
    expect([...items.keys()].sort()).toEqual(['computer.0', 'index']);
  });

  it('names the script package in the index when there is one', async () => {
    const { store, items } = memoryStore();
    await saveWidgetHandoff(store, { ...handoff('studio'), script: { api: 1, sha256: 'abc' } });
    expect(JSON.parse(items.get('index') ?? '')).toMatchObject({ count: 1, script: { api: 1, sha256: 'abc' } });
  });

  it('leaves nothing, tokens included, when there is nothing to hand over', async () => {
    const { store, items } = memoryStore();
    await saveWidgetHandoff(store, handoff('studio', 'laptop'));
    await saveWidgetHandoff(store, null);
    expect(items.size).toBe(0);
    await saveWidgetHandoff(store, handoff('studio'));
    await saveWidgetHandoff(store, handoff());
    expect(items.size).toBe(0);
  });
});

describe('widgetHandoffSaver', () => {
  it('writes the keychain only when the computers changed', async () => {
    const { store, steps } = memoryStore();
    const save = widgetHandoffSaver(store);
    await save(handoff('studio'));
    const first = steps.length;
    await save(handoff('studio'));
    expect(steps).toHaveLength(first);
    await save(handoff('studio', 'laptop'));
    expect(steps.length).toBeGreaterThan(first);
  });

  it('tries again after a save that failed', async () => {
    const { store, items } = memoryStore();
    const setItem = vi.spyOn(store, 'setItem').mockRejectedValueOnce(new Error('keychain locked'));
    const save = widgetHandoffSaver(store);
    await expect(save(handoff('studio'))).rejects.toThrow('keychain locked');
    await save(handoff('studio'));
    expect(setItem).toHaveBeenCalledTimes(3);
    expect(items.has('index')).toBe(true);
  });
});

describe('handoffFor', () => {
  const install = { runtimeId: 'install-1', clientLabel: 'Pane for iOS' };

  it('hands over nothing when no widget is placed or no computer is saved', () => {
    expect(handoffFor(null, install)).toBeNull();
    expect(handoffFor([], install)).toBeNull();
  });

  it('hands over the saved computers with the id and name of this install', () => {
    expect(handoffFor([computer('studio')], install)).toEqual({ ...install, computers: [computer('studio')] });
  });
});

describe('the Swift side of the handoff (targets/widgets/Refresh.swift)', () => {
  // The extension has no test target, and a name that drifts makes it find no handoff and quietly
  // stop refreshing. So the Swift file is read as text: it must contain every name saved here.
  const swift = (file: string) => readFileSync(path.join(__dirname, '..', '..', '..', 'targets', 'widgets', file), 'utf8');
  const refresh = swift('Refresh.swift');

  it('looks in the same keychain service and group', () => {
    // expo-secure-store adds ":no-auth" to the service of an item kept without Face ID.
    expect(refresh).toContain(`private static let service = "${HANDOFF_SERVICE}:no-auth"`);
    expect(refresh).toContain('kSecAttrAccessGroup as String: SnapshotStore.appGroup');
    expect(swift('Snapshot.swift')).toContain(`"${HANDOFF_GROUP}"`);
  });

  it('reads the items by the names they are saved under', () => {
    expect(refresh).toContain(`item("${HANDOFF_INDEX}")`);
    expect(refresh).toContain(`item("${HANDOFF_COMPUTER_PREFIX}\\(position)")`);
    expect(refresh).toContain(`index["version"] as? Int == ${HANDOFF_VERSION}`);
    expect(refresh).toContain(`static let largestCount = ${HANDOFF_LARGEST_COUNT}`);
  });

  it('checks a computer’s key where iOS asks: URLSession.bytes(for:) asks only the task-level delegate', () => {
    expect(refresh).toContain('session.bytes(for: request)');
    expect(refresh).toContain('urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge');
  });

  it('reads every field that is saved', () => {
    const script = { api: 1, sha256: 'abc' };
    for (const field of Object.keys(handoffIndexItem({ ...handoff('studio'), script }, 1))) expect(refresh).toContain(`index["${field}"]`);
    for (const field of Object.keys(script)) expect(refresh).toContain(`named["${field}"]`);
    for (const field of Object.keys(handoffComputerItem({ ...computer('studio'), fingerprint: 'key' }))) expect(refresh).toContain(`saved["${field}"]`);
    for (const field of Object.keys(computer('studio').color)) expect(refresh).toContain(`color["${field}"]`);
  });
});
