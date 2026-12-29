import { agentLabel } from '../../../shared/agents';
import type { OrchestrationMemberMachine, OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';
import type { TerminalPausedMark } from '../../../shared/types/panels';
import { sessionIsUnread } from '../../../shared/sessionUnread';
import type { PaneRowState } from './paneRowState';
import { pausedNote } from './pause';
import { moveMarkLabel } from './sessionMoveView';

/**
 * One thing a sidebar row says in words: a line of its tooltip and part of its accessible name. Some
 * also have an icon on the row (`RowNoteIcons`), and a question or something unread makes its name bold.
 */
export interface RowNote {
  key: 'offline' | 'question' | 'pane-question' | 'unread' | 'approvals' | 'with-agent' | 'ready-again' | 'working' | 'finished'
    | 'could-not-start' | 'not-running' | 'pane-not-running' | 'moving' | 'paused' | 'limit' | 'profile-gone' | 'profile-changed' | 'read-only'
    | 'needs-update' | 'not-shared' | 'unreachable';
  text: string;
  /** The row or a mark of its own shows it already, so only a screen reader hears it here. */
  spokenOnly?: true;
}

const approvals = (count: number) => `${count} ${count === 1 ? 'approval' : 'approvals'}`;

/** "An agent in it isn’t running: Codex is not signed in.": true whether it couldn't start, quit or was signed out. */
function notRunning(who: string, reason: string): string {
  const why = reason.trim();
  return `${who} isn’t running${why ? `: ${/[.!?]$/.test(why) ? why : `${why}.`}` : '.'}`;
}

/** What a row's computer adds to it. */
interface RowMachineNotes {
  /** "build-box is offline since 11:40", once its computer has been away for five minutes. */
  offline?: string;
  /** The computer's name, when this one only watches it. */
  readOnlyOn?: string;
}

const offlineNote = ({ offline }: RowMachineNotes): RowNote[] => (offline ? [{ key: 'offline', text: offline }] : []);
const readOnlyNote = ({ readOnlyOn }: RowMachineNotes): RowNote[] => (readOnlyOn ? [{ key: 'read-only', text: `${readOnlyOn} is read only here` }] : []);

export interface SessionRowFacts extends RowMachineNotes {
  session: Pick<OrchestrationSessionSummary, 'readState' | 'move' | 'paused' | 'chatPaused' | 'usageLimits' | 'agentProfileChanged' | 'agentProfileGone'>;
  profiles: boolean;
  /** What its own chat, and the tabs beside it, come to. */
  own: PaneRowState;
  /** What its Panes come to, while it is folded and their own rows are out of sight. */
  foldedPanes?: PaneRowState;
  /** Opening it starts its chat when that is paused. */
  opensResuming: boolean;
  /** Its approvals: waiting on the person, with the agent, and back ready again. */
  waiting: number;
  withAgent: number;
  readyAgain: number;
}

/** What a Session row says, in the order its tooltip lists it. */
export function sessionRowNotes(facts: SessionRowFacts): RowNote[] {
  const { session, profiles, own, foldedPanes, opensResuming, waiting, withAgent, readyAgain } = facts;
  const notes = offlineNote(facts);
  if (own.activity === 'question') notes.push({ key: 'question', text: 'Its agent has stopped at a question' });
  if (foldedPanes?.activity === 'question') notes.push({ key: 'pane-question', text: 'One of its Panes has stopped at a question' });
  if (own.couldNotStart !== undefined) notes.push({ key: 'not-running', text: notRunning('An agent in it', own.couldNotStart) });
  if (foldedPanes?.couldNotStart !== undefined) notes.push({ key: 'pane-not-running', text: notRunning('An agent in one of its Panes', foldedPanes.couldNotStart) });
  if (sessionIsUnread(session)) notes.push({ key: 'unread', text: 'Unread reply', spokenOnly: true });
  if (session.move && session.move.state !== 'moved') {
    notes.push({ key: 'moving', text: `${moveMarkLabel(session.move)}${session.move.state === 'arriving' ? '. It opens once it has arrived.' : ''}` });
  } else if (session.paused) {
    notes.push({ key: 'paused', text: pausedNote(session.paused, opensResuming && session.chatPaused === true) });
  }
  const limits = profiles ? session.usageLimits?.filter(limit => !limit.resetAt || limit.resetAt > Date.now()) ?? [] : [];
  if (limits.length > 0) {
    notes.push({ key: 'limit', text: `Usage limit reached. ${limits.map(limit =>
      `${agentLabel(limit.agent)}${limit.resetAt ? `, resets ${resetTime(limit.resetAt)}` : ''}`).join('; ')}` });
  }
  if (waiting > 0) notes.push({ key: 'approvals', text: `${approvals(waiting)} waiting for you`, spokenOnly: true });
  if (withAgent > 0) notes.push({ key: 'with-agent', text: `${approvals(withAgent)} ${withAgent === 1 ? 'is' : 'are'} with the agent, nothing to do yet` });
  if (readyAgain > 0) notes.push({ key: 'ready-again', text: `${approvals(readyAgain)} updated and ready again` });
  if (profiles && session.agentProfileGone) {
    notes.push({ key: 'profile-gone', text: 'Profile gone from Agent Farm: right-click › Switch profile to pick one again' });
  } else if (profiles && session.agentProfileChanged) {
    notes.push({ key: 'profile-changed', text: 'Profile changed since this Session took it: right-click › Reload profile' });
  }
  return [...notes, ...readOnlyNote(facts)];
}

/** "1:07 PM" for a limit that resets today, "Dec 9, 1:07 PM" for a later day. */
function resetTime(at: number): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

export interface PaneRowFacts extends RowMachineNotes {
  state: PaneRowState;
  /** Approvals waiting on the person from this Pane. */
  waiting: number;
  /** Its agent finished and the person has not looked since. */
  finished: boolean;
  paused?: TerminalPausedMark;
  opensResuming: boolean;
  /** How its Session's computer stands to it, when it is on another one. */
  member?: RowNote;
}

/** What a Pane row says, in the order its tooltip lists it. */
export function paneRowNotes(facts: PaneRowFacts): RowNote[] {
  const { state, waiting, finished, paused, opensResuming, member } = facts;
  const notes = offlineNote(facts);
  if (state.activity === 'question') notes.push({ key: 'question', text: 'Its agent has stopped at a question' });
  if (waiting > 0) notes.push({ key: 'approvals', text: waiting === 1 ? 'An approval is waiting for you' : `${waiting} approvals are waiting for you` });
  if (state.couldNotStart !== undefined) {
    notes.push({ key: 'could-not-start', text: `${notRunning('An agent in it', state.couldNotStart)} Nothing to answer. Open the Pane to try again.` });
  }
  // What it was doing when its computer went away is not what it does now.
  if (state.activity === 'working' && !facts.offline) notes.push({ key: 'working', text: 'Working' });
  if (finished) notes.push({ key: 'finished', text: 'Finished since you last looked' });
  if (paused) notes.push({ key: 'paused', text: pausedNote(paused, opensResuming) });
  if (member) notes.push(member);
  return [...notes, ...readOnlyNote(facts)];
}

/** What a Pane on another computer than its Session's adds to its row; nothing while that computer reaches it. */
export function memberNote({ label, state }: Pick<OrchestrationMemberMachine, 'label' | 'state'>, notShared: boolean): RowNote | undefined {
  if (notShared) return { key: 'not-shared', text: `On ${label}, not shared with you` };
  if (state === 'older-pane') return { key: 'needs-update', text: `${label} needs a Pane update` };
  return state === 'online' ? undefined : { key: 'unreachable', text: `The Session’s computer can’t reach ${label}` };
}

/** Whether these notes make the row's name bold: something there waits to be answered or read. */
export function notesAreBold(notes: readonly RowNote[]): boolean {
  return notes.some(note => ['question', 'pane-question', 'unread', 'finished'].includes(note.key));
}

/** "Open Session Launch. Its agent has stopped at a question": the row's accessible name with its notes. */
export function spokenRow(name: string, notes: readonly RowNote[]): string {
  return [name, ...notes.map(note => note.text)].map(text => text.replace(/\.$/, '')).join('. ');
}
