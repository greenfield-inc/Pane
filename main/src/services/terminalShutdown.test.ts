import { describe, expect, it, vi } from 'vitest';
import type { JsonObject } from '../../../shared/validation/boundaryDecoder';
import type { ToolPanel } from '../../../shared/types/panels';
import { markAgentsInterruptedForQuit, markTerminalPanelsInterrupted } from './terminalShutdown';

function panel(id: string, sessionId: string, customState: JsonObject): ToolPanel {
  return {
    id,
    sessionId,
    type: 'terminal',
    title: id,
    state: { isActive: true, customState },
    metadata: {
      createdAt: '2026-09-30T00:00:00.000Z',
      lastActiveAt: '2026-09-30T00:00:00.000Z',
      position: 0,
    },
  };
}

describe('markTerminalPanelsInterrupted', () => {
  it('marks OpenCode, legacy native agents, and custom resumes while isolating malformed state', async () => {
    const panels = [
      panel('opencode', 'session-opencode', { agentType: 'opencode' }),
      panel('legacy', 'session-legacy', { agentType: 'claude' }),
      panel('custom', 'session-custom', {
        customResume: {
          mode: 'generated',
          resumeTemplate: '{command} --resume {sessionId}',
          initialTemplate: '{command}',
        },
      }),
      panel('malformed', 'session-bad', { agentType: 'not-an-agent' }),
    ];
    const getPanel = (id: string) => panels.find(candidate => candidate.id === id);
    const updatePanel = vi.fn(async (id: string, updates: Partial<ToolPanel>) => {
      const found = getPanel(id);
      if (found && updates.state) found.state = updates.state;
    });

    const interrupted = await markTerminalPanelsInterrupted(
      panels.map(candidate => candidate.id),
      getPanel,
      updatePanel,
    );

    expect(interrupted).toEqual(new Map([
      ['session-opencode', ['opencode']],
      ['session-legacy', ['legacy']],
      ['session-custom', ['custom']],
    ]));
    expect(updatePanel).toHaveBeenCalledTimes(3);
    expect(panels[0].state.customState).toMatchObject({ agentType: 'opencode', wasInterrupted: true });
    expect(panels[1].state.customState).toMatchObject({ agentType: 'claude', wasInterrupted: true });
    expect(panels[3].state.customState).toEqual({ agentType: 'not-an-agent' });
  });

  it('marks a recognized Agent Farm panel but not another wrapper', async () => {
    const panels = [
      panel('farm', 'session-farm', { initialCommand: 'agent-farm run greenfield/implementer' }),
      panel('wrapper', 'session-wrapper', { initialCommand: 'my-wrapper run greenfield/implementer' }),
    ];
    const getPanel = (id: string) => panels.find(candidate => candidate.id === id);
    const updatePanel = vi.fn(async () => undefined);

    const interrupted = await markTerminalPanelsInterrupted(panels.map(candidate => candidate.id), getPanel, updatePanel);

    expect(interrupted).toEqual(new Map([['session-farm', ['farm']]]));
    expect(panels[0].state.customState).toMatchObject({ wasInterrupted: true });
    expect(panels[0].state.customState).not.toHaveProperty('customResume');
  });
});

describe('markAgentsInterruptedForQuit', () => {
  it('marks every open agent tab and its Pane, whatever its live mark says', async () => {
    const panels = [
      panel('live', 'pane-live', { agentType: 'claude', initialCommand: 'claude', agentLive: true }),
      // Saved before Pane kept a live mark.
      panel('older', 'pane-older', { agentType: 'codex', initialCommand: 'codex' }),
      // Exited to its shell and started again by hand as `node`, which Pane cannot tell from another program.
      panel('restarted', 'pane-restarted', { agentType: 'codex', initialCommand: 'codex', agentLive: false }),
    ];
    const getPanel = (id: string) => panels.find(candidate => candidate.id === id);
    const updatePanel = vi.fn(async (id: string, updates: Partial<ToolPanel>) => {
      const found = getPanel(id);
      if (found && updates.state) found.state = updates.state;
    });
    const interruptedPanes: string[] = [];

    await markAgentsInterruptedForQuit(panels.map(candidate => candidate.id), getPanel, updatePanel, paneId => interruptedPanes.push(paneId));

    expect(interruptedPanes).toEqual(['pane-live', 'pane-older', 'pane-restarted']);
    expect(panels[0].state.customState).toMatchObject({ wasInterrupted: true });
    expect(panels[2].state.customState).toMatchObject({ wasInterrupted: true });
  });
});
