import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { createElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ View: 'RCTView' }));

import { RowTouch } from './RowTouch';

type Handle = object;
type Touch = { x: number; y: number };
interface Renderer { render(element: ReactElement | null, root: number, onDone: null, concurrent: boolean): void }
interface PressabilityClass { new (config: object): { getEventHandlers(): object; reset(): void } }

const fromNative = createRequire(createRequire(import.meta.url).resolve('react-native/package.json'));
const native = vi.hoisted(() => ({ handles: new Map<string, object>(), send: (_handle: object, _type: string, _event: object): void => undefined }));

/** React Native's own renderer and press handling, with only the phone's side of them faked. */
const { renderer, Pressability } = (() => {
  vi.stubGlobal('__DEV__', true);
  vi.stubGlobal('nativeFabricUIManager', {
    unstable_DiscreteEventPriority: 2, unstable_ContinuousEventPriority: 8, unstable_DefaultEventPriority: 32, unstable_IdleEventPriority: 268435456,
    unstable_getCurrentEventPriority: () => 32,
    registerEventHandler: (send: typeof native.send) => { native.send = send; },
    createNode: (_tag: number, _name: string, _root: number, props: { testID?: string } | null, handle: Handle) => {
      if (props?.testID) native.handles.set(props.testID, handle);
      return {};
    },
    cloneNode: () => ({}), cloneNodeWithNewChildren: () => ({}), cloneNodeWithNewProps: () => ({}), cloneNodeWithNewChildrenAndProps: () => ({}),
    createChildSet: () => [], appendChild: () => undefined, appendChildToSet: () => undefined, completeRoot: () => undefined, setIsJSResponder: () => undefined,
  });
  const direct = (name: string) => ({ registrationName: `on${name}` });
  const bubbling = (name: string) => ({ phasedRegistrationNames: { bubbled: `on${name}`, captured: `on${name}Capture` } });
  const load = (file: string, code: string, modules: Record<string, unknown>) => {
    const module = { exports: {} as Record<string, unknown> };
    new Function('require', 'module', 'exports', code)((name: string) => {
      if (name in modules) return modules[name];
      if (name.startsWith('@babel/runtime')) return fromNative(name);
      throw new Error(`${file} now needs ${name}: add it here.`);
    }, module, module.exports);
    return module.exports;
  };
  const payload = (attributes: object) => attributes;
  const rendererFile = fromNative.resolve('react-native/Libraries/Renderer/implementations/ReactFabric-dev.js');
  const fabric = load('The renderer', readFileSync(rendererFile, 'utf8'), {
    'react-native/Libraries/ReactPrivate/ReactNativePrivateInitializeCore': {},
    'react-native/Libraries/ReactPrivate/ReactNativePrivateInterface': {
      ReactNativeViewConfigRegistry: {
        customBubblingEventTypes: { topTouchStart: bubbling('TouchStart'), topTouchMove: bubbling('TouchMove'), topTouchEnd: bubbling('TouchEnd'), topTouchCancel: bubbling('TouchCancel') },
        customDirectEventTypes: { topLayout: direct('Layout') },
        get: (name: string) => ({ uiViewClassName: name, validAttributes: { testID: true } }),
      },
      RawEventEmitter: { emit: () => undefined },
      deepFreezeAndThrowOnMutationInDev: payload,
      createAttributePayload: payload, diffAttributePayloads: payload,
      createPublicInstance: () => ({ measure: (done: (...box: number[]) => void) => done(0, 0, 390, 80, 0, 0) }),
      createPublicRootInstance: () => ({}),
      ReactFiberErrorDialog: { showErrorDialog: () => true },
    },
    react: createRequire(import.meta.url)('react'),
    scheduler: fromNative('scheduler'),
  });
  const fromExpo = createRequire(createRequire(import.meta.url).resolve('expo/package.json'));
  const babel = fromExpo('@babel/core') as { transformSync(code: string, options: object): { code: string } };
  const pressFile = fromNative.resolve('react-native/Libraries/Pressability/Pressability.js');
  const press = load('Pressability', babel.transformSync(readFileSync(pressFile, 'utf8'), {
    filename: pressFile, babelrc: false, configFile: false, presets: [fromExpo.resolve('babel-preset-expo')], caller: { name: 'metro', bundler: 'metro', platform: 'ios' },
  }).code, {
    '../../src/private/featureflags/ReactNativeFeatureFlags': { shouldPressibilityUseW3CPointerEventsForHover: () => false },
    '../Components/Sound/SoundManager': {}, '../ReactNative/UIManager': {},
    '../StyleSheet/Rect': { normalizeRect: (rect: unknown) => rect },
    '../Utilities/Platform': { OS: 'ios' }, './HoverState': { isHoverEnabled: () => false },
    './PressabilityPerformanceEventEmitter.js': { emitEvent: () => undefined },
    invariant: (ok: unknown, message: string) => { if (!ok) throw new Error(message); },
  });
  // SAFETY: React Native's renderer and class, loaded above from its own files.
  return { renderer: fabric as unknown as Renderer, Pressability: press.default as PressabilityClass };
})();

