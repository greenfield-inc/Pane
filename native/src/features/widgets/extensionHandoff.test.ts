import { describe, expect, it, vi } from 'vitest';

import { saveWidgetHandoff, widgetHandoffSaver, type HandoffComputer, type HandoffStore, type WidgetHandoff } from './extensionHandoff';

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

  it('takes the index away before it changes a computer, and puts it back last', async () => {
    const { store, steps } = memoryStore();
    await saveWidgetHandoff(store, handoff('studio', 'laptop'));
    steps.length = 0;
    await saveWidgetHandoff(store, handoff('laptop'));
    expect(steps).toEqual(['delete index', 'delete computer.1', 'set computer.0', 'set index']);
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
