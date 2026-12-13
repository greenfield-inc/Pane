import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as homePlace from './homePlace';

const ROW = 80;
const HEIGHT = 400;
const rows = (name: string, count: number) => Array.from({ length: count }, (_, index) => `${name}${index}`);
const all = rows('s', 20);

type Args = { list: string | undefined; keys: readonly string[]; inView: boolean };
type HomePlaceHook = (ref: { current: unknown }, args: Args) => {
  start: { initialScrollIndex?: { index: number; viewOffset: number }; initialScrollOffset?: number };
  onScroll(offset: number): void;
};

/** The hook as the app ships it: through Expo's Babel preset, React Compiler included. The plain source hides what the compiler remembers. */
const compiled = (() => {
  const fromExpo = createRequire(createRequire(import.meta.url).resolve('expo/package.json'));
  const babel = fromExpo('@babel/core') as { transformSync(code: string, options: object): { code: string } };
  const filename = fileURLToPath(new URL('./useHomePlace.ts', import.meta.url));
  return babel.transformSync(readFileSync(filename, 'utf8'), {
    filename, babelrc: false, configFile: false,
    presets: [fromExpo.resolve('babel-preset-expo')],
    caller: { name: 'metro', bundler: 'metro', platform: 'ios', supportsReactCompiler: true },
  }).code;
})();

/** One mounted component: what React and the compiler keep for it between draws. */
class Mounted {
  private readonly slots: unknown[] = [];
  private readonly cleanups = new Map<number, () => void>();
  private effects: (() => void)[] = [];
  private next = 0;

  slot<T>(make: () => T): T {
    const index = this.next++;
    if (!(index in this.slots)) this.slots[index] = make();
    return this.slots[index] as T;
  }
  effect(run: () => (() => void) | undefined, deps: readonly unknown[]) {
    const index = this.next;
    const kept = this.slot<{ deps?: readonly unknown[] }>(() => ({}));
    if (kept.deps?.every((dep, at) => Object.is(dep, deps[at]))) return;
    kept.deps = deps;
    this.effects.push(() => {
      this.cleanups.get(index)?.();
      this.cleanups.set(index, run() ?? (() => undefined));
    });
  }
  draw<T>(run: () => T): T {
    drawing = this;
    this.next = 0;
    this.effects = [];
    const result = run();
    this.effects.forEach(effect => effect());
    return result;
  }
  unmount() {
    this.cleanups.forEach(cleanup => cleanup());
  }
}
let drawing: Mounted;

/** As much of React as the hook uses: refs, effects and the compiler's memory. */
const modules: Record<string, unknown> = {
  react: {
    useRef: (initial: unknown) => drawing.slot(() => ({ current: initial })),
    useEffect: (run: () => (() => void) | undefined, deps: readonly unknown[]) => drawing.effect(run, deps),
  },
  'react/compiler-runtime': { c: (size: number) => drawing.slot(() => new Array<unknown>(size).fill(Symbol.for('react.memo_cache_sentinel'))) },
  './homePlace': homePlace,
};

/** A fresh copy of the hook, with no places saved. */
function loadHook(): HomePlaceHook {
  const exports: Record<string, unknown> = {};
  const require = (name: string) => {
    if (name in modules) return modules[name];
    throw new Error(`useHomePlace now needs ${name}: add it here.`);
  };
  new Function('require', 'exports', compiled)(require, exports);
  return exports.useHomePlace as HomePlaceHook;
}

describe('Home’s list, compiled as the app ships it', () => {
  let hook: HomePlaceHook;
  beforeEach(() => {
    vi.useFakeTimers();
    hook = loadHook();
  });
  afterEach(() => vi.useRealTimers());

  /** Home with its list: 400 high, rows of 80, scrolled natively no further than its end. */
  function home(first: readonly string[], options: Partial<Args> = {}) {
    const mounted = new Mounted();
    let keys = first;
    let api: ReturnType<HomePlaceHook>;
    const jumps: number[] = [];
    const end = () => Math.max(0, keys.length * ROW - HEIGHT);
    const list = {
      offset: 0,
      scroll: (offset: number) => { list.offset = Math.min(end(), offset); api.onScroll(list.offset); },
      jumps,
      draw: (nextKeys: readonly string[], more: Partial<Args> = {}) => {
        keys = nextKeys;
        api = mounted.draw(() => hook(ref, { list: 'all:all', keys, inView: true, ...options, ...more }));
      },
      /** The list itself mounts: it starts where Home says. */
      mount: () => {
        const at = api.start.initialScrollIndex;
        list.scroll(at ? at.index * ROW - at.viewOffset : api.start.initialScrollOffset ?? 0);
      },
      unmount: () => mounted.unmount(),
    };
    const ref = {
      current: {
        getState: () => ({ scrollLength: HEIGHT, contentLength: keys.length * ROW, positionAtIndex: (index: number) => (index < keys.length ? index * ROW : undefined) }),
        scrollToIndex: ({ index, viewOffset }: { index: number; viewOffset: number }) => {
          list.scroll(index * ROW - viewOffset);
          jumps.push(list.offset);
        },
      },
    };
    list.draw(first);
    list.mount();
    return list;
  }
  /** Home left at `offset` for a Session on another machine, and mounted again with `keys`. */
  const homeAgain = (offset: number, keys: readonly string[] = all) => {
    const before = home(all);
    before.scroll(offset);
    before.unmount();
    return home(keys);
  };

  it('starts where it was left, and holds it as rows arrive', () => {
    const again = homeAgain(640);
    expect(again.offset).toBe(640);
    again.draw(['new', ...all]);
    expect(again.offset).toBe(720);
  });

  it('gets back to its place from a list too short to reach it', () => {
    const again = homeAgain(1000, all.slice(5, 14));
    expect(again.offset).toBeLessThan(1000);
    again.draw(all);
    expect(again.offset).toBe(1000);
  });

  it('stops holding on a scroll it didn’t start, with no drag', () => {
    const again = homeAgain(640);
    again.scroll(0);
    again.draw(['new', ...all]);
    expect(again.jumps).toEqual([]);
    expect(again.offset).toBe(0);
  });

  it('saves those scrolls too', () => {
    const again = homeAgain(640);
    again.scroll(240);
    again.unmount();
    expect(home(all).offset).toBe(240);
  });

  it('stops holding once it has been in view for a moment, not while a Session covers it', () => {
    const before = home(all);
    before.scroll(640);
    before.unmount();
    const again = home(all, { inView: false });
    vi.advanceTimersByTime(60_000);
    again.draw(['a', ...all]);
    expect(again.offset).toBe(720);
    again.draw(['a', ...all], { inView: true });
    vi.advanceTimersByTime(10_001);
    again.draw(['b', 'a', ...all], { inView: true });
    expect(again.jumps).toEqual([720]);
  });

  it('starts where it was left when the same Home draws its list again, back from the rail', () => {
    const only = home(all);
    only.scroll(640);
    only.draw(all);
    only.mount();
    expect(only.offset).toBe(640);
  });

  it('starts a filter at its top when none of its old rows is listed', () => {
    const working = home(all, { list: 'all:working' });
    working.scroll(640);
    working.unmount();
    expect(home(rows('other', 20), { list: 'all:working' }).offset).toBe(0);
  });
});
