import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import type { ReactElement } from 'react';
import { vi } from 'vitest';

type Handle = object;
/** React's record of a view: its props, and what is drawn in it. */
export interface DrawnView { memoizedProps?: Record<string, unknown> | null; child?: DrawnView | null; sibling?: DrawnView | null; alternate?: DrawnView | null }
/** What a view's native side answers: its place and size, as `measure` gives them. */
type Measure = (done: (x: number, y: number, width: number, height: number, pageX: number, pageY: number) => void) => void;

const require = createRequire(import.meta.url);
export const fromNative = createRequire(require.resolve('react-native/package.json'));

/** Runs one of React Native's own files, with the modules it asks for. */
export function loadNative(file: string, code: string, modules: Record<string, unknown>): Record<string, unknown> {
  const module = { exports: {} as Record<string, unknown> };
  new Function('require', 'module', 'exports', code)((name: string) => {
    if (name in modules) return modules[name];
    if (name.startsWith('@babel/runtime')) return fromNative(name);
    throw new Error(`${file} now needs ${name}: add it here.`);
  }, module, module.exports);
  return module.exports;
}

/**
 * React Native's own renderer (Fabric) with only the phone's side of it faked, for a test of what
 * really happens to a touch or a measurement. Views are the host component 'RCTView'.
 */
export function loadFabric({ measure }: { measure(view: DrawnView): Measure }) {
  const handles = new Map<string, Handle>();
  let send: (handle: Handle, type: string, event: object) => void = () => undefined;
  vi.stubGlobal('__DEV__', true);
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, 16));
  vi.stubGlobal('cancelAnimationFrame', (frame: ReturnType<typeof setTimeout>) => clearTimeout(frame));
  vi.stubGlobal('nativeFabricUIManager', {
    unstable_DiscreteEventPriority: 2, unstable_ContinuousEventPriority: 8, unstable_DefaultEventPriority: 32, unstable_IdleEventPriority: 268435456,
    unstable_getCurrentEventPriority: () => 32,
    registerEventHandler: (handler: typeof send) => { send = handler; },
    createNode: (_tag: number, _name: string, _root: number, props: { testID?: string } | null, handle: Handle) => {
      if (props?.testID) handles.set(props.testID, handle);
      return {};
    },
    cloneNode: () => ({}), cloneNodeWithNewChildren: () => ({}), cloneNodeWithNewProps: () => ({}), cloneNodeWithNewChildrenAndProps: () => ({}),
    createChildSet: () => [], appendChild: () => undefined, appendChildToSet: () => undefined, completeRoot: () => undefined, setIsJSResponder: () => undefined,
  });
  const direct = (name: string) => ({ registrationName: `on${name}` });
  const bubbling = (name: string) => ({ phasedRegistrationNames: { bubbled: `on${name}`, captured: `on${name}Capture` } });
  const payload = (attributes: object) => attributes;
  const fabric = loadNative('The renderer', readFileSync(fromNative.resolve('react-native/Libraries/Renderer/implementations/ReactFabric-dev.js'), 'utf8'), {
    'react-native/Libraries/ReactPrivate/ReactNativePrivateInitializeCore': {},
    'react-native/Libraries/ReactPrivate/ReactNativePrivateInterface': {
      ReactNativeViewConfigRegistry: {
        customBubblingEventTypes: { topTouchStart: bubbling('TouchStart'), topTouchMove: bubbling('TouchMove'), topTouchEnd: bubbling('TouchEnd'), topTouchCancel: bubbling('TouchCancel') },
        customDirectEventTypes: { topLayout: direct('Layout') },
        get: (name: string) => ({ uiViewClassName: name, validAttributes: { testID: true } }),
      },
      RawEventEmitter: { emit: () => undefined },
      deepFreezeAndThrowOnMutationInDev: payload, createAttributePayload: payload, diffAttributePayloads: payload,
      createPublicInstance: (_tag: number, _config: object, view: DrawnView) => ({ measure: (done: Parameters<Measure>[0]) => measure(view)(done) }),
      createPublicRootInstance: () => ({}),
      ReactFiberErrorDialog: { showErrorDialog: () => true },
    },
    react: require('react'),
    scheduler: fromNative('scheduler'),
  });
  return {
    // SAFETY: React Native's renderer, loaded above from its own file.
    render: (fabric as unknown as { render(element: ReactElement | null, root: number, onDone: null, concurrent: boolean): void }).render,
    /** An event from the phone, at the view with this testID. */
    send: (testID: string, type: string, event: object) => send(handles.get(testID)!, type, event),
  };
}
