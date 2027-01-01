// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { dashboardCache } from '../utils/dashboardCache';
import { ProjectDashboard } from './ProjectDashboard';

afterEach(() => {
  dashboardCache.invalidate(42);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('starts one refresh immediately, keeps the last result on failure and lets the user retry', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const data = { projectId: 42, projectName: 'Atlas', sessionBranches: [] };
  let fail!: (error: Error) => void;
  const read = vi.fn()
    .mockResolvedValueOnce({ success: true, data })
    .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
    .mockResolvedValueOnce({ success: true, data: { ...data, projectName: 'Atlas updated' } });
  vi.stubGlobal('electronAPI', { dashboard: {
    getProjectStatusProgressive: read, onUpdate: () => () => {}, onSessionUpdate: () => () => {},
  } });
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<ProjectDashboard projectId={42} projectName="Loading" />));
    const refresh = container.querySelector('button')!;
    expect(refresh.textContent).toBe('Refresh');
    act(() => refresh.click());
    expect(read).toHaveBeenCalledTimes(2);
    expect(refresh.disabled).toBe(true);
    expect(refresh.getAttribute('aria-busy')).toBe('true');
    act(() => refresh.click());
    act(() => { vi.advanceTimersByTime(999); });
    expect(container.textContent).toContain('Updated');
    act(() => { vi.advanceTimersByTime(1); });
    expect(container.textContent).toContain('Still refreshing');
    expect(read).toHaveBeenCalledTimes(2);

    await act(async () => fail(new Error('Offline')));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Offline');
    expect(container.textContent).toContain('Git status for Atlas');
    expect(refresh.disabled).toBe(false);
    await act(async () => refresh.click());
    expect(container.textContent).toContain('Git status for Atlas updated');
    expect(container.querySelector('[role="alert"]')).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});
