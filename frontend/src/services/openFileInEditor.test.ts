import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionPanelLayout, ToolPanel } from '../../../shared/types/panels';

function editor(id: string, filePath: string): ToolPanel {
  // SAFETY: openFileInEditor reads only id, type, session and editor state.
  return { id, sessionId: 'pane-p', type: 'editor', title: filePath, state: { isActive: false, customState: { filePath, isPreview: false } }, metadata: {} } as ToolPanel;
}

describe('openFileInEditor', () => {
  const savePaneLayout = vi.fn(() => Promise.resolve({ success: true }));

  beforeEach(() => {
    vi.resetModules();
    savePaneLayout.mockClear();
    vi.stubGlobal('window', {
      dispatchEvent: () => true,
      electronAPI: {
        invoke: () => Promise.resolve({ success: true }),
        panels: { setActivePanel: () => Promise.resolve({ success: true }) },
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

  describe('while the host is still creating a tab', () => {
    /** `window.electronAPI` whose new tabs wait for `answer`, with the tabs asked for so far. */
    async function holdCreation() {
      const requested: ToolPanel[] = [];
      const answers: Array<() => void> = [];
      const refusals: Array<() => void> = [];
      vi.stubGlobal('window', {
        dispatchEvent: () => true,
        electronAPI: {
          invoke: () => Promise.resolve({ success: true }),
          panels: {
            setActivePanel: () => Promise.resolve({ success: true }),
            updatePanel: () => Promise.resolve({ success: true }),
            createPanel: (sessionId: string, type: string, title: string, initialState: Pick<ToolPanel['state'], 'customState'>) => new Promise(resolve => {
              // SAFETY: openFileInEditor reads only id, type, session and editor state.
              const panel = { id: `new-${requested.length + 1}`, sessionId, type, title, state: { isActive: false, ...initialState }, metadata: {} } as ToolPanel;
              requested.push(panel);
              answers.push(() => resolve({ success: true, data: panel }));
              refusals.push(() => resolve({ success: false, error: 'The host is busy' }));
            }),
          },
          uiState: { savePaneLayout },
        },
      });
      const [{ openFileInEditor, editorPanelState }, { usePanelStore }] = await Promise.all([import('./openFileInEditor'), import('../stores/panelStore')]);
      const tabs = () => usePanelStore.getState().getSessionPanels('pane-p').map(panel => ({ file: editorPanelState(panel)?.filePath, preview: editorPanelState(panel)?.isPreview }));
      const active = () => usePanelStore.getState().activePanels['pane-p'];
      return { open: openFileInEditor, requested, answers, refusals, tabs, active };
    }

    it('a double click, which is three opens, makes one pinned tab', async () => {
      const { open, requested, answers, tabs } = await holdCreation();
      const opens = [open({ sessionId: 'pane-p', filePath: 'a.ts' }), open({ sessionId: 'pane-p', filePath: 'a.ts' }), open({ sessionId: 'pane-p', filePath: 'a.ts', pin: true })];
      expect(requested).toHaveLength(1);
      answers[0]();
      const panels = await Promise.all(opens);
      expect(requested).toHaveLength(1);
      expect(panels.map(panel => panel.id)).toEqual(['new-1', 'new-1', 'new-1']);
      expect(tabs()).toEqual([{ file: 'a.ts', preview: false }]);
    });

    it('a click on a second file re-targets the preview tab the first is making', async () => {
      const { open, requested, answers, tabs, active } = await holdCreation();
      const opens = [open({ sessionId: 'pane-p', filePath: 'a.ts' }), open({ sessionId: 'pane-p', filePath: 'b.ts' })];
      expect(requested).toHaveLength(1);
      answers[0]();
      await Promise.all(opens);
      expect(requested).toHaveLength(1);
      expect(tabs()).toEqual([{ file: 'b.ts', preview: true }]);
      expect(active()).toBe('new-1');
    });

    it('an open behind one the host refused makes its own tab', async () => {
      const { open, requested, answers, refusals, tabs } = await holdCreation();
      const first = open({ sessionId: 'pane-p', filePath: 'a.ts' });
      const second = open({ sessionId: 'pane-p', filePath: 'a.ts', pin: true });
      refusals[0]();
      await expect(first).rejects.toThrow('The host is busy');
      await vi.waitFor(() => expect(requested).toHaveLength(2));
      answers[1]();
      await second;
      expect(tabs()).toEqual([{ file: 'a.ts', preview: false }]);
    });
  });
});
