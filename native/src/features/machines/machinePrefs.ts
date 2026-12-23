import { create } from 'zustand';

import { boundary, decodeOptionalBoundary } from '@shared/validation/boundaryDecoder';

import { secureStore } from '@/auth/secureStore';

import type { RememberedChoices } from '../newSession/modelChoice';

/** Per device: the home filter and New's machine stay as the person left them across relaunches. */
const ALL_KEY = 'pane.native.allMachines';
const LAST_NEW_KEY = 'pane.native.lastNewMachine';
const NEW_KIND_KEY = 'pane.native.newKind';
const NEW_TO_KEY = 'pane.native.newTo';
const NEW_CHOICES_KEY = 'pane.native.newChoices';

export type NewKind = 'session' | 'pane';

interface MachinePrefsState {
  /** Home shows every saved machine's list instead of the current machine's. On until the person picks one machine. */
  all: boolean;
  /** The profile id New last created on; New starts there. */
  lastNew: string | null;
  /** Session or Pane, as New was last left or last made, and who the last Session was to (a `SessionChoice` key): New starts with both. */
  newKind: NewKind;
  newTo: string | null;
  /** The model and effort last picked for each agent, and the variant for each profile: New starts on them. */
  newChoices: RememberedChoices;
  setAll(all: boolean): void;
  setLastNew(profileId: string): void;
  setNewKind(kind: NewKind): void;
  setNewTo(key: string): void;
  setNewModel(agent: string, pick: { model?: string; effort?: string }): void;
  setNewVariant(profileRef: string, variant: string): void;
}

export const useMachinePrefs = create<MachinePrefsState>(set => ({
  all: true,
  lastNew: null,
  newKind: 'session',
  newTo: null,
  newChoices: {},
  setAll: all => {
    set({ all });
    void secureStore.setItem(ALL_KEY, all ? '1' : '0').catch(() => undefined);
  },
  setLastNew: lastNew => {
    set({ lastNew });
    void secureStore.setItem(LAST_NEW_KEY, lastNew).catch(() => undefined);
  },
  setNewKind: newKind => {
    set({ newKind });
    void secureStore.setItem(NEW_KIND_KEY, newKind).catch(() => undefined);
  },
  setNewTo: newTo => {
    set({ newTo });
    void secureStore.setItem(NEW_TO_KEY, newTo).catch(() => undefined);
  },
  setNewModel: (agent, pick) => saveChoices(set, ({ models, ...rest }) => ({ ...rest, models: { ...models, [agent]: { ...models?.[agent], ...pick } } })),
  setNewVariant: (profileRef, variant) => saveChoices(set, ({ variants, ...rest }) => ({ ...rest, variants: { ...variants, [profileRef]: variant } })),
}));

function saveChoices(set: (change: (state: MachinePrefsState) => Partial<MachinePrefsState>) => void, change: (choices: RememberedChoices) => RememberedChoices): void {
  set(state => {
    const newChoices = change(state.newChoices);
    void secureStore.setItem(NEW_CHOICES_KEY, JSON.stringify(newChoices)).catch(() => undefined);
    return { newChoices };
  });
}

const choicesSchema = boundary.object({
  models: boundary.optional(boundary.record(boundary.object({ model: boundary.optional(boundary.string), effort: boundary.optional(boundary.string) }))),
  variants: boundary.optional(boundary.record(boundary.string)),
});

/** Saved choices as this phone wrote them; anything else is dropped. */
function readChoices(json: string | null): RememberedChoices | undefined {
  if (!json) return undefined;
  try { return decodeOptionalBoundary(JSON.parse(json), choicesSchema); } catch { return undefined; }
}

void Promise.all([ALL_KEY, LAST_NEW_KEY, NEW_KIND_KEY, NEW_TO_KEY, NEW_CHOICES_KEY].map(key => secureStore.getItem(key))).then(([all, lastNew, newKind, newTo, newChoices]) => {
  useMachinePrefs.setState(state => ({
    all: all === null ? state.all : all === '1',
    lastNew: lastNew ?? state.lastNew,
    newKind: newKind === 'session' || newKind === 'pane' ? newKind : state.newKind,
    newTo: newTo ?? state.newTo,
    newChoices: readChoices(newChoices) ?? state.newChoices,
  }));
}).catch(() => undefined);
