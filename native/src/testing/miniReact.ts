// Types only: tests put this file in place of `react`.
import type { ReactElement, ReactNode } from 'react';

/**
 * Runs real hooks in a test without a renderer: `vi.mock('react')` with `hooks` gives just enough of
 * React to hold one component's state, run its effects after each render and render again when state changes.
 */
export interface Box {
  id: string;
  slots: unknown[];
  at: number;
  dirty: boolean;
  effects: { run: () => void | (() => void); deps: readonly unknown[] | undefined; slot: number }[];
}
let current: Box | null = null;
let boxes = 0;
const box = (): Box => {
  if (!current) throw new Error('a hook ran outside a render');
  return current;
};
const slot = <T>(create: () => T): { value: T; index: number; owner: Box } => {
  const owner = box();
  const index = owner.at++;
  if (index >= owner.slots.length) owner.slots.push(create());
  // SAFETY: a slot always holds what the same hook call put there.
  return { value: owner.slots[index] as T, index, owner };
};
const changed = (before: readonly unknown[] | undefined, after: readonly unknown[] | undefined) =>
  !before || !after || before.length !== after.length || before.some((value, index) => !Object.is(value, after[index]));
export const miniReact = {
  create: (): Box => ({ id: `box-${++boxes}`, slots: [], at: 0, dirty: true, effects: [] }),
  render<T>(target: Box, hook: () => T): T {
    current = target;
    target.at = 0;
    target.dirty = false;
    target.effects = [];
    try {
      const result = hook();
      const pending = target.effects;
      for (const effect of pending) {
        // SAFETY: an effect's slot holds its own record.
        const kept = target.slots[effect.slot] as { deps: readonly unknown[] | undefined; cleanup?: void | (() => void); ran: boolean };
        if (kept.ran && !changed(kept.deps, effect.deps)) continue;
        kept.cleanup?.();
        kept.deps = effect.deps;
        kept.ran = true;
        kept.cleanup = effect.run();
      }
      return result;
    } finally {
      current = null;
    }
  },
  unmount(target: Box) {
    for (const kept of target.slots) {
      if (kept && typeof kept === 'object' && 'cleanup' in kept && typeof kept.cleanup === 'function') kept.cleanup();
    }
  },
  hooks: {
    useState<T>(initial: T | (() => T)) {
      // SAFETY: the initial value is a function only in its lazy form.
      const { value, index, owner } = slot<T>(() => (typeof initial === 'function' ? (initial as () => T)() : initial));
      const set = (next: T | ((before: T) => T)) => {
        // SAFETY: the same slot, read back as its own type.
        const before = owner.slots[index] as T;
        // SAFETY: an updater is a function of the value before.
        const after = typeof next === 'function' ? (next as (before: T) => T)(before) : next;
        if (Object.is(before, after)) return;
        owner.slots[index] = after;
        owner.dirty = true;
      };
      return [value, set] as const;
    },
    useRef: <T>(initial: T) => slot(() => ({ current: initial })).value,
    createContext: <T>(value: T) => ({ value }),
    /** A provider isn't rendered: a test puts its value on the context itself. */
    use: <T>(context: { value: T }) => context.value,
    useSyncExternalStore: <T>(_subscribe: unknown, read: () => T) => read(),
    useId: () => slot(() => box().id).value,
    useEffect(run: () => void | (() => void), deps?: readonly unknown[]) {
      const { index, owner } = slot(() => ({ deps: undefined, ran: false }));
      owner.effects.push({ run, deps, slot: index });
    },
    useCallback: <T>(callback: T) => callback,
    useLayoutEffect: (run: () => void | (() => void), deps?: readonly unknown[]) => miniReact.hooks.useEffect(run, deps),
    useImperativeHandle: () => undefined,
    useEffectEvent<A extends unknown[], R>(handler: (...args: A) => R) {
      const kept = slot(() => ({ handler })).value;
      kept.handler = handler;
      return (...args: A) => kept.handler(...args);
    },
  },
};

/** A native element (a mocked "View", "Pressable"…) of a drawn component, with its props to read or press. */
export type Drawn = ReactElement<Record<string, unknown>>;

const isElement = (node: ReactNode): node is ReactElement<Record<string, unknown>> => typeof node === 'object' && node !== null && 'type' in node && 'props' in node;

/** Draws `node` once, running each component's hooks, and lists every native element in it. */
export function draw(node: ReactNode): Drawn[] {
  if (Array.isArray(node)) return node.flatMap(draw);
  if (!isElement(node)) return [];
  const { type, props } = node;
  // SAFETY: the mocked primitives are strings, so any function here is a component of the app's.
  if (typeof type === 'function') return draw(miniReact.render(miniReact.create(), () => (type as (props: unknown) => ReactNode)(props)));
  // SAFETY: what an element holds as children is a node.
  return [node, ...draw(props.children as ReactNode)];
}

/** The words in what was drawn, in order. */
export function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  // SAFETY: as above.
  return isElement(node) ? textOf(node.props.children as ReactNode) : '';
}
