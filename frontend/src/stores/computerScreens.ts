import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { createScreenPictures } from '../../../shared/remoteScreen/screenPictures';
import type { ComputerPanelState, ComputerScreenAnswer, ComputerScreenEvent, ComputerScreenInput, ComputerScreensApi } from '../../../shared/types/computerScreen';
import type { MachineState } from '../../../shared/types/machineConnections';
import type { SessionPanelLayout, ToolPanel } from '../../../shared/types/panels';
import type { RemoteScreenPermissions } from '../../../shared/types/remoteScreen';

/** What still has to be turned on at the other computer; null for the two macOS switches only. */
type SetupNeed = 'access' | 'yours' | 'switch' | null;

export type ComputerPhase =
  /** Nothing shows it, so there is no connection. */
  | { kind: 'idle' }
  | { kind: 'opening' }
  | { kind: 'live' }
  | { kind: 'setup'; need: SetupNeed; permissions: RemoteScreenPermissions | null }
  /** Another device has it. */
  | { kind: 'used'; by: string }
  /** It opens by itself once the computer is back. */
  | { kind: 'offline' }
  | { kind: 'stopped'; title: string; message: string; retry: boolean };

/** Which tab the picture came from, for putting that tab back where it was. */
export interface MinimizedScreen {
  panel: ToolPanel;
  /** The machine whose Session the tab is in, and that Session. */
  hostId: string;
  session: { id: string; name: string };
  /** The Session's layout just before. */
  layout: SessionPanelLayout;
}

export interface ComputerScreen {
  name: string;
  phase: ComputerPhase;
  size: { w: number; h: number } | null;
  /** The one tab that shows the live picture; every other tab of this computer is paused. */
  live: { panelId: string; sessionId: string } | null;
}

interface ComputerScreensState {
  /** By install id. */
  screens: Record<string, ComputerScreen>;
  minimized: Record<string, MinimizedScreen>;
  /** Tabs coming back from the small picture, by tab, until their Session places them. */
  returning: Record<string, MinimizedScreen>;
  /** The computer this window's keyboard goes to. */
  keys: string | null;
  machines: MachineState[];
}

interface ScreenPlayer {
  readonly canvas: HTMLCanvasElement;
  show(data: ArrayBuffer): void;
  close(): void;
}

export interface ComputerScreensDeps {
  api(): ComputerScreensApi | undefined;
  createPlayer(send: (input: ComputerScreenInput) => void, resized: (size: { w: number; h: number }) => void): ScreenPlayer;
  /** Install ids of the computers whose screen was stopped there, kept over a restart. */
  stopped: { read(): string[]; write(ids: string[]): void };
  /** Hears every saved machine's state, and each closed tab. */
  watch(onMachines: (machines: MachineState[]) => void, onPanelDeleted: (panelId: string) => void): void;
}

/** How long a screen nothing shows stays connected, so a switch between Sessions never drops it. */
export const HIDDEN_FOR_MS = 15_000;
const RECONNECT_EVERY_MS = 2_000;
const RECONNECT_FOR_MS = 60_000;
/** How often a computer that isn't set up is asked again while its card shows. */
const SETUP_EVERY_MS = 5_000;

const NEEDS = new Map<string, SetupNeed>([
  ['ERR_READ_ONLY_ACCESS', 'access'],
  ['ERR_REMOTE_SCREEN_NOT_YOURS', 'yours'],
  ['ERR_REMOTE_SCREEN_OFF', 'switch'],
]);
/** A Pane from before computers could ask. */
const OLD_PANE = new Set(['ERR_REMOTE_SCREEN_PHONES_ONLY', 'ERR_UNKNOWN_CHANNEL']);

/** Whether `check` found something left to turn on. */
export function needsSetup(answer: ComputerScreenAnswer): boolean {
  if (answer.state === 'refused') return NEEDS.has(answer.code);
  return answer.state === 'open' && !(answer.permissions.screenRecording && answer.permissions.accessibility);
}

interface View {
  panelId: string;
  sessionId: string;
}

/** The connection and timers behind one computer's `ComputerScreen`. */
interface Link {
  machineId: string | null;
  player: ScreenPlayer;
  /** Tabs in view, the one clicked or shown last at the end: that one is live. */
  views: View[];
  attempt: symbol | null;
  timer: ReturnType<typeof setTimeout> | undefined;
  idle: ReturnType<typeof setTimeout> | undefined;
  /** When the connection dropped, while it keeps trying. */
  droppedAt: number | null;
}

/**
 * Every other computer's screen this window shows (docs/REMOTE_SCREEN.md): one connection and one live
 * picture per computer, whichever tab or small picture shows it.
 */
