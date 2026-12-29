import * as path from 'path';
import { parentPort, Worker, workerData } from 'worker_threads';
import { TerminalStateEmulator } from './terminalStateEmulator';
import type { ProgramStatus } from './agentStatus/programStatus';

/**
 * Hosts every panel's TerminalStateEmulator on one worker thread so xterm's
 * parser never runs on Electron's main event loop. The main side talks to it
 * through RemoteTerminalEmulator (terminalEmulatorClient.ts).
 */

/** What the main process can read synchronously from its cached copy. */
export interface ScreenState {
  screenText: string;
  shellPromptRow?: number;
  /** screenText with ghost cells (dim or placeholder grey) blanked, so placeholder hints do not read as typed input. */
  inputScreenText: string;
  /** Only the ghost cells of screenText, row for row with inputScreenText. */
  ghostScreenText: string;
  isAlternateScreen: boolean;
  oscTitle: string;
  oscProgress: string;
  /** The most urgent OSC 7501 record a program reported, or null. */
  programStatus: ProgramStatus | null;
  /** Earlier output may have been dropped: the scrollback has no free row left. */
  scrollbackFull: boolean;
}

/**
 * Restore source: the normal buffer serialized with scrollback, or the active
 * alternate screen without it. After dispose it is the final capture, which
 * always includes scrollback.
 */
export interface RestoreSnapshot extends ScreenState {
  serialized: string;
}

/** A request the host answers; the connection tags each with a `req` id. */
export type EmulatorQuery =
  | { op: 'state' | 'restore' | 'dispose'; id: number }
  | { op: 'scrollback'; id: number; maxLines: number; joinWrapped?: boolean };

export type EmulatorRequest =
  | { op: 'create'; id: number; cols: number; rows: number }
  | { op: 'write'; id: number; data: string }
  | { op: 'resize'; id: number; cols: number; rows: number }
  | { op: 'clear'; id: number }
  | { op: 'dropProgramStatus'; id: number; which: 'running' | 'finished' }
  | (EmulatorQuery & { req: number });

export type EmulatorReply =
  | { op: 'reply'; req: number; state: ScreenState | RestoreSnapshot | null }
  | { op: 'scrollbackReply'; req: number; id: number; text: string; state: ScreenState }
  /** Unsolicited: the screen changed. Throttled to STATE_PUSH_MS per terminal. */
  | { op: 'screen'; id: number; state: ScreenState }
  /** Unsolicited: a program asked whether the terminal reads OSC 7501. */
  | { op: 'programStatusQuery'; id: number }
  /** Unsolicited: this terminal's answer to a device-attributes or cursor-position request. */
  | { op: 'consoleQuery'; id: number; answer: string }
  /** Unsolicited: the body of an OSC 7577 resume report, not yet verified. */
  | { op: 'programResume'; id: number; body: string };

/** The main side's view of the emulator thread (a Worker, or a MessagePort in tests). */
export interface EmulatorHost {
  postMessage(message: EmulatorRequest): void;
  on(event: 'message', listener: (message: EmulatorReply) => void): void;
  once(event: 'error', listener: (error: Error) => void): void;
  once(event: 'exit', listener: () => void): void;
  unref(): void;
}

interface HostPort {
  postMessage(message: EmulatorReply): void;
  on(event: 'message', listener: (message: EmulatorRequest) => void): void;
}

const STATE_PUSH_MS = 50;
const HOST_MARKER = 'pane-terminal-emulators';

function readState(emulator: TerminalStateEmulator): ScreenState {
  return {
    screenText: emulator.getScreenText(),
    shellPromptRow: emulator.shellPromptRow,
    inputScreenText: emulator.getScreenText({ cells: 'typed' }),
    ghostScreenText: emulator.getScreenText({ cells: 'ghost' }),
    isAlternateScreen: emulator.isAlternateScreen,
    oscTitle: emulator.getOscTitle(),
    oscProgress: emulator.getOscProgress(),
    programStatus: emulator.getProgramStatus() ?? null,
    scrollbackFull: emulator.scrollbackFull,
  };
}

