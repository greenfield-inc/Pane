import { describe, expect, it } from 'vitest';

import type { ChatAgentEntry } from '@shared/types/chatTab';
import type { ToolPanel } from '@shared/types/panels';

import { followsHost, isOwnTab, newPanelOptions, phoneTab, pickPanel, sessionFilesPanel, sessionWorkspacePanels, stripPanels, tabView } from './panels';

function panel(id: string, type: ToolPanel['type'], position: number, customState?: object): ToolPanel {
  return {
    id,
    sessionId: 'pane-1',
    type,
    title: id,
    state: { isActive: false, customState },
    metadata: { createdAt: '', lastActiveAt: '', position },
  };
}

describe('stripPanels', () => {
  it('lists every tab: terminals, pages, Explorer and Diff, other tabs, then desktop-only tabs, each group in tab order', () => {
    const panels = [
      panel('notes', 'notes', 0),
      panel('diff', 'diff', 1),
      panel('run', 'logs', 2),
      panel('page', 'browser', 3),
      panel('shell', 'terminal', 4),
      panel('files', 'explorer', 5),
      panel('claude', 'terminal', 6),
      panel('file', 'editor', 7, { filePath: 'src/a.ts' }),
      panel('setup', 'setup-tasks', 8),
      panel('board', 'dashboard', 9),
    ];
    expect(stripPanels(panels).map(p => p.id)).toEqual(['shell', 'claude', 'page', 'diff', 'files', 'run', 'file', 'notes', 'setup', 'board']);
  });
});

it('a read-only computer’s strip holds only terminals and chats, also from a list saved before', () => {
  const saved = [panel('page', 'browser', 0), panel('diff', 'diff', 1), panel('shell', 'terminal', 2), panel('file', 'editor', 3), panel('chat', 'chat', 4)];
  expect(stripPanels(saved, true).map(p => p.id)).toEqual(['shell', 'chat']);
});

describe('tabView', () => {
  it('draws terminals, pages, Explorer, Diff, open files and script output on the phone', () => {
    expect(tabView(panel('t', 'terminal', 0))).toBe('terminal');
    expect(tabView(panel('b', 'browser', 0))).toBe('browser');
    expect(tabView(panel('e', 'explorer', 0))).toBe('explorer');
    expect(tabView(panel('d', 'diff', 0))).toBe('diff');
    expect(tabView(panel('f', 'editor', 0, { filePath: 'README.md' }))).toBe('editor');
    expect(tabView(panel('l', 'logs', 0))).toBe('logs');
  });

  it('opens an editor showing a file’s changes as its patch', () => {
    const diffEditor = panel('d', 'editor', 0, { filePath: 'a.ts', diff: { kind: 'scope', scope: { kind: 'working-tree' } } });
    expect(tabView(diffEditor)).toBe('file-diff');
  });

  it('shows a placeholder for tabs whose data stays on the computer', () => {
    for (const type of ['notes', 'dashboard', 'setup-tasks'] as const) {
      expect(tabView(panel(type, type, 0))).toBe('placeholder');
    }
  });
});

describe('phoneTab', () => {
  it('opens agents and terminals on the left where Home is docked, and every other tab on the right', () => {
    const column = (type: ToolPanel['type']) => phoneTab(panel(type, type, 0)).column;
    expect((['chat', 'terminal'] as const).map(column)).toEqual(['left', 'left']);
    expect((['browser', 'explorer', 'diff', 'editor', 'logs', 'device', 'notes', 'dashboard', 'setup-tasks'] as const).map(column))
      .toEqual(['right', 'right', 'right', 'right', 'right', 'right', 'right', 'right', 'right']);
  });

  it('says why a tab the phone does not draw stays on the computer', () => {
    expect(phoneTab(panel('n', 'notes', 0))).toMatchObject({ title: 'Notes', reason: 'Notes are written and drawn on the computer.' });
    expect(phoneTab(panel('s', 'setup-tasks', 0))).toMatchObject({ title: 'Setup tasks', reason: 'Setup tasks run once, on the computer.' });
  });

  it('gives a tab type only a newer computer knows a placeholder named by its title', () => {
    // SAFETY: a computer on a newer Pane sends types this build's union does not list.
    const fromNewer = panel('Sketch', 'whiteboard' as ToolPanel['type'], 0);
    expect(tabView(fromNewer)).toBe('placeholder');
    expect(phoneTab(fromNewer)).toMatchObject({ title: 'Sketch', reason: 'This tab shows on the computer.' });
  });
});

