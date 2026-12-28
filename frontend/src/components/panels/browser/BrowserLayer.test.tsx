// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { panelApi } from '../../../services/panelApi';
import { usePanelStore } from '../../../stores/panelStore';
import { BrowserLayer, BrowserSlot } from './BrowserLayer';
import type { ToolPanel } from '../../../../../shared/types/panels';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps a pending read through a brief release, then forgets the old size and completed read', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('electronAPI', {
    remoteDaemon: {
      getConnectionState: async () => ({ success: true, data: { mode: 'local' } }),
      getHostState: async () => ({ success: false }),
      onConnectionStateChanged: () => () => {},
      onHostStateChanged: () => () => {},
    },
    invoke: async () => ({ ports: [] }),
    events: { onPanelUpdated: () => () => {}, onListeningPortsChanged: () => () => {} },
  });
  const panel: ToolPanel = { id: 'page', sessionId: 's', type: 'browser', title: 'Page', state: { isActive: true },
    metadata: { createdAt: '', lastActiveAt: '', position: 0 } };
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  const hold = (held: boolean) => act(() => {
    const tabs = held ? [{ panelId: 'page', sessionId: 's' }] : [];
    window.dispatchEvent(new CustomEvent('browser-panel:held', { detail: { tabs } }));
  });
  let finish!: (panels: ToolPanel[]) => void;
  const load = vi.spyOn(panelApi, 'loadPanelsForSession').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const width = () => container.querySelector<HTMLElement>('[data-browser-page]')?.style.width;
  try {
    await act(async () => root.render(<BrowserLayer />));
    hold(true);
    hold(false);
    hold(true);
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => finish([panel]));
    vi.spyOn(HTMLElement.prototype, 'checkVisibility').mockReturnValue(true);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 620, 400));
    await act(async () => root.render(<><BrowserLayer /><BrowserSlot panel={panel} isActive /></>));
    expect(width()).toBe('620px');
    await act(async () => root.render(<BrowserLayer />));
    expect(width()).toBe('620px');
    hold(false);
    act(() => usePanelStore.getState().setPanels('s', []));
    hold(true);
    expect(load).toHaveBeenCalledTimes(2);
    await act(async () => finish([panel]));
    expect(width()).toBe('1280px');
  } finally {
    hold(false);
    act(() => root.unmount());
    container.remove();
  }
});