export function sameState(a: ScreenState | undefined, b: ScreenState): boolean {
  return a !== undefined
    && a.screenText === b.screenText
    && a.shellPromptRow === b.shellPromptRow
    && a.inputScreenText === b.inputScreenText
    && a.ghostScreenText === b.ghostScreenText
    && a.isAlternateScreen === b.isAlternateScreen
    && a.oscTitle === b.oscTitle
    && a.oscProgress === b.oscProgress
    && a.scrollbackFull === b.scrollbackFull
    && sameProgramStatus(a.programStatus, b.programStatus);
}

function sameProgramStatus(a: ProgramStatus | null, b: ProgramStatus | null): boolean {
  return a === b || (a !== null && b !== null
    && a.state === b.state && a.kind === b.kind && a.app === b.app && a.title === b.title && a.msg === b.msg);
}

export function serveTerminalEmulators(port: HostPort): void {
  const emulators = new Map<number, TerminalStateEmulator>();
  const lastPushed = new Map<number, ScreenState>();
  const pushTimers = new Map<number, ReturnType<typeof setTimeout>>();

  const pushState = (id: number) => {
    pushTimers.delete(id);
    const emulator = emulators.get(id);
    if (!emulator) return;
    const state = readState(emulator);
    if (sameState(lastPushed.get(id), state)) return;
    lastPushed.set(id, state);
    port.postMessage({ op: 'screen', id, state });
  };

  const schedulePush = (id: number) => {
    if (!pushTimers.has(id)) pushTimers.set(id, setTimeout(() => pushState(id), STATE_PUSH_MS));
  };

  const reply = (req: number, state: ScreenState | RestoreSnapshot | null) => {
    port.postMessage({ op: 'reply', req, state });
  };

  port.on('message', (message) => {
    if (message.op === 'create') {
      const emulator = new TerminalStateEmulator(message.cols, message.rows);
      const { id } = message;
      emulator.onProgramStatusQuery = () => port.postMessage({ op: 'programStatusQuery', id });
      emulator.onConsoleQuery = (answer) => port.postMessage({ op: 'consoleQuery', id, answer });
      emulator.onProgramResumeReport = (body) => port.postMessage({ op: 'programResume', id, body });
      emulators.set(id, emulator);
      return;
    }
    const emulator = emulators.get(message.id);
    switch (message.op) {
      case 'write':
        emulator?.write(message.data);
        schedulePush(message.id);
        return;
      case 'resize':
        emulator?.resize(message.cols, message.rows);
        schedulePush(message.id);
        return;
      case 'clear':
        emulator?.clearScrollback();
        return;
      case 'dropProgramStatus':
        emulator?.dropProgramStatus(message.which);
        schedulePush(message.id);
        return;
      case 'scrollback': {
        const { req, maxLines, joinWrapped } = message;
        if (!emulator) return reply(req, null);
        void emulator.waitForIdle().then(() => {
          // A caller interpreting the last row needs the screen mode from the same frame.
          port.postMessage({ op: 'scrollbackReply', req, id: message.id, text: emulator.getScrollbackText(maxLines, joinWrapped), state: readState(emulator) });
        });
        return;
      }
      case 'state':
      case 'restore':
      case 'dispose': {
        if (!emulator) return reply(message.req, null);
        const { id, op, req } = message;
        if (op === 'dispose') {
          emulators.delete(id);
          lastPushed.delete(id);
        }
        // Answer once queued output has landed, as a live read would. After
        // dispose, serializeForRestore returns the final capture with scrollback.
        void emulator.waitForIdle().then(() => {
          if (op === 'dispose') emulator.dispose();
          const state = readState(emulator);
          reply(req, op === 'state'
            ? state
            : { ...state, serialized: emulator.serializeForRestore(!state.isAlternateScreen) });
        });
        return;
      }
    }
  });
}

/** Spawn an emulator thread running this file. */
export function startTerminalEmulatorHost(): EmulatorHost {
  return new Worker(path.join(__dirname, 'terminalEmulatorHost.js'), { name: HOST_MARKER, workerData: HOST_MARKER });
}

// Only the thread spawned above serves; any other worker importing this file does not.
if (parentPort && workerData === HOST_MARKER) {
  serveTerminalEmulators(parentPort);
}
