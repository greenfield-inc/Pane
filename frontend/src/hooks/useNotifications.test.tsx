// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useNotifications } from './useNotifications';

function Alerts() {
  useNotifications();
  return null;
}

it('plays independent chimes on one audio context', () => {
  const onChime = vi.fn<(play: () => void) => void>();
  const opened = vi.fn();
  const stop = vi.fn();
  class Audio {
    constructor() { opened(); }
    createOscillator() { return { connect: vi.fn(), frequency: { setValueAtTime: vi.fn() }, start: vi.fn(), stop }; }
    createGain() { return { connect: vi.fn(), gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() } }; }
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('Notification', { permission: 'denied' });
  vi.stubGlobal('electronAPI', { notify: { onChime }, projects: { getAll: async () => ({ success: false }) } });
  vi.stubGlobal('AudioContext', Audio);
  const root = createRoot(document.createElement('div'));
  try {
    act(() => root.render(<Alerts />));
    const chime = onChime.mock.calls[0][0];
    for (let i = 0; i < 12; i++) chime();
    expect(stop).toHaveBeenCalledTimes(12);
    expect(opened).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
