import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { drawTouchable } from '@/testing/touch';

const page = vi.hoisted(() => ({ props: {} as { textZoom?: number } }));
vi.mock('react-native', () => ({ StyleSheet: { create: <T>(styles: T) => styles }, View: ({ children }: { children: ReactNode }) => children }));
vi.mock('react-native-webview', () => ({ WebView: (props: typeof page.props) => { page.props = props; return null; } }));
vi.mock('@/theme', () => ({ useTheme: () => ({ terminal: {} }) }));

const { TerminalWebView } = await import('./TerminalWebView');

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('keeps the terminal’s letters at their own size when the phone’s text is larger', () => {
  drawTouchable(createElement(TerminalWebView, { ref: { current: null }, onMessage: () => undefined, onProcessGone: () => undefined, screenText: '' }));
  // Android multiplies a page's text by the phone's text size unless the page names its own zoom.
  expect(page.props.textZoom).toBe(100);
});
