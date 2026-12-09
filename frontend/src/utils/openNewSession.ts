const OPEN_NEW_SESSION_EVENT = 'open-create-orchestration-session';

class OpenNewSessionEvent extends Event {
  constructor(readonly to?: string) {
    super(OPEN_NEW_SESSION_EVENT);
  }
}

/**
 * Asks for New Session from anywhere in the window (the + beside Sessions, the shortcut, Search).
 * With Profiles off the Session nav's Create Session dialog answers; on, the Sidebar's Create New.
 * `to` is the choice Create New's To starts on, such as `profile:greenfield/orchestrator` from an
 * opened profile's Start a Session (T-164); it doesn't change the To that Create New remembers.
 */
export function requestOpenNewSession(to?: string): void {
  window.dispatchEvent(new OpenNewSessionEvent(to));
}

const OPEN_NEW_PANE_EVENT = 'open-create-new-pane';

class OpenNewPaneEvent extends Event {
  constructor(readonly projectId: number) {
    super(OPEN_NEW_PANE_EVENT);
  }
}

/**
 * Asks Create New for a Pane in `projectId` (a project's + with Profiles on, T-63). Profiles off,
 * the project's + opens its own Create Pane dialog and never asks.
 */
export function requestOpenNewPane(projectId: number): void {
  window.dispatchEvent(new OpenNewPaneEvent(projectId));
}

/** The Sidebar's side of requestOpenNewPane; returns the unsubscribe. */
export function onOpenNewPaneRequest(open: (projectId: number) => void): () => void {
  const listener = (event: Event) => { if (event instanceof OpenNewPaneEvent) open(event.projectId); };
  window.addEventListener(OPEN_NEW_PANE_EVENT, listener);
  return () => window.removeEventListener(OPEN_NEW_PANE_EVENT, listener);
}

/** The Sidebar's side of requestOpenNewSession; returns the unsubscribe. */
export function onOpenNewSessionRequest(open: (to?: string) => void): () => void {
  const listener = (event: Event) => open(event instanceof OpenNewSessionEvent ? event.to : undefined);
  window.addEventListener(OPEN_NEW_SESSION_EVENT, listener);
  return () => window.removeEventListener(OPEN_NEW_SESSION_EVENT, listener);
}
