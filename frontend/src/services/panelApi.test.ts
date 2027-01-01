import { afterEach, expect, it, vi } from 'vitest';
import { panelApi, toolPanelRequest } from './panelApi';
import type { ToolPanel } from '../../../shared/types/panels';

afterEach(() => vi.unstubAllGlobals());

it('keeps a saved name distinct from the identical built-in terminal preset', () => {
  const title = 'Claude Code';
  const command = 'claude --dangerously-skip-permissions';
  const preset = toolPanelRequest('pane', 'terminal', { title, initialCommand: command });
  const shortcut = toolPanelRequest('pane', 'terminal', { savedCommand: { name: title, command, resume: null } });
  expect(preset.metadata?.autoTitle).not.toBe(false);
  expect(shortcut).toMatchObject({
    title: 'Claude Code', metadata: { autoTitle: false },
    initialState: { customState: { initialCommand: 'claude --dangerously-skip-permissions', customResume: null } },
  });
});

it('refetches delayed outgoing panel responses after a host switch', async () => {
  const outgoing: ToolPanel = {
    id: 'same-panel', sessionId: 'same-session', type: 'browser', title: 'Old host',
    state: { isActive: true, customState: { currentUrl: 'file:///old/index.html' } },
    metadata: { createdAt: '', lastActiveAt: '', position: 0 },
  };
  const incoming = { ...outgoing, title: 'New host', state: { ...outgoing.state, customState: { currentUrl: 'file:///new/index.html' } } };
  let releaseOld!: (value: { success: boolean; data: ToolPanel[] }) => void;
  const getSessionPanels = vi.fn()
    .mockImplementationOnce(() => new Promise(resolve => { releaseOld = resolve; }))
    .mockResolvedValue({ success: true, data: [incoming] });
  vi.stubGlobal('window', { electronAPI: { panels: { getSessionPanels } } });
  const oldLoad = panelApi.loadPanelsForSession('same-session');
  panelApi.invalidateHostLoads();
  await expect(panelApi.loadPanelsForSession('same-session')).resolves.toEqual([incoming]);
  releaseOld({ success: true, data: [outgoing] });
  await expect(oldLoad).resolves.toEqual([incoming]);
  expect(getSessionPanels).toHaveBeenCalledTimes(3);
});
