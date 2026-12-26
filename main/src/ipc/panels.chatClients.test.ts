import { describe, expect, it, vi } from 'vitest';
import type { ToolPanel } from '../../../shared/types/panels';
import { panelManager } from '../services/panelManager';
import { clientShowsChatTab, panelsForClient } from './panels';

describe('which chat tabs a client is shown (P4)', () => {
  it('shows a client from before the agent catalog only the chat tabs its decoder accepts', () => {
    // Released phones decode a chat tab's agent as exactly "claude" or "codex".
    expect(clientShowsChatTab({ chatTabs: true }, 'claude')).toBe(true);
    expect(clientShowsChatTab({ chatTabs: true }, 'codex')).toBe(true);
    expect(clientShowsChatTab({ chatTabs: true }, 'cursor')).toBe(false);
    expect(clientShowsChatTab({ chatTabs: true }, 'gemini')).toBe(false);
  });

  it('shows a client that reads the catalog every chat tab, and a client without chat tabs none', () => {
    expect(clientShowsChatTab({ chatTabs: true, chatAgents: true }, 'cursor')).toBe(true);
    expect(clientShowsChatTab({ chatTabs: true, chatAgents: true }, 'gemini')).toBe(true);
    expect(clientShowsChatTab(undefined, 'claude')).toBe(false);
  });
});

describe('which clients are shown another computer’s screen as a tab', () => {
  it('leaves it out for a client that does not ask, as released phone apps crash on it', () => {
    const tab = (id: string, type: ToolPanel['type']): ToolPanel => ({ id, sessionId: 's', type, title: id, state: { isActive: false, customState: {} }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } });
    vi.spyOn(panelManager, 'getPanelsForSession').mockReturnValue([tab('shell', 'terminal'), tab('studio-mac', 'computer')]);
    expect(panelsForClient('s', { chatTabs: true, chatAgents: true }).map(panel => panel.id)).toEqual(['shell']);
    expect(panelsForClient('s', undefined).map(panel => panel.id)).toEqual(['shell']);
    expect(panelsForClient('s', { chatTabs: true, computerTabs: true }).map(panel => panel.id)).toEqual(['shell', 'studio-mac']);
  });
});
