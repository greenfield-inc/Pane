// Unit tests run with Vitest's isolation off: one worker process runs many test
// files in turn, so whatever a file leaves behind becomes the next file's
// starting state. Each project's setup file calls guardFileState() at the start
// of every test file. It records the process state a file must leave as it
// found it (env, globals, cwd, timers, process.platform and process.arch); after the file's last hook it restores that state, so the next file
// starts clean, and fails the file for anything the file itself left changed.
//
// Vitest is passed in rather than imported: main and frontend use different
// Vitest versions, and a bare import from shared/ would resolve to the wrong one.

import { EventEmitter } from 'node:events';

interface VitestHandles {
  afterAll(fn: () => void): void;
  vi: {
    isFakeTimers(): boolean;
    useRealTimers(): void;
    unstubAllEnvs(): void;
    unstubAllGlobals(): void;
  };
}

const PROCESS_EVENTS = [
  'exit',
  'beforeExit',
  'uncaughtException',
  'unhandledRejection',
  'warning',
  'SIGINT',
  'SIGTERM',
] as const;

// Libraries add globals once, when first used, and read them for the life of
// the process: zod's and tslib's '__' names, undici's symbols, and posthog-js's
// `self` polyfill. Libraries stay loaded across files, so these are not a leak;
// new symbol keys are not checked at all.
function isLibraryGlobal(name: string): boolean {
  return name === 'self' || name.startsWith('__');
}

// style-mod (CodeMirror's style sheets) counts the class names it has made in
// this symbol, so they stay unique for the life of the process; without symbols
// it uses '__ͼ', which isLibraryGlobal already allows. Each file's fresh copy
// moves the count on.
const LIBRARY_COUNTERS: ReadonlySet<PropertyKey> = new Set([Symbol.for('ͼ')]);

// Tests override these with Object.defineProperty to exercise another
// platform; a value left behind changes what the next file runs or skips.
const PROCESS_PROPERTIES = ['platform', 'arch'] as const;

type Listener = (...args: unknown[]) => void;

export function guardFileState({ afterAll, vi }: VitestHandles): void {
  const env = { ...process.env };
  const cwd = process.cwd();
  const globals = new Map<PropertyKey, PropertyDescriptor | undefined>(
    Reflect.ownKeys(globalThis).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  const listeners = new Map<string, Listener[]>(PROCESS_EVENTS.map((event) => [event, processListeners(event)]));
  const processProperties = new Map(PROCESS_PROPERTIES.map((name) => [name, Object.getOwnPropertyDescriptor(process, name)]));

  afterAll(() => {
    // vi.stubEnv and vi.stubGlobal are the clean way to change these, so their
    // stubs are undone here rather than reported.
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    const leaks: string[] = [];

    if (vi.isFakeTimers()) {
      vi.useRealTimers();
      leaks.push('fake timers are still installed (call vi.useRealTimers())');
    }

    for (const name of new Set([...Object.keys(env), ...Object.keys(process.env)])) {
      if (process.env[name] === env[name]) continue;
      leaks.push(`process.env.${name} changed (use vi.stubEnv, or restore it yourself)`);
      if (env[name] === undefined) delete process.env[name];
      else process.env[name] = env[name];
    }

    if (process.cwd() !== cwd) {
      leaks.push(`the working directory moved to ${process.cwd()}`);
      process.chdir(cwd);
    }

    for (const name of Object.getOwnPropertyNames(globalThis)) {
      if (globals.has(name) || isLibraryGlobal(name)) continue;
      leaks.push(`globalThis.${name} was added (use vi.stubGlobal, or delete it yourself)`);
      Reflect.deleteProperty(globalThis, name);
    }
    for (const [key, before] of globals) {
      const now = Object.getOwnPropertyDescriptor(globalThis, key);
      if (before === undefined || now === undefined) {
        if (before !== now) {
          leaks.push(`globalThis.${String(key)} was deleted`);
          if (before) Object.defineProperty(globalThis, key, before);
        }
        continue;
      }
      if ('value' in before && !Object.is(now.value, before.value) && !LIBRARY_COUNTERS.has(key)) {
        leaks.push(`globalThis.${String(key)} was replaced (use vi.stubGlobal, or restore it yourself)`);
        Object.defineProperty(globalThis, key, before);
      }
    }

    for (const [name, before] of processProperties) {
      const now = Object.getOwnPropertyDescriptor(process, name);
      if (Object.is(now?.value, before?.value) && Object.is(now?.get, before?.get)) continue;
      leaks.push(`process.${name} changed (restore its descriptor in afterEach)`);
      if (before) Object.defineProperty(process, name, before);
      else Reflect.deleteProperty(process, name);
    }

    // Product modules register process-lifetime hooks such as
    // process.once('exit') when first used. Each file gets fresh module
    // instances, so the hooks of this file's instances are removed, not reported.
    for (const [event, before] of listeners) {
      for (const listener of processListeners(event)) {
        if (!before.includes(listener)) process.removeListener(event, listener);
      }
    }

    if (leaks.length > 0) {
      throw new Error(
        `This test file left shared state behind, and the next file in this worker would have inherited it:\n` +
          leaks.map((leak) => `  - ${leak}`).join('\n') +
          `\nThe state is now restored. Restore it in the file's own afterEach or afterAll (AGENTS.md, Unit test cleanup).`,
      );
    }
  });
}

function processListeners(event: string): Listener[] {
  // SAFETY: EventEmitter types listeners() as Function[]; every entry is a
  // listener registered with process.on(), which only accepts functions.
  return EventEmitter.prototype.listeners.call(process, event) as Listener[];
}
