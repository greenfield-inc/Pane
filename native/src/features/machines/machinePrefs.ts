import { create } from 'zustand';

import { secureStore } from '@/auth/secureStore';

/** Per device: the home filter and New's machine stay as the person left them across relaunches. */
const ALL_KEY = 'pane.native.allMachines';
const LAST_NEW_KEY = 'pane.native.lastNewMachine';
const NEW_KIND_KEY = 'pane.native.newKind';
const NEW_TO_KEY = 'pane.native.newTo';

export type NewKind = 'session' | 'pane';

interface MachinePrefsState {
  /** Home shows every saved machine's list instead of the current machine's. On until the person picks one machine. */
  all: boolean;
  /** The profile id New last created on; New starts there. */
  lastNew: string | null;
  /** Session or Pane, as New was last left or last made, and who the last Session was to (a `SessionChoice` key): New starts with both. */
  newKind: NewKind;
  newTo: string | null;
  setAll(all: boolean): void;
  setLastNew(profileId: string): void;
  setNewKind(kind: NewKind): void;
  setNewTo(key: string): void;
}

export const useMachinePrefs = create<MachinePrefsState>(set => ({
  all: true,
  lastNew: null,
  newKind: 'session',
  newTo: null,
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
}));

void Promise.all([ALL_KEY, LAST_NEW_KEY, NEW_KIND_KEY, NEW_TO_KEY].map(key => secureStore.getItem(key))).then(([all, lastNew, newKind, newTo]) => {
  useMachinePrefs.setState(state => ({
    all: all === null ? state.all : all === '1',
    lastNew: lastNew ?? state.lastNew,
    newKind: newKind === 'session' || newKind === 'pane' ? newKind : state.newKind,
    newTo: newTo ?? state.newTo,
  }));
}).catch(() => undefined);
