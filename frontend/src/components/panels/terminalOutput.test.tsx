// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useMissionControlTerminal } from '../../hooks/useMissionControlTerminal';
import TerminalPanel from './TerminalPanel';
import type { TerminalOutputEvent } from '../../../../shared/types/panels';
import { Terminal } from '@xterm/xterm';
import { ThemeProvider } from '../../contexts/ThemeContext';
import { SessionProvider } from '../../contexts/SessionContext';

function mount() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load: async () => [] } });
  // happy-dom has no canvas renderer. Finish writes synchronously so a burst fits in one frame.
  vi.spyOn(Terminal.prototype, 'open').mockImplementation(() => {});
  const writes = vi.spyOn(Terminal.prototype, 'write').mockImplementation((_data, done) => done?.());
  const follow = vi.spyOn(Terminal.prototype, 'scrollToBottom');
  const visible = vi.fn();
  const listeners = new Set<(event: TerminalOutputEvent) => void>();
  const listen = () => () => {};
  const attached = vi.fn(listen);
  const events = {
    onTerminalOutput(callback: (event: TerminalOutputEvent) => void) {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    onTerminalCliReady: listen, onTerminalPtyReady: listen, onTerminalSize: listen, onTerminalRelaunched: listen,
    onNativeAppearanceUpdated: listen, onWindowFocusChanged: listen, onTerminalAlternateScreen: attached, onTerminalExited: listen, onTerminalFontUpdated: listen,
  };
  vi.stubGlobal('electronAPI', {
    events, config: { get: async () => ({}) }, setBackgroundColor: async () => {}, setTitleBarOverlay: async () => {},
    invoke: async (channel: string, id: string, shown: boolean) => {
      if (channel === 'terminal:setVisibility' && shown) visible(id);
      return { success: false, workingDirectory: '/project', homeDirectory: '/home' };
    },
  });
  const emit = (panelId: string, output: string) => {
    for (const send of listeners) send({ panelId, output, sessionId: 's' });
  };
  return { root: createRoot(document.createElement('div')), listeners, emit, attached, visible, writes, follow };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'fonts');
});

it('routes twelve mounted terminals through one subscription and releases it on unmount', async () => {
  const { root, listeners, emit, attached, writes } = mount();
  const panels = Array.from({ length: 12 }, (_, i) => (
    <TerminalPanel key={i} isActive={false} panel={{
      id: String(i), type: 'terminal', title: 'Shell', sessionId: 's', state: { isActive: false },
      metadata: { position: i, createdAt: '', lastActiveAt: '' },
    }} />
  ));
  try {
    await act(async () => root.render(
      <ThemeProvider><SessionProvider session={{
        id: 's', name: 'Test', status: 'stopped', worktreePath: '/project', prompt: '', createdAt: '', output: [], jsonMessages: [],
      }}>{panels}</SessionProvider></ThemeProvider>
    ));
    await act(async () => { await vi.waitFor(() => expect(attached).toHaveBeenCalledTimes(12), { timeout: 5000 }); });
    for (let i = 0; i < 12; i++) emit(String(i), String(i));
    expect(writes.mock.calls.map(([data]) => data).join('')).toBe('01234567891011');
    expect(new Set(writes.mock.contexts).size).toBe(12);
    emit('3', 'next');
    expect(writes.mock.contexts[12]).toBe(writes.mock.contexts[3]);
    expect(writes).toHaveBeenLastCalledWith('next', expect.any(Function));
    expect(listeners.size).toBe(1);
  } finally {
    await act(async () => root.unmount());
  }
  expect(listeners.size).toBe(0);
});

function Tile() {
  const { wrapperRef, containerRef } = useMissionControlTerminal({ panelId: 'tile', cols: 80, rows: 24 });
  return <div ref={wrapperRef}><div ref={containerRef} /></div>;
}

it('follows one burst per frame and cancels pending work on unmount', async () => {
  const { root, emit, visible, writes, follow } = mount();
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
  await act(async () => root.render(<ThemeProvider><Tile /></ThemeProvider>));
  await act(async () => { await vi.waitFor(() => expect(visible).toHaveBeenCalledWith('tile'), { timeout: 5000 }); });
  await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  follow.mockClear();
  writes.mockClear();
  for (let i = 0; i < 12; i++) emit('tile', 'chunk');
  await act(async () => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  expect(writes).toHaveBeenCalledTimes(12);
  expect.soft(follow).toHaveBeenCalledTimes(1);
  emit('tile', 'last');
  act(() => root.unmount());
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  expect(follow).toHaveBeenCalledTimes(1);
});
