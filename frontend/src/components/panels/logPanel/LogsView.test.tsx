// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LogEntry } from '../../../../../shared/utils/session-log-buffer';
import { ThemeProvider } from '../../../contexts/ThemeContext';
import { LogsView } from './LogsView';

const line = (message: string): LogEntry => ({ timestamp: '2026-01-01T00:00:00Z', level: 'info', message });
let batch: (data: { sessionId: string; entries: LogEntry[]; replace?: boolean }) => void;
let single: (data: { sessionId: string; entry: LogEntry }) => void;
let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', {
    remoteDaemon: { getConnectionState: async () => ({ success: false }), onConnectionStateChanged: () => () => {} },
    setBackgroundColor: async () => {},
    setTitleBarOverlay: async () => {},
    sessions: { getLogs: async () => ({ success: true, data: [line('from before')] }) },
    events: {
      onNativeAppearanceUpdated: () => () => {},
      onSessionLogBatch: (callback: typeof batch) => { batch = callback; return () => {}; },
      onSessionLog: (callback: typeof single) => { single = callback; return () => {}; },
      onSessionLogsCleared: () => () => {},
    },
    invoke: async () => ({ success: false }),
  });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  await act(async () => root.render(<ThemeProvider><LogsView panelId="logs" sessionId="s" isVisible /></ThemeProvider>));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('shows this computer\'s batches and a connected computer\'s single lines in order, for its own Pane only', async () => {
  await act(async () => {
    batch({ sessionId: 's', entries: [line('batch one'), line('batch two')] });
    batch({ sessionId: 'other', entries: [line('not mine')] });
    single({ sessionId: 's', entry: line('single three') });
    await new Promise(resolve => setTimeout(resolve, 200));
  });
  const text = container.textContent ?? '';
  const places = ['from before', 'batch one', 'batch two', 'single three'].map(message => text.indexOf(message));
  expect(places.every(place => place >= 0)).toBe(true);
  expect(places).toEqual([...places].sort((a, b) => a - b));
  expect(text).not.toContain('not mine');
});

it('drops the lines it shows when a batch replaces them, then adds to the new ones', async () => {
  const show = (data: Parameters<typeof batch>[0]) => act(async () => {
    batch(data);
    await new Promise(resolve => setTimeout(resolve, 200));
  });
  const shown = () => [...container.querySelectorAll('.log-line')].map(element => element.textContent?.[0]).join('');
  await show({ sessionId: 's', entries: [line('prior')] });
  expect(shown()).toBe('fp');
  // What is left of 16 chunks of 64 KiB printed at once: the first did not fit in the history.
  await show({ sessionId: 's', replace: true, entries: [...'BCDEFGHIJKLMNOP'].map(letter => ({ ...line(letter.repeat(65536)), source: 'Script' })) });
  expect(shown()).toBe('BCDEFGHIJKLMNOP');
  await show({ sessionId: 's', entries: [line('next')] });
  expect(shown()).toBe('BCDEFGHIJKLMNOPn');
});
