import { create } from 'zustand';

import { keepMachineFiles, machineFileName as fileName, type SavedStateFiles } from '@/daemon/savedState';

import { focusedTab, type SplitState } from './sessionSplit';

/** The Panes and Sessions shown most recently keep their tabs. */
const KEEP = 100;

/** What a Pane or Session last showed: its tab, or two of them side by side and the side in use. */
export type LastTabs = SplitState & { left: string };

type ByScreen = Readonly<Record<string, LastTabs>>;
const NONE: ByScreen = {};

interface LastTabsState {
  /** By machine id, then by Session id, or Pane id for a Pane's own screen; the one shown last comes last. */
  last: Readonly<Record<string, ByScreen>>;
  /** Reads what the phone kept for `machineIds`, and deletes every other machine's. */
  restore(machineIds: readonly string[]): void;
  /** Keeps what a Pane or Session shows. Null forgets it, so it opens as it did the first time. */
  record(machineId: string, screenId: string, tabs: LastTabs | null): void;
  /** Forgets a machine that is removed, signed out or paired again under a new id. */
  forget(machineId: string): void;
}

/** The tabs this phone last showed in each Pane and Session, kept on the phone in one file per machine. */
export function createLastTabs(files: SavedStateFiles, options: { saves(machineId: string): boolean }) {
  return create<LastTabsState>((set, get) => {
    const change = (machineId: string, screens: ByScreen) => {
      set(state => ({ last: { ...state.last, [machineId]: screens } }));
      if (!options.saves(machineId)) return;
      if (Object.keys(screens).length === 0) files.remove(fileName(machineId));
      else files.write(fileName(machineId), JSON.stringify(screens));
    };
    return {
      last: {},
      restore: machineIds => {
        keepMachineFiles(files, machineIds);
        set({ last: Object.fromEntries(machineIds.map(id => [id, parseScreens(files.read(fileName(id)))])) });
      },
      record: (machineId, screenId, tabs) => {
        const { [screenId]: _, ...others } = get().last[machineId] ?? NONE;
        change(machineId, Object.fromEntries([...Object.entries(others), ...(tabs ? [[screenId, tabs] as const] : [])].slice(-KEEP)));
      },
      forget: machineId => change(machineId, NONE),
    };
  });
}

/**
 * What a Pane or Session comes back on: the tabs it was left on, unless they hide one whose agent waits for the
 * person (`waiting`). That one shows then, since a row or a widget that says so names only the Pane.
 */
export function comeBackOn(last: LastTabs | undefined, waiting: readonly string[]): LastTabs | undefined {
  if (!last || waiting.length === 0 || waiting.includes(focusedTab(last) ?? '')) return last;
  if (last.right && waiting.includes(last.right)) return { ...last, focus: 'right' };
  return { ...last, left: waiting.includes(last.left) ? last.left : waiting[0], focus: 'left' };
}

function parseScreens(text: string | null): ByScreen {
  try {
    const saved: unknown = JSON.parse(text ?? '{}');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return NONE;
    return Object.fromEntries(Object.entries(saved).filter((entry): entry is [string, LastTabs] => isLastTabs(entry[1])));
  } catch {
    return NONE;
  }
}

function isLastTabs(value: unknown): value is LastTabs {
  if (!value || typeof value !== 'object') return false;
  const { left, right, focus } = value as Record<string, unknown>;
  return typeof left === 'string' && (right === null || typeof right === 'string') && (focus === 'left' || focus === 'right');
}
