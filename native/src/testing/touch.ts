import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { createElement, useState, type ReactElement } from 'react';
import { vi } from 'vitest';

type Handle = object;
export type Touch = { x: number; y: number };
interface Renderer { render(element: ReactElement | null, root: number, onDone: null, concurrent: boolean): void }
interface PressabilityClass { new (config: object): { configure(config: object): void; getEventHandlers(): object; reset(): void } }

const fromNative = createRequire(createRequire(import.meta.url).resolve('react-native/package.json'));
const native = { handles: new Map<string, object>(), send: (_handle: object, _type: string, _event: object): void => undefined };

interface Node { handle: Handle }
interface Named { testID?: string }
/** Keeps which view has each test ID, also when a redraw gives a view another one. */
function named(node: Node, props: Named | null): Node {
  if (!props?.testID) return node;
  for (const [testID, handle] of native.handles) if (handle === node.handle) native.handles.delete(testID);
  native.handles.set(props.testID, node.handle);
  return node;
}

/** React Native's own renderer and press handling, with only the phone's side of them faked. */
const { renderer, Pressability } = (() => {
  vi.stubGlobal('__DEV__', true);
  vi.stubGlobal('nativeFabricUIManager', {
    unstable_DiscreteEventPriority: 2, unstable_ContinuousEventPriority: 8, unstable_DefaultEventPriority: 32, unstable_IdleEventPriority: 268435456,
    unstable_getCurrentEventPriority: () => 32,
    registerEventHandler: (send: typeof native.send) => { native.send = send; },
    createNode: (_tag: number, _name: string, _root: number, props: Named | null, handle: Handle) => named({ handle }, props),
    cloneNode: (node: Node) => node, cloneNodeWithNewChildren: (node: Node) => node, cloneNodeWithNewProps: named, cloneNodeWithNewChildrenAndProps: (node: Node, ...rest: unknown[]) => named(node, rest.at(-1) as Named | null),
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
        customBubblingEventTypes: { topTouchStart: bubbling('TouchStart'), topTouchMove: bubbling('TouchMove'), topTouchEnd: bubbling('TouchEnd'), topTouchCancel: bubbling('TouchCancel'), topClick: bubbling('Click') },
        customDirectEventTypes: { topLayout: direct('Layout') },
        get: (name: string) => ({ uiViewClassName: name, validAttributes: { testID: true } }),
      },
      RawEventEmitter: { emit: () => undefined },
      deepFreezeAndThrowOnMutationInDev: payload,
      createAttributePayload: payload, diffAttributePayloads: (_before: object, after: object) => after,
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

/** Stands in for React Native's Pressable: its real press handling on a plain view. */
export function Pressable({ testID, children, onPress, onPressIn, onPressOut, onLongPress, disabled }: {
  testID?: string; children?: React.ReactNode; onPress?: () => void; onPressIn?: (event: object) => void; onPressOut?: (event: object) => void; onLongPress?: () => void; disabled?: boolean;
}): ReactElement {
  const config = { onPress, onPressIn, onPressOut, onLongPress, disabled };
  const [press] = useState(() => new Pressability(config));
  press.configure(config);
  return createElement('RCTView', { testID, ...press.getEventHandlers() }, children);
}

let root = 1;
/** Draws a tree with fake timers on, and lets its effects run. */
export function drawTouchable(element: ReactElement): void {
  native.handles.clear();
  root += 10;
  renderer.render(element, root, null, false);
  vi.advanceTimersByTime(1_000);
}

export const drawn = (testID: string): boolean => native.handles.has(testID);

/** One touch event on what has this test ID. */
export function touch(testID: string, type: 'topTouchStart' | 'topTouchMove' | 'topTouchEnd', { x, y }: Touch): void {
  const handle = native.handles.get(testID);
  if (!handle) throw new Error(`${testID} isn't drawn`);
  const at = { identifier: 0, target: handle, pageX: x, pageY: y, locationX: x, locationY: y, timestamp: Date.now() };
  native.send(handle, type, { ...at, touches: type === 'topTouchEnd' ? [] : [at], changedTouches: [at] });
}

/** One finger down at the first point, through the others, and up at the last. */
export function finger(testID: string, ...points: Touch[]): void {
  touch(testID, 'topTouchStart', points[0]);
  vi.advanceTimersByTime(60);
  for (const point of points.slice(1)) {
    touch(testID, 'topTouchMove', point);
    vi.advanceTimersByTime(16);
  }
  touch(testID, 'topTouchEnd', points.at(-1)!);
  vi.advanceTimersByTime(200);
}

/** Sideways drags on it, longer than a slip: there, back, and out and back again. */
export function dragSideways(testID: string): void {
  finger(testID, { x: 100, y: 40 }, { x: 108, y: 40 }, { x: 140, y: 42 }, { x: 180, y: 44 });
  finger(testID, { x: 180, y: 40 }, { x: 140, y: 42 }, { x: 100, y: 44 });
  finger(testID, { x: 100, y: 40 }, { x: 160, y: 40 }, { x: 100, y: 40 });
  vi.advanceTimersByTime(1_000);
}

export const tap = (testID: string) => finger(testID, { x: 100, y: 40 });

/** A tap whose finger slips a few points. */
export const slippedTap = (testID: string) => finger(testID, { x: 100, y: 40 }, { x: 108, y: 42 });

/** What VoiceOver or TalkBack does on a double tap: a click on the button itself, with no finger on it. */
export function activate(testID: string): void {
  const handle = native.handles.get(testID);
  if (!handle) throw new Error(`${testID} isn't drawn`);
  native.send(handle, 'topClick', { target: handle });
}
