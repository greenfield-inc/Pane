import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { useNavigationStore } from '../stores/navigationStore';
import { useSessionStore } from '../stores/sessionStore';
import { useErrorStore } from '../stores/errorStore';
import { nextHostRestored } from '../hooks/useIPCEvents';
import { latestMachineSwitchTicket, type MachineSelectOutcome } from '../hooks/useMachines';
import { shownHostId, useConfigStore } from '../stores/configStore';
import type { MachineEntry } from './machineList';
import { isSidebarDestination } from '../hooks/useMainAreaPage';
import { machineOpenPressCount, openHere } from './machineRowActions';
import { personPlace } from './personPlace';

/** A machine switch reloads every list first; give a slow machine this long to restore its workspace. */
const SWITCH_RESTORE_TIMEOUT_MS = 60_000;

// A machine press can precede the host change that personPlace sees.
export function watchCreateDestination(): () => boolean {
  const from = personPlace();
  const ticket = latestMachineSwitchTicket();
  const presses = machineOpenPressCount();
  return () => personPlace() === from && latestMachineSwitchTicket() === ticket && machineOpenPressCount() === presses;
}

/** Switches the app to the machine something was just created on, then opens it there. */
export async function openAfterSwitch(
  { id, name: machineName }: { id: string; name: string },
  entries: readonly MachineEntry[],
  select: (entry: MachineEntry) => Promise<MachineSelectOutcome>,
  open: () => Promise<void> | void,
): Promise<void> {
  const failed = (why: string) => useErrorStore.getState().showError({
    title: `Created on ${machineName}`,
    error: `It was created on ${machineName}, but Pane could not switch there: ${why} Pick ${machineName} in the machine menu to open it.`,
  });
  const entry = entries.find(candidate => candidate.id === id);
  if (!entry) return failed('the machine menu does not list it yet.');
  // Restoring the host moves the stores itself. A sidebar click during that restore still wins.
  const listener = new AbortController();
  window.addEventListener('click', event => {
    if (isSidebarDestination(event)) listener.abort();
  }, { capture: true, signal: listener.signal });
  try {
    const restored = nextHostRestored(id, SWITCH_RESTORE_TIMEOUT_MS, listener.signal);
    const switching = select(entry);
    const ticket = latestMachineSwitchTicket();
    const outcome = await switching;
    if (listener.signal.aborted || ticket !== latestMachineSwitchTicket()) return;
    if (!outcome.ok) {
      if (outcome.needsPassword) return failed('it needs its password.');
      if (!outcome.cancelled) failed(outcome.error);
      return;
    }
    const ready = await restored;
    if (listener.signal.aborted || ticket !== latestMachineSwitchTicket()) return;
    if (!ready) return failed('its workspace took too long to load.');
    const config = useConfigStore.getState().config;
    if (!config || shownHostId(config) !== id) return;
    await open();
  } catch (cause) {
    failed(cause instanceof Error ? cause.message : 'Pane did not say why.');
  } finally {
    listener.abort();
  }
}

/**
 * Opens the new Session once the switch has landed. The switch restores the Session
 * New left in the machine's memory, so it is normally open already; selecting it
 * then would reach a machine that is still restoring and be refused.
 */
export async function openCreatedSession(sessionId: string): Promise<void> {
  const store = useOrchestrationSessionStore.getState();
  if (store.selectedSessionId === sessionId) {
    store.preferSelection(sessionId);
  } else {
    const selecting = store.select({ sessionId });
    const stayed = watchCreateDestination();
    await selecting;
    if (!stayed() || useOrchestrationSessionStore.getState().selectedSessionId !== sessionId) return;
  }
  if (useSessionStore.getState().activeSessionId !== null) void useSessionStore.getState().setActiveSession(null);
  useNavigationStore.getState().navigateToPaneChat();
}

/** A Pane still being set up opens itself when it arrives. */
export function openCreatedPane(createdIds: readonly string[]): void {
  const { sessions } = useSessionStore.getState();
  for (const id of createdIds) {
    const pane = sessions.find(item => item.id === id && !item.archived);
    if (pane) return openHere({ kind: 'pane', id, name: pane.name });
  }
  useNavigationStore.getState().navigateToSessions();
}
