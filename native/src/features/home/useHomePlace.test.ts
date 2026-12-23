import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as homePlace from './homePlace';

const ROW = 80;
const HEIGHT = 400;
const rows = (name: string, count: number) => Array.from({ length: count }, (_, index) => `${name}${index}`);
const all = rows('s', 20);

type Args = { list: string | undefined; keys: readonly string[]; inView: boolean; steppedBack: boolean };
type HomePlaceHook = (ref: { current: unknown }, args: Args) => {
  start: { initialScrollIndex?: { index: number; viewOffset: number }; initialScrollOffset?: number };
  staysInPlace(key: string): boolean;
  onScroll(offset: number): void;
  onScrollBeginDrag(): void;
  onScrollToTop(): void;
  onContentSizeChange(height: number): void;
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
  effect(run: () => (() => void) | void, deps?: readonly unknown[]) {
    const index = this.next;
    const kept = this.slot<{ deps?: readonly unknown[] }>(() => ({}));
    if (deps && kept.deps?.every((dep, at) => Object.is(dep, deps[at]))) return;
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
    useEffect: (run: () => (() => void) | void, deps?: readonly unknown[]) => drawing.effect(run, deps),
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

  /**
   * Home with its list: 400 high, rows of 80. As on a phone, the list counts new rows at once but
   * grows on screen later (`grow`), a scroll stops at the end it has on screen, and where it went is
   * reported later too (`report`). `settle` does both and lets the moment after them pass.
   */
  function home(first: readonly string[], options: Partial<Args> = {}) {
    const mounted = new Mounted();
    let keys = first;
    let api: ReturnType<HomePlaceHook>;
    let height = first.length * ROW;
    let reports: number[] = [];
    const go = (offset: number) => {
      list.offset = Math.min(Math.max(0, height - HEIGHT), Math.max(0, offset));
      reports.push(list.offset);
    };
    const list = {
      offset: 0,
      /** The rows the list may go by to keep its place, as of the last draw. */
      stayed: [] as string[],
      report: () => { reports.splice(0).forEach(offset => api.onScroll(offset)); },
      grow: () => {
        height = keys.length * ROW;
        api.onContentSizeChange(height);
      },
      settle: () => {
        list.report();
        list.grow();
        list.report();
        vi.advanceTimersByTime(600);
      },
      /** A scroll by the person, with no drag: a controller, a mouse or a screen reader. */
      scroll: (offset: number) => { go(offset); list.report(); },
      tapStatusBar: () => { list.scroll(0); api.onScrollToTop(); },
      drag: (offset: number) => { api.onScrollBeginDrag(); list.scroll(offset); },
      draw: (nextKeys: readonly string[], more: Partial<Args> = {}) => {
        keys = nextKeys;
        api = mounted.draw(() => {
          const drawn = hook(ref, { list: 'all:all', keys, inView: true, steppedBack: false, ...options, ...more });
          // The list asks as it moves its rows, before the hook's effects.
          list.stayed = keys.filter(key => drawn.staysInPlace(key));
          return drawn;
        });
      },
      /** Rows arrive, and the list settles. */
      arrive: (nextKeys: readonly string[], more: Partial<Args> = {}) => { list.draw(nextKeys, more); list.settle(); },
      /** The list itself mounts: it starts where Home says. */
      mount: () => {
        height = keys.length * ROW;
        const at = api.start.initialScrollIndex;
        go(at ? at.index * ROW - at.viewOffset : api.start.initialScrollOffset ?? 0);
      },
      unmount: () => mounted.unmount(),
    };
    const ref = {
      current: {
        getState: () => ({ scroll: list.offset, start: Math.floor(list.offset / ROW), end: Math.ceil((list.offset + HEIGHT) / ROW) - 1, positionByKey: (key: string) => keys.indexOf(key) * ROW, scrollLength: HEIGHT, contentLength: keys.length * ROW, positionAtIndex: (index: number) => (index < keys.length ? index * ROW : undefined) }),
        scrollToIndex: ({ index, viewOffset }: { index: number; viewOffset: number }) => go(index * ROW - viewOffset),
      },
    };
    list.draw(first);
    list.mount();
    return list;
  }
  /** Home left at `offset` for a Session on another machine, and mounted again with `keys`. */
  const homeAgain = (offset: number, keys: readonly string[] = all, options: Partial<Args> = {}) => {
    const before = home(all);
    before.settle();
    before.drag(offset);
    before.unmount();
    return home(keys, options);
  };

  it('starts where it was left, and holds it as rows arrive', () => {
    const again = homeAgain(640);
    again.settle();
    expect(again.offset).toBe(640);
    again.arrive(['new', ...all]);
    expect(again.offset).toBe(720);
  });

  it('jumps again once the list has grown, when the first jump stopped at its old end', () => {
    const again = homeAgain(1000, all.filter((_, index) => index % 2 === 1));
    again.settle();
    again.draw(all);
    again.report();
    expect(again.offset).toBe(400);
    again.settle();
    expect(again.offset).toBe(1000);
    again.unmount();
    const next = home(all);
    expect(next.offset).toBe(1000);
  });

  it('jumps again when rows arrive before the list first reports its height', () => {
    const again = homeAgain(1000, all.filter((_, index) => index % 2 === 1));
    again.draw(all);
    again.report();
    expect(again.offset).toBe(400);
    again.settle();
    expect(again.offset).toBe(1000);
  });

  it('doesn’t go by the last filter’s height, which is another list’s', () => {
    const waiting = home(all, { list: 'all:waiting' });
    waiting.settle();
    waiting.drag(1000);
    waiting.unmount();

    const long = rows('long', 60);
    const again = home(long);
    again.settle();
    const half = all.filter((_, index) => index % 2 === 1);
    again.draw(half, { list: 'all:waiting' });
    again.mount();
    again.draw(all, { list: 'all:waiting' });
    again.report();
    expect(again.offset).toBe(400);
    again.settle();
    expect(again.offset).toBe(1000);
  });

  it('doesn’t take its own late report for the person’s scroll when rows change again before it', () => {
    const again = homeAgain(640);
    again.draw(['a', ...all]);
    again.draw(['b', 'a', ...all]);
    again.settle();
    expect(again.offset).toBe(800);
    again.arrive(['c', 'b', 'a', ...all]);
    expect(again.offset).toBe(880);
  });

  it('gets back to its place from a list too short to show any of it', () => {
    const again = homeAgain(1000, all.slice(0, 3));
    again.settle();
    expect(again.offset).toBe(0);
    again.arrive(all);
    expect(again.offset).toBe(1000);
  });

  it('stops holding on a scroll it didn’t start, with no drag, and saves it', () => {
    const again = homeAgain(640);
    again.settle();
    again.scroll(240);
    again.arrive(['new', ...all]);
    expect(again.offset).toBe(240);
    again.unmount();
    expect(home(['new', ...all]).offset).toBe(240);
  });

  it('keeps such a scroll made while the list still settles', () => {
    const again = homeAgain(640);
    again.scroll(240);
    again.settle();
    expect(again.offset).toBe(240);
    again.arrive(['new', ...all]);
    expect(again.offset).toBe(240);
  });

  it('stops holding on a drag at once, even while the list settles', () => {
    const again = homeAgain(640);
    again.draw(['new', ...all]);
    again.drag(80);
    again.arrive(['newer', 'new', ...all]);
    expect(again.offset).toBe(80);
  });

  it('holds through the list’s own corrections while Home is stepped back behind a sheet', () => {
    const again = homeAgain(640);
    again.settle();
    again.arrive(['a', ...all], { steppedBack: true });
    expect(again.offset).toBe(720);
    // Its new row measured short, and the list moves to make up for it, long after it settled.
    again.scroll(700);
    vi.advanceTimersByTime(600);
    again.draw(['a', ...all]);
    again.settle();
    expect(again.offset).toBe(720);
    again.arrive(['b', 'a', ...all]);
    expect(again.offset).toBe(800);
  });

  it('doesn’t take a correction for the person’s scroll when the list settles behind the sheet', () => {
    const again = homeAgain(640);
    again.settle();
    again.draw(['a', ...all], { steppedBack: true });
    again.report();
    again.scroll(700);
    again.settle();
    again.draw(['a', ...all]);
    again.settle();
    expect(again.offset).toBe(720);
  });

  it('stops holding on a drag while Home comes forward', () => {
    const again = homeAgain(640);
    again.settle();
    again.draw(all, { steppedBack: true });
    again.drag(240);
    again.draw(all);
    again.settle();
    expect(again.offset).toBe(240);
    again.arrive(['a', ...all]);
    expect(again.offset).toBe(240);
  });

  it('stays at the top after a tap on the status bar, even while the list settles', () => {
    const again = homeAgain(640);
    again.arrive(['new', ...all]);
    again.draw(['newer', 'new', ...all]);
    again.tapStatusBar();
    again.arrive(['newest', 'newer', 'new', ...all]);
    expect(again.offset).toBe(0);
    again.unmount();
    expect(home(all).offset).toBe(0);
  });

  it('stops holding once it has been in view for a moment, not while a Session covers it', () => {
    const again = homeAgain(640, all, { inView: false });
    vi.advanceTimersByTime(60_000);
    again.arrive(['a', ...all]);
    expect(again.offset).toBe(720);
    again.draw(['a', ...all], { inView: true });
    vi.advanceTimersByTime(10_001);
    again.arrive(['b', 'a', ...all], { inView: true });
    expect(again.offset).toBe(720);
  });

  it('starts where it was left when the same Home draws its list again, back from the rail', () => {
    const only = home(all);
    only.settle();
    only.drag(640);
    only.draw(all);
    only.mount();
    expect(only.offset).toBe(640);
  });

  it('starts a filter at its top when none of its old rows is listed', () => {
    const working = home(all, { list: 'all:working' });
    working.settle();
    working.drag(640);
    working.unmount();
    expect(home(rows('other', 20), { list: 'all:working' }).offset).toBe(0);
  });

  it('lets the list keep its place by the rows that stayed, once scrolled', () => {
    const only = home(all);
    only.settle();
    only.arrive(['a', ...all]);
    expect(only.stayed).toEqual([]);
    only.drag(640);
    only.arrive(['b', 'a', ...all]);
    expect(only.stayed).toEqual(['a', ...all]);
    only.arrive(['s9', 'b', 'a', ...all.filter(key => key !== 's9')]);
    expect(only.stayed).toEqual(['b', 'a', ...all.filter(key => key !== 's9')]);
  });

  it('doesn’t while it holds a place itself, which would move the list twice', () => {
    const again = homeAgain(640);
    again.settle();
    again.arrive(['a', ...all]);
    expect(again.stayed).toEqual([]);
    again.drag(240);
    again.arrive(['b', 'a', ...all]);
    expect(again.stayed).toEqual(['a', ...all]);
  });

  it('doesn’t between lists: another filter, a search, or the list after it', () => {
    const only = home(all);
    only.settle();
    only.drag(640);
    only.arrive(all, { list: undefined });
    expect(only.stayed).toEqual([]);
    only.arrive(['a', ...all], { list: undefined });
    expect(only.stayed).toEqual([]);
    only.arrive(all);
    expect(only.stayed).toEqual([]);
    only.arrive(all, { list: 'all:working' });
    expect(only.stayed).toEqual([]);
  });

  it('comes back to a place a few points down, and holds it as rows arrive', () => {
    for (const offset of [2, 20, 39]) {
      const again = homeAgain(offset);
      again.settle();
      expect(again.offset).toBe(offset);
      again.arrive(['a', ...all]);
      expect(again.offset).toBe(ROW + offset);
      again.unmount();
    }
  });

  it('comes back to the new row that showed a few points down, which no scroll reported', () => {
    const only = home(all);
    only.settle();
    only.scroll(20);
    only.arrive(['a', ...all]);
    expect([only.stayed, only.offset]).toEqual([[], 20]);
    only.unmount();
    expect(home(['a', ...all]).offset).toBe(20);
  });

  it('keeps its place when it empties and fills again', () => {
    const only = home(all);
    only.settle();
    only.drag(640);
    only.arrive([]);
    // The empty list is a new one, at its top.
    only.scroll(0);
    only.draw(all);
    only.mount();
    expect(only.offset).toBe(640);
  });
});
