import { describe, expect, it, vi } from 'vitest';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { registerSessionEventHandlers } from './sessionEvents';

type Wired = Parameters<typeof registerSessionEventHandlers>;

/** A Session whose orchestrator works in tab `boss`, called as that tab. */
function wired(state: { gets: boolean; unread?: boolean; untold?: boolean }) {
  const registry = new PaneCommandRegistry();
  const turnOnEvents = vi.fn(async () => { state.gets = true; });
  const tellCommandsChanged = vi.fn(async () => undefined);
  const services = {
    configManager: { getConfig: () => ({ sessionWorkersEnabled: true }) },
    orchestrationSessionManager: {
      todoSessionOfPanel: () => ({ sessionId: 'shop', sessionName: 'Shop' }),
      todoSessionInfo: () => ({ id: 'shop', orchestratorPanelId: 'boss' }),
      eventSessions: () => state.gets ? [{ id: 'shop', orchestratorPanelId: 'boss' }] : [],
      turnOnEvents,
    },
    sessionEvents: {
      hasUnread: () => state.unread === true,
      takeUntold: () => { const untold = state.untold === true; state.untold = false; return untold; },
      tellCommandsChanged,
      next: async () => ({ events: [], waiting: 0 }),
    },
  };
  // SAFETY: `next` reads only these members of the services, and never notify.
  registerSessionEventHandlers(services as unknown as Wired[0], registry, {} as Wired[2]);
  const next = () => registry.invokeConnected('runpane:next', [{ wait: false }], new AbortController().signal, { panelId: 'boss', paneId: 'chat' });
  return { next, turnOnEvents, tellCommandsChanged };
}

describe('runpane next in a Session on the earlier commands', () => {
  it('switches the Session its orchestrator runs it in, and has it told what changed', async () => {
    const { next, turnOnEvents, tellCommandsChanged } = wired({ gets: false });
    await next();
    expect(turnOnEvents).toHaveBeenCalledWith('shop');
    expect(tellCommandsChanged).toHaveBeenCalledWith(['shop']);
  });

  it('only reads what came in before the Session moved back', async () => {
    const { next, turnOnEvents } = wired({ gets: false, unread: true, untold: true });
    await next();
    expect(turnOnEvents).not.toHaveBeenCalled();
  });

  it('tells an orchestrator that still follows the new text, instead of switching the Session again', async () => {
    const { next, turnOnEvents } = wired({ gets: false, untold: true });
    await expect(next()).rejects.toMatchObject({ code: 'ERR_EVENTS_MOVED_BACK' });
    expect(turnOnEvents).not.toHaveBeenCalled();
    await next();
    expect(turnOnEvents).toHaveBeenCalledOnce();
  });
});
