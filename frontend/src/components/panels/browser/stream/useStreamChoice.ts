import { useEffect, useSyncExternalStore } from 'react';
import type { BrowserPanelState } from '../../../../../../shared/types/panels';
import { nextStreamTick, streamChoices, syncStreamChoice, tabStreamChoice, viewLive, type StreamChoiceEvent } from '../../../../../../shared/utils/streamChoice';

/**
 * Whether this screen streams a tab from its host or shows its own copy (shared/utils/streamChoice.ts):
 * `input` notes the person's input on the stream, `back` returns to the own copy now, `live` streams
 * until Back to my copy. The choice outlives this view, so tab menus see it too.
 */
export function useStreamChoice(panelId: string, state: BrowserPanelState | undefined, startLive = false) {
  // Only this tab's choice: another tab's input re-renders nothing here.
  const stored = useSyncExternalStore(streamChoices.subscribe, () => streamChoices.all().get(panelId));
  const choice = stored ?? tabStreamChoice(state);
  const dispatch = (event: StreamChoiceEvent) => streamChoices.dispatch(panelId, event, () => tabStreamChoice(state));
  const agentDriving = state?.driver?.by === 'agent';
  const typed = state?.agentUse === 'typed';
  useEffect(() => {
    // Seed the choice once. Returning to a tab respects Back to my copy.
    if (startLive && !streamChoices.all().has(panelId)) viewLive(panelId, state);
    syncStreamChoice(panelId, agentDriving, typed, Date.now());
  }, [panelId, agentDriving, typed, startLive, state]);
  const next = nextStreamTick(choice);
  useEffect(() => {
    if (next === undefined) return;
    const timer = setTimeout(() => streamChoices.dispatch(panelId, { kind: 'tick', at: Date.now() }, () => tabStreamChoice(undefined)), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [panelId, next]);
  return {
    // A sign-in popup's page exists only on the host: there is no own copy to go back to.
    stream: choice.stream || (!stored && startLive) || state?.signInPopup === true,
    back: () => dispatch({ kind: 'back' }),
    live: () => dispatch({ kind: 'live' }),
    input: () => dispatch({ kind: 'input', at: Date.now() }),
  };
}