export function createComputerScreens(deps: ComputerScreensDeps) {
  const store = createStore<ComputerScreensState>(() => ({ screens: {}, minimized: {}, returning: {}, keys: null, machines: [] }));
  const links = new Map<string, Link>();
  let watching = false;

  const patch = (id: string, change: Partial<ComputerScreen>) => store.setState(({ screens }) => (
    screens[id] ? { screens: { ...screens, [id]: { ...screens[id], ...change } } } : {}
  ));
  const without = <Value>(record: Record<string, Value>, key: string) => Object.fromEntries(Object.entries(record).filter(([other]) => other !== key));
  /** What a screen nothing connects to shows. One stopped at the other computer stays so until the person opens it. */
  const resting = (id: string, name: string): ComputerPhase => (deps.stopped.read().includes(id)
    ? { kind: 'stopped', title: `Stopped on ${name}`, message: 'Someone there pressed Stop, or turned it off.', retry: true }
    : { kind: 'idle' });
  /** The person opened it. */
  const opened = (id: string) => deps.stopped.write(deps.stopped.read().filter(other => other !== id));
  const phaseOf = (id: string) => store.getState().screens[id]?.phase.kind;
  const machineOf = (id: string) => store.getState().machines.find(machine => machine.installId === id);
  const shown = (id: string) => (links.get(id)?.views.length ?? 0) > 0 || id in store.getState().minimized;

  function link(id: string, name: string): Link {
    const found = links.get(id);
    if (found) return found;
    const made: Link = {
      machineId: null, views: [], attempt: null, timer: undefined, idle: undefined, droppedAt: null,
      player: deps.createPlayer(input => { if (made.machineId) deps.api()?.send(made.machineId, input); }, size => patch(id, { size })),
    };
    links.set(id, made);
    store.setState(({ screens }) => ({ screens: { ...screens, [id]: { name, phase: resting(id, name), size: null, live: null } } }));
    return made;
  }

  function disconnect(id: string, to: ComputerPhase): void {
    const at = links.get(id);
    if (!at) return;
    clearTimeout(at.timer);
    at.attempt = null;
    if (at.machineId) deps.api()?.close(at.machineId);
    at.machineId = null;
    at.player.close();
    patch(id, { phase: to });
  }

  function later(id: string, ms: number): void {
    const at = links.get(id);
    if (!at) return;
    clearTimeout(at.timer);
    at.timer = setTimeout(() => { if (shown(id)) void connect(id, false); }, ms);
  }

  /** The connection dropped or never answered: it keeps trying for a minute. */
  function lost(id: string, message: string): void {
    const at = links.get(id);
    if (!at) return;
    at.droppedAt ??= Date.now();
    if (Date.now() - at.droppedAt > RECONNECT_FOR_MS) {
      at.droppedAt = null;
      disconnect(id, { kind: 'stopped', title: `Lost the connection to ${store.getState().screens[id]?.name}`, message, retry: true });
      return;
    }
    disconnect(id, { kind: 'opening' });
    later(id, RECONNECT_EVERY_MS);
  }

  async function connect(id: string, takeOver: boolean): Promise<void> {
    const at = links.get(id);
    const api = deps.api();
    if (!at || !api) return;
    clearTimeout(at.timer);
    const machine = machineOf(id);
    const name = store.getState().screens[id]?.name ?? '';
    if (!machine) {
      disconnect(id, { kind: 'stopped', title: `${name} isn’t linked with this computer`, message: 'Link it in Settings › Remote Access to see its screen here.', retry: false });
      return;
    }
    if (machine.kind === 'local') {
      disconnect(id, { kind: 'stopped', title: 'This is the computer you’re using', message: `The tab shows ${name} on your other computers.`, retry: false });
      return;
    }
    if (machine.status === 'offline') {
      disconnect(id, { kind: 'offline' });
      return;
    }
    const attempt = Symbol(id);
    at.attempt = attempt;
    at.machineId = machine.id;
    // A card that asks again by itself stays up while it asks.
    if (phaseOf(id) !== 'setup') patch(id, { phase: { kind: 'opening' } });
    const answer = await api.open(machine.id, takeOver);
    if (at.attempt !== attempt) return;
    if (answer.state === 'used') patch(id, { phase: { kind: 'used', by: answer.by } });
    else if (answer.state === 'refused') refused(id, name, answer);
    else if (needsSetup(answer)) patch(id, { phase: { kind: 'setup', need: null, permissions: answer.permissions } });
    else if (phaseOf(id) === 'setup') patch(id, { phase: { kind: 'opening' } });
  }

  function refused(id: string, name: string, answer: Extract<ComputerScreenAnswer, { state: 'refused' }>): void {
    const need = NEEDS.get(answer.code);
    if (need !== undefined) {
      patch(id, { phase: { kind: 'setup', need, permissions: null } });
      later(id, SETUP_EVERY_MS);
    } else if (OLD_PANE.has(answer.code)) {
      disconnect(id, { kind: 'stopped', title: `${name} can’t show its screen yet`, message: `Update Pane on ${name}, then try again.`, retry: true });
    } else if (answer.code === 'unsupported') {
      disconnect(id, { kind: 'stopped', title: `${name} can’t show its screen`, message: answer.message, retry: true });
    } else {
      lost(id, answer.message);
    }
  }

  function heard(event: ComputerScreenEvent): void {
    const found = [...links].find(([, at]) => at.machineId === event.machineId);
    if (!found) return;
    const [id, at] = found;
    if (event.t === 'picture') {
      at.player.show(event.data);
      at.droppedAt = null;
      if (phaseOf(id) !== 'live') patch(id, { phase: { kind: 'live' } });
    } else if (event.t === 'closed') {
      lost(id, 'Check that both computers are online, then try again.');
    } else if (event.line.t === 'status') {
      const { permissions } = event.line;
      const ready = permissions.screenRecording && permissions.accessibility;
      patch(id, { phase: ready ? { kind: 'opening' } : { kind: 'setup', need: null, permissions } });
    } else if (event.line.t === 'ended') {
      const name = store.getState().screens[id]?.name ?? '';
      const { reason, message, by } = event.line;
      at.droppedAt = null;
      if (reason === 'replaced') disconnect(id, { kind: 'used', by: by ?? 'Another device' });
      else if (reason === 'stopped') {
        deps.stopped.write([...new Set([...deps.stopped.read(), id])]);
        disconnect(id, resting(id, name));
      }
      else if (reason === 'lid') disconnect(id, { kind: 'stopped', title: `${name}’s lid is closed`, message: 'Open the lid, then try again.', retry: true });
      else if (reason === 'sleep') disconnect(id, { kind: 'stopped', title: `${name} is asleep`, message: 'Wake it there, then try again.', retry: true });
      else disconnect(id, { kind: 'stopped', title: `${name}’s screen stopped`, message: message ?? 'Try again.', retry: true });
    }
  }

  /** After what shows a computer changed: which tab is live, and whether it stays connected. */
  function settle(id: string): void {
    const at = links.get(id);
    if (!at) return;
    const live = at.views.at(-1);
    patch(id, { live: live ? { panelId: live.panelId, sessionId: live.sessionId } : null });
    clearTimeout(at.idle);
    if (!shown(id)) at.idle = setTimeout(() => end(id), HIDDEN_FOR_MS);
    else if (phaseOf(id) === 'idle') void connect(id, false);
  }

  function end(id: string): void {
    const at = links.get(id);
    if (!at) return;
    clearTimeout(at.idle);
    at.droppedAt = null;
    disconnect(id, resting(id, store.getState().screens[id]?.name ?? ''));
  }

  /** A tab closed. The last one showing a computer ends its connection at once. */
  function closed(panelId: string): void {
    for (const [id, at] of links) {
      const minimized = store.getState().minimized[id]?.panel.id === panelId;
      if (!minimized && !at.views.some(view => view.panelId === panelId)) continue;
      at.views = at.views.filter(view => view.panelId !== panelId);
      if (minimized) store.setState(state => ({ minimized: without(state.minimized, id) }));
      if (shown(id)) settle(id);
      else {
        patch(id, { live: null });
        end(id);
      }
    }
  }

  /** Hears the machines and closed tabs from the first time a computer is offered or shown. */
  function start(): void {
    if (watching) return;
    watching = true;
    deps.api()?.onEvent(heard);
    deps.watch((machines) => {
      store.setState({ machines });
      for (const id of links.keys()) {
        const phase = store.getState().screens[id]?.phase;
        const kind = phase?.kind;
        const status = machineOf(id)?.status;
        if (shown(id) && (kind === 'offline' || (phase?.kind === 'stopped' && !phase.retry)) && status === 'online') void connect(id, false);
        else if (status === 'offline' && (kind === 'opening' || kind === 'live')) disconnect(id, { kind: 'offline' });
      }
    }, closed);
  }

  return {
    store,
    start,
    /** A tab of this computer came into view, and has the live picture. Returns how it leaves. */
    show({ installId, name }: ComputerPanelState, view: View): () => void {
      start();
      const at = link(installId, name);
      const mine = { ...view };
      at.views.push(mine);
      settle(installId);
      return () => {
        if (!at.views.includes(mine)) return;
        at.views = at.views.filter(other => other !== mine);
        settle(installId);
      };
    },
    /** A paused tab was clicked: it has the live picture now. */
    claim(id: string, panelId: string): void {
      const at = links.get(id);
      const view = at?.views.find(other => other.panelId === panelId);
      if (!at || !view) return;
      at.views = [...at.views.filter(other => other !== view), view];
      settle(id);
    },
    /** "Use it here": takes the screen from the device that has it. */
    takeOver: (id: string) => { void connect(id, true); },
    retry(id: string): void {
      opened(id);
      void connect(id, false);
    },
    /** Picked in the plus menu: one stopped before opens with its tab. */
    picked(id: string): void {
      opened(id);
      if (phaseOf(id) !== 'stopped') return;
      patch(id, { phase: { kind: 'idle' } });
      settle(id);
    },
    send(id: string, input: ComputerScreenInput): void {
      const machineId = links.get(id)?.machineId;
      if (machineId) deps.api()?.send(machineId, input);
    },
    /** This window's keyboard went to a computer, or came back. */
    keys(id: string, on: boolean): void {
      const machineId = links.get(id)?.machineId;
      if (machineId) deps.api()?.keys(machineId, on);
      store.setState(({ keys }) => ({ keys: on ? id : keys === id ? null : keys }));
    },
    paste(id: string): void {
      const machineId = links.get(id)?.machineId;
      if (machineId) deps.api()?.paste(machineId);
    },
    /** The canvas the live picture is drawn on. It moves between a computer's tabs and its small picture. */
    canvas: (id: string) => links.get(id)?.player.canvas,
    minimize(id: string, from: MinimizedScreen): void {
      store.setState(({ minimized }) => ({ minimized: { ...minimized, [id]: from } }));
    },
    /** The small picture was clicked: its tab is on its way back. */
    restore(id: string): MinimizedScreen | undefined {
      const from = store.getState().minimized[id];
      if (!from) return undefined;
      store.setState(({ minimized, returning }) => ({ minimized: without(minimized, id), returning: { ...returning, [from.panel.id]: from } }));
      settle(id);
      return from;
    },
    /** Its tab closed, or its small picture's ×. */
    closed,
    /** The Session put the tab back. */
    returned: (panelId: string) => store.setState(({ returning }) => ({ returning: without(returning, panelId) })),
  };
}

