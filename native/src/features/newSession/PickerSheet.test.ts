import { createElement, useImperativeHandle, type ReactNode, type Ref } from 'react';
import type { LayoutChangeEvent, ViewProps } from 'react-native';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { DrawnView } from '@/testing/fabric';

import type { PickerSheetProps } from './PickerSheet';

const ROW = 100;
/** The field, its label above it and its note below it: the part under the list. */
const BELOW = 400;
const FIELD = { top: 120, height: 80 };

type Box = (x: number, y: number, width: number, height: number, pageX: number, pageY: number) => void;
/** The list's window on the phone, what it was scrolled to, and what the phone tells the sheet. */
const phone = vi.hoisted(() => ({
  window: 600, scrolledTo: [] as number[], listLaidOut: undefined as ViewProps['onLayout'], belowLaidOut: undefined as ViewProps['onLayout'],
  focused: null as { measureLayout: (view: object, done: (x: number, top: number, width: number, height: number) => void) => void } | null,
  render: undefined as unknown as (element: ReactNode, root: number, onDone: null, concurrent: boolean) => void,
}));

// The real list and its sums: a stand-in once hid that its scrollToEnd can't stop short of the end.
vi.mock('@legendapp/list/react-native', async () => {
  const { loadFabric } = await import('@/testing/fabric');
  const { loadLegendList } = await import('@/testing/legendList');
  const holds = (view: DrawnView | null | undefined, testID: RegExp): boolean => !!view && (testID.test(String(view.memoizedProps?.testID)) || holds(view.child, testID) || holds(view.sibling, testID));
  const heightOf = (view: DrawnView) => [view.child, view.alternate?.child].some(child => holds(child, /-below$/)) ? BELOW : ROW;
  phone.render = loadFabric({ measure: view => done => done(0, 0, 402, heightOf(view), 0, 0) }).render as typeof phone.render;
  const ScrollView = ({ ref, children, testID, onLayout }: ViewProps & { ref?: Ref<object>; children?: ReactNode }) => {
    useImperativeHandle(ref, () => ({ measure: (done: Box) => done(0, 0, 402, phone.window, 0, 0), scrollTo: ({ y }: { y: number }) => { phone.scrolledTo.push(y); } }));
    phone.listLaidOut = onLayout ?? undefined;
    return createElement('RCTView', { testID }, children);
  };
  return { LegendList: loadLegendList(ScrollView) };
});
vi.mock('react-native', () => ({
  View: (props: ViewProps) => {
    if (props.testID?.endsWith('-below')) phone.belowLaidOut = props.onLayout ?? undefined;
    return createElement('RCTView', props);
  },
  Pressable: ({ testID }: { testID?: string }) => createElement('RCTView', { testID }),
  TextInput: Object.assign(() => null, { State: { currentlyFocusedInput: () => phone.focused } }),
  useWindowDimensions: () => ({ height: 1_600, fontScale: 3 }), StyleSheet: { create: <T>(styles: T) => styles },
}));
vi.mock('expo-haptics', () => ({}));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: {}, radius: {}, typography: {}, uiScale: 1 }) }));
vi.mock('@/ui', () => ({ Text: () => null, Icon: () => null }));
vi.mock('./NewParts', () => ({ HintedField: () => null, useLargeText: () => true, useTextSizeKey: () => 3 }));
vi.mock('../composer/ComposerSheet', () => ({ ComposerSheet: ({ children }: { children: ReactNode }) => children }));

const { PickerSheet } = await import('./PickerSheet');

// SAFETY: the list and the sheet read only the layout.
const laidOut = (height: number) => ({ nativeEvent: { layout: { x: 0, y: 0, width: 402, height } } }) as LayoutChangeEvent;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('keeps the field being typed in above the keyboard, not only the note under it', async () => {
  const options = [1, 2, 3].map(id => ({ key: String(id), title: `Command ${id}` }));
  const props: PickerSheetProps = { testID: 'sheet', title: 'Launch command', visible: true, onClose: () => undefined, options, selected: '1', onPick: () => undefined, footer: createElement('RCTView', { testID: 'field' }) };
  phone.render(createElement(PickerSheet, props), 11, null, false);
  await vi.advanceTimersByTimeAsync(500);
  phone.belowLaidOut?.(laidOut(BELOW));
  await vi.advanceTimersByTimeAsync(500);
  // The keyboard opens: the list's window gets shorter, as far as the field and its label.
  phone.focused = { measureLayout: (_view, done) => done(0, FIELD.top, 300, FIELD.height) };
  phone.window = 240;
  phone.scrolledTo.length = 0;
  phone.listLaidOut?.(laidOut(phone.window));
  await vi.advanceTimersByTimeAsync(500);
  const fieldTop = 3 * ROW + FIELD.top;
  const scrolled = phone.scrolledTo.at(-1) ?? NaN;
  expect(scrolled).toBeLessThanOrEqual(fieldTop);
  expect(scrolled + phone.window).toBe(fieldTop + FIELD.height + 12);
});
