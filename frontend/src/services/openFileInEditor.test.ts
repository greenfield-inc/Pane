import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionPanelLayout, ToolPanel } from '../../../shared/types/panels';

function editor(id: string, filePath: string): ToolPanel {
  // SAFETY: openFileInEditor reads only id, type, session and editor state.
  return { id, sessionId: 'pane-p', type: 'editor', title: filePath, state: { isActive: false, customState: { filePath, isPreview: false } }, metadata: {} } as ToolPanel;
}

describe('openFileInEditor', () => {
  const savePaneLayout = vi.fn(() => Promise.resolve({ success: true }));
  const createPanel = vi.fn((_sessionId: string, _type: string, title: string) => Promise.resolve({ success: true, data: editor('new', title) }));
  const dispatchEvent = vi.fn((_event: CustomEvent) => true);

  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
    savePaneLayout.mockClear();
    createPanel.mockClear();
    dispatchEvent.mockClear();
    vi.stubGlobal('window', {
      dispatchEvent,
      electronAPI: {
        invoke: () => Promise.resolve({ success: true }),
        panels: { setActivePanel: () => Promise.resolve({ success: true }), createPanel },
        uiState: { savePaneLayout },
      },
    });
  });

  it('remembers on this desktop the editor tab it reveals', async () => {
    const [{ openFileInEditor }, { usePanelStore }, { useConfigStore }] = await Promise.all([
      import('./openFileInEditor'),
      import('../stores/panelStore'),
      import('../stores/configStore'),
    ]);
    // SAFETY: Layout memory reads only remoteDaemon to name the host; a local host has no profile.
    useConfigStore.setState({ config: { remoteDaemon: { client: { mode: 'local', activeProfileId: null, profiles: [] } } } as never });
    const layout: SessionPanelLayout = { version: 1, root: { type: 'group', id: 'g1', panelIds: ['a', 'b'], activePanelId: 'a' }, focusedGroupId: 'g1' };
    usePanelStore.setState({ panels: { 'pane-p': [editor('a', '/repo/a.ts'), editor('b', '/repo/b.ts')] }, layouts: { 'pane-p': layout } });

    await openFileInEditor({ sessionId: 'pane-p', filePath: '/repo/b.ts' });

    expect(savePaneLayout).toHaveBeenCalledWith(null, 'pane-p', expect.objectContaining({
      root: expect.objectContaining({ activePanelId: 'b' }),
    }));
  });

  it('on Windows, focuses the tab the tree opened when search opens the same file, at the line asked for', async () => {
    vi.stubGlobal('navigator', { platform: 'Win32' });
    const [{ openFileInEditor }, { usePanelStore }] = await Promise.all([import('./openFileInEditor'), import('../stores/panelStore')]);
    const noPath = { ...editor('old', ''), state: { isActive: false } };
    usePanelStore.setState({ panels: { 'pane-p': [noPath, editor('a', 'src\\app.ts')] } });

    expect((await openFileInEditor({ sessionId: 'pane-p', filePath: 'src/app.ts', cursorPosition: { line: 12, column: 1 } })).id).toBe('a');

    expect(createPanel).not.toHaveBeenCalled();
    expect(dispatchEvent.mock.calls[0][0].detail).toMatchObject({ panelId: 'a', filePath: 'src\\app.ts' });
  });

  it('elsewhere, opens a file whose name holds a backslash in a tab of its own', async () => {
    vi.stubGlobal('navigator', { platform: 'Linux x86_64' });
    const [{ openFileInEditor }, { usePanelStore }] = await Promise.all([import('./openFileInEditor'), import('../stores/panelStore')]);
    usePanelStore.setState({ panels: { 'pane-p': [editor('a', 'src\\app.ts')] } });

    await openFileInEditor({ sessionId: 'pane-p', filePath: 'src/app.ts', pin: true });

    expect(createPanel).toHaveBeenCalledOnce();
  });
});