describe('pickPanel', () => {
  const panels = [panel('claude', 'terminal', 0), panel('shell', 'terminal', 1)];

  it('keeps the tab picked on the phone', () => {
    expect(pickPanel(panels, 'shell', 'claude')?.id).toBe('shell');
  });

  it('follows the host when nothing is picked or the picked tab closed', () => {
    expect(pickPanel(panels, null, 'shell')?.id).toBe('shell');
    expect(pickPanel(panels, 'closed', 'shell')?.id).toBe('shell');
  });

  it('falls back to the first tab when the host’s active tab is gone', () => {
    expect(pickPanel(panels, null, 'closed')?.id).toBe('claude');
    expect(pickPanel([], null, null)).toBeNull();
  });

  it('never opens on Explorer, Diff or a placeholder the host reports as active', () => {
    const strip = [panel('claude', 'terminal', 0), panel('page', 'browser', 1), panel('files', 'explorer', 2), panel('diff', 'diff', 3), panel('notes', 'notes', 4)];
    expect(pickPanel(strip, null, 'files')?.id).toBe('claude');
    expect(pickPanel(strip, null, 'diff')?.id).toBe('claude');
    expect(pickPanel(strip, null, 'notes')?.id).toBe('claude');
    expect(pickPanel(strip, null, 'page')?.id).toBe('page');
  });

  it('opens a tab picked on the phone whatever its type', () => {
    const strip = [panel('claude', 'terminal', 0), panel('files', 'explorer', 1)];
    expect(pickPanel(strip, 'files', 'claude')?.id).toBe('files');
  });
});

describe('followsHost', () => {
  it('follows the computer to tabs on its stage that the phone draws', () => {
    expect(followsHost(panel('t', 'terminal', 0))).toBe(true);
    expect(followsHost(panel('b', 'browser', 0))).toBe(true);
    expect(followsHost(panel('f', 'editor', 0, { filePath: 'a.ts' }))).toBe(true);
  });

  it('stays put for Explorer and Diff, which live in the desktop’s side panel, and for placeholders', () => {
    expect(followsHost(panel('e', 'explorer', 0))).toBe(false);
    expect(followsHost(panel('d', 'diff', 0))).toBe(false);
    expect(followsHost(panel('n', 'notes', 0))).toBe(false);
  });
});

describe('isOwnTab', () => {
  it('keeps a Session’s Files on the phone: the host is never asked to bring it forward or close it', () => {
    const files = sessionFilesPanel({ session: { id: 's-1' }, panel: panel('claude', 'terminal', 0) });
    expect(tabView(files)).toBe('files');
    expect(isOwnTab(files)).toBe(true);
    expect(isOwnTab(panel('claude', 'terminal', 0))).toBe(false);
  });
});

describe('sessionWorkspacePanels', () => {
  const session = { id: 's-1', panelIds: { claude: 'claude-chat', codex: 'codex-chat', cursor: 'cursor-chat', opencode: 'opencode-chat', pi: 'pi-chat', agy: 'agy-chat' } };
  const workspace = [panel('shell', 'terminal', 0), panel('codex-chat', 'terminal', 1), panel('claude-chat', 'terminal', 2), panel('server', 'terminal', 3)];

  it('puts the current agent’s chat first, the Overview beside it, then the workspace’s own terminals, hiding other agents’ chats', () => {
    const tabs = sessionWorkspacePanels({ session, panel: panel('claude-chat', 'terminal', 2) }, workspace);
    expect(tabs.map(p => p.id)).toEqual(['claude-chat', 'session-overview:s-1', 'shell', 'server']);
    expect(tabs.map(tabView)).toEqual(['terminal', 'overview', 'terminal', 'terminal']);
  });

  it('shows the chat the host returned before the panel list includes it', () => {
    const tabs = sessionWorkspacePanels({ session, panel: panel('cursor-chat', 'terminal', 9) }, [panel('shell', 'terminal', 0)]);
    expect(tabs.map(p => p.id)).toEqual(['cursor-chat', 'session-overview:s-1', 'shell']);
  });
});

function agent(entry: Pick<ChatAgentEntry, 'id' | 'label'> & Partial<ChatAgentEntry>): ChatAgentEntry {
  return { icon: entry.id, source: 'config', installed: true, fullAccess: 'agent', switchFromTerminal: { ok: true }, ...entry };
}

describe('newPanelOptions', () => {
  it('offers the host catalog\'s installed agents as chats, first-class first, then the profile chat and the terminal group', () => {
    const catalog: ChatAgentEntry[] = [
      agent({ id: 'goose', label: 'Goose', source: 'registry' }),
      agent({ id: 'claude', label: 'Claude' }),
      agent({ id: 'cursor', label: 'Cursor', installed: false }),
      agent({ id: 'codex', label: 'Codex' }),
    ];
    const options = newPanelOptions([], true, catalog);
    expect(options.slice(0, 5).map(option => option.id)).toEqual(['chat-claude', 'chat-codex', 'chat-goose', 'chat-profile', 'terminal']);
    expect(options.find(option => option.id === 'chat-goose')).toMatchObject({ title: 'Goose', description: 'Chat with Goose on the computer', iconKey: 'goose', chat: 'goose' });
    expect(options.find(option => option.id === 'chat-profile')).toMatchObject({ title: 'Agent Farm profile…', chatProfile: true });
  });

  it('offers no agent chats until the host\'s catalog is read', () => {
    expect(newPanelOptions([], true).slice(0, 2).map(option => option.title)).toEqual(['Agent Farm profile…', 'Terminal']);
  });

  it('offers no chats while chat tabs are off', () => {
    expect(newPanelOptions([], false).some(option => option.id.startsWith('chat-'))).toBe(false);
  });
});
