import { create } from 'zustand';
import { panelApi } from '../services/panelApi';
import { selectNotifyItems, useNotifyStore } from '../stores/notifyStore';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { isReadOnlyHost } from '../stores/readOnlyHostStore';
import type { TerminalPausedMark } from '../../../shared/types/panels';
import { DEFAULT_AUTO_PAUSE_HOURS } from '../../../shared/types/autoPause';
import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import { showActionError, useErrorStore } from '../stores/errorStore';
import { useConfigStore } from '../stores/configStore';
import type { AppConfig } from '../../../shared/types/config';
import { formatDistanceToNow } from '../../../shared/utils/timestampUtils';

/** What Pause and Resume act on: one tab, a Pane (its terminal tabs), or a Session (the terminal tabs of its chat and Panes). */
export type PauseTarget = { kind: 'panel' | 'pane' | 'session'; id: string; /** A tab that runs one command: it stops, and nothing resumes it. */ command?: true };

/** "Paused 2 days ago", or for a tab its Session's move stopped, "Moving to studio-b" / "Arriving from studio-b". */
export function pausedLabel(mark: TerminalPausedMark): string {
  if (mark.by === 'move') {
    const machine = mark.machine || 'another machine';
    return mark.arriving ? `Arriving from ${machine}` : `Moving to ${machine}`;
  }
  return `Paused ${formatDistanceToNow(mark.at)}`;
}

/** Only the move starts a tab it stopped again, so it offers no Resume. */
export function pauseOffersResume(mark: TerminalPausedMark): boolean {
  return mark.by !== 'move';
}

/** Why an auto-pause happened, with the threshold that applied; nothing for a manual pause. */
export function pausedReason(mark: TerminalPausedMark): string | null {
  if (mark.by === 'move') {
    return mark.arriving
      ? 'This tab starts once the Session has finished arriving.'
      : 'Stopped for the Session\u2019s move; it takes no messages until the move is done.';
  }
  return mark.by === 'auto' ? `Auto-paused after ${mark.idleHours ?? DEFAULT_AUTO_PAUSE_HOURS} h idle` : null;
}

/** "Paused 1 day ago. Open it to start it again.": a sidebar row's paused state; `opensResuming` when opening starts it. */
export function pausedNote(mark: TerminalPausedMark, opensResuming: boolean): string {
  const said = [pausedLabel(mark), pausedReason(mark), opensResuming && pauseOffersResume(mark) && 'Open it to start it again'];
  return said.flatMap(line => (line ? [`${line.replace(/\.$/, '')}.`] : [])).join(' ');
}

const CHANNELS = {
  panel: { pause: 'runpane:panels:pause', resume: 'runpane:panels:resume', key: 'panelId' },
  pane: { pause: 'runpane:panes:pause', resume: 'runpane:panes:resume', key: 'paneId' },
  session: { pause: 'runpane:sessions:pause', resume: 'runpane:sessions:resume', key: 'sessionId' },
} as const;

const NOUN = { panel: 'tab', pane: 'Pane', session: 'Session' } as const;

/** A pause or resume that ran but left some tabs stopped answers `ok: false` with a message. */
const resultSchema = boundary.object({ ok: boundary.boolean, message: boundary.optional(boundary.string), chatTabsNotPaused: boundary.optional(boundary.number) });

/** Pauses or resumes on this computer's host. Throws what the host said when it fails. */
export async function setPaused(target: PauseTarget, paused: boolean): Promise<void> {
  const channel = CHANNELS[target.kind];
  const result = decodeOptionalBoundary(
    await window.electronAPI.invoke(paused ? channel.pause : channel.resume, { [channel.key]: target.id }),
    resultSchema,
  );
  if (result?.ok === false) throw new Error(result.message ?? 'Some tabs did not start.');
  // Not a failure, but the person must know these agents are still running (D-187).
  if (result?.chatTabsNotPaused && result.message) useErrorStore.getState().showError({ title: 'Chat tabs keep running', error: result.message });
}

/** A pause that takes back questions waiting in Approvals, until the person confirms it. */
export const usePauseConfirmStore = create<{ request: { target: PauseTarget; noun: string; questions: number } | null }>(() => ({ request: null }));

/**
 * How many waiting questions a pause takes back, by the host's rule (`pause-changed` in main/src/ipc/notify.ts):
 * those from the terminal tabs it stops, unless their Session has a repeating trigger on, whose next run reads the answer.
 * One nobody answered for days (`staleSince`) goes too, and a Session is the Panes it has now, not when they asked.
 */
async function questionsTakenBack(target: PauseTarget): Promise<number> {
  const { sessions } = useOrchestrationSessionStore.getState();
  const asked = selectNotifyItems(useNotifyStore.getState()).filter(item => {
    const { panelId, paneId } = item.source;
    if (item.state !== 'waiting' || item.unreachable) return false;
    const session = sessions.find(record => !record.archived
      && (record.internalSessionId === paneId || record.associations.some(association => association.paneId === paneId)));
    return { panel: panelId, pane: paneId, session: session?.id }[target.kind] === target.id
      && !session?.triggers?.some(trigger => trigger.enabled && trigger.cron !== undefined);
  });
  const paneIds = [...new Set(asked.flatMap(item => item.source.paneId ?? []))];
  const tabs = (await Promise.all(paneIds.map(paneId => panelApi.loadPanelsForSession(paneId)))).flat();
  return asked.filter(item => tabs.some(tab => tab.id === item.source.panelId && tab.type === 'terminal')).length;
}

/** Runs Pause or Resume from a menu or banner and shows why when it fails. Asks first when a pause takes back waiting questions. */
export async function runPauseAction(target: PauseTarget, paused: boolean, confirmed = false): Promise<void> {
  try {
    const questions = paused && !confirmed ? await questionsTakenBack(target) : 0;
    if (questions > 0) {
      usePauseConfirmStore.setState({ request: { target, noun: NOUN[target.kind], questions } });
      return;
    }
    await setPaused(target, paused);
  } catch (error) {
    showActionError(`Could not ${paused ? 'pause' : 'resume'} the ${NOUN[target.kind]}`, error);
  }
}

/**
 * Whether opening something paused starts it on the computer this window shows (`resumePausedOnOpen`,
 * on unless turned off in Settings). Until another computer's settings have arrived, it doesn't.
 */
export function openResumes(config: AppConfig | null): boolean {
  return config !== null && config.hostSettingsError === undefined && config.resumePausedOnOpen !== false;
}

/**
 * A person selecting a paused Pane or Session chat resumes it, unless Settings says otherwise. Call it
 * only from a person's selection: background mounts, retries and remote reads never count as opening.
 * `paused` is its mark, or whether it may be paused; one its Session's move stopped stays stopped.
 */
export function resumeIfOpenResumes(target: PauseTarget, paused: TerminalPausedMark | boolean | undefined): void {
  if (!paused || (paused !== true && !pauseOffersResume(paused)) || isReadOnlyHost() || !openResumes(useConfigStore.getState().config)) return;
  void runPauseAction(target, false);
}