describe('a touch on a list row', () => {
  const onPress = vi.fn();
  const onLongPress = vi.fn();
  let root = 1;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    draw(row => createElement(RowTouch, null, row));
  });
  afterEach(() => vi.useRealTimers());

  const draw = (wrap: (row: ReactElement) => ReactElement) => {
    root += 10;
    renderer.render(wrap(createElement('RCTView', { testID: 'row', ...new Pressability({ onPress, onLongPress }).getEventHandlers() })), root, null, false);
    vi.runAllTimers();
  };
  const send = (type: string, { x, y }: Touch, down: boolean) => {
    const handle = native.handles.get('row')!;
    const touch = { identifier: 0, target: handle, pageX: x, pageY: y, locationX: x, locationY: y, timestamp: Date.now() };
    native.send(handle, type, { ...touch, touches: down ? [touch] : [], changedTouches: [touch] });
  };
  /** One finger down at the first point, through the others, and up at the last. */
  const finger = (...points: Touch[]) => {
    send('topTouchStart', points[0], true);
    vi.advanceTimersByTime(60);
    for (const point of points.slice(1)) {
      send('topTouchMove', point, true);
      vi.advanceTimersByTime(16);
    }
    send('topTouchEnd', points.at(-1)!, false);
    vi.advanceTimersByTime(200);
  };

  it('opens the row on a tap, at the left edge too, and when the finger slips a little', () => {
    finger({ x: 2, y: 40 });
    finger({ x: 200, y: 40 });
    finger({ x: 200, y: 40 }, { x: 208, y: 42 });
    expect(onPress).toHaveBeenCalledTimes(3);
  });

  it.each([2, 20, 100, 300])('never opens it on a sideways drag, from %i points in', x => {
    finger({ x, y: 40 }, { x: x + 8, y: 40 }, { x: x + 40, y: 42 }, { x: x + 80, y: 44 });
    finger({ x: x + 80, y: 40 }, { x: x + 40, y: 42 }, { x, y: 44 });
    // Back to where it started is still a drag.
    finger({ x, y: 40 }, { x: x + 60, y: 40 }, { x, y: 40 });
    vi.advanceTimersByTime(1_000);
    expect(onPress).not.toHaveBeenCalled();
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('would open on that drag without RowTouch: nothing else ends the press', () => {
    draw(row => row);
    finger({ x: 2, y: 40 }, { x: 80, y: 44 });
    expect(onPress).toHaveBeenCalledOnce();
  });

  it('opens its menu on a long press, and opens on a tap after a drag', () => {
    send('topTouchStart', { x: 2, y: 40 }, true);
    vi.advanceTimersByTime(700);
    send('topTouchEnd', { x: 2, y: 40 }, false);
    expect(onLongPress).toHaveBeenCalledOnce();
    expect(onPress).not.toHaveBeenCalled();
    finger({ x: 2, y: 40 }, { x: 80, y: 40 });
    finger({ x: 2, y: 40 });
    expect(onPress).toHaveBeenCalledOnce();
  });
});

describe('the rows of a list that swipes', () => {
  it.each(['panes/SwipeRow', 'home/SessionRows', 'home/BoardRows', 'home/HistoryScreen', 'allMachines/AllMachinesRows'])('%s: a row is in RowTouch, with its swipes or without', file => {
    const code = readFileSync(new URL(`../${file}.tsx`, import.meta.url), 'utf8');
    if (file === 'panes/SwipeRow') expect(code).toMatch(/<RowTouch[^]*<ReanimatedSwipeable[^]*<\/ReanimatedSwipeable>\s*<\/RowTouch>/);
    // Where a row may have no swipes, the bare one is wrapped too.
    else expect(code.match(/<RowTouch>/g)?.length).toBe(code.match(/<SwipeRow /g)?.length);
  });
});