/** A list of install ids kept on this device. */
function storedIds(key: string) {
  return {
    read: () => (window.localStorage.getItem(key) ?? '').split('\n').filter(Boolean),
    write: (ids: string[]) => window.localStorage.setItem(key, ids.join('\n')),
  };
}

export const computerScreens = createComputerScreens({
  api: () => window.electronAPI?.computerScreens,
  createPlayer: (send, resized) => {
    const canvas = document.createElement('canvas');
    canvas.className = 'block h-full w-full';
    const pictures = createScreenPictures({ canvas, send: message => { if (message.t !== 'keys' && message.t !== 'clipboard') send(message); }, sharpness: () => 'full', resized });
    return { canvas, show: pictures.show, close: pictures.close };
  },
  stopped: storedIds('pane.computer-screens.stopped'),
  watch: (onMachines, onPanelDeleted) => {
    const { machines, events } = window.electronAPI;
    void machines.list().then(onMachines).catch(() => undefined);
    machines.onEvent(event => { if (event.type === 'machines') onMachines(event.machines); });
    events.onPanelDeleted(({ panelId }) => onPanelDeleted(panelId));
  },
});

export function useComputerScreens<Value>(select: (state: ComputerScreensState) => Value): Value {
  return useStore(computerScreens.store, select);
}

/** Whether the tab is a small picture now, so its Session leaves it out of its tabs. */
export function isMinimized(panel: ToolPanel): boolean {
  return panel.type === 'computer' && Object.values(computerScreens.store.getState().minimized).some(({ panel: { id } }) => id === panel.id);
}

/** The computer a `computer` tab shows. */
export function computerOf(panel: ToolPanel): ComputerPanelState | null {
  // SAFETY: the panel type determines the custom-state shape.
  return panel.type === 'computer' ? panel.state.customState as ComputerPanelState : null;
}

const recent = storedIds('pane.computer-screens.recent');

/** Install ids of the computers opened on this device, newest first. */
export function recentComputers(): string[] {
  return recent.read();
}

export function rememberComputer(installId: string): void {
  recent.write([installId, ...recentComputers().filter(id => id !== installId)].slice(0, 20));
}
