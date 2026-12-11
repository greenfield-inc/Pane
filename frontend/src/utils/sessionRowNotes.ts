import type { OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';

export interface SessionRowNote {
  key: 'profile-gone' | 'profile-changed' | 'ready-again';
  tone: 'error' | 'warning' | 'info';
  text: string;
}

/**
 * What a Session row says on hover instead of a dot (T-204): its profile is gone or changed (Profiles
 * on only, as the menu items that act on it), and approvals that came back updated, ready again.
 */
export function sessionRowNotes(
  session: Pick<OrchestrationSessionSummary, 'agentProfileChanged' | 'agentProfileGone'>,
  { profiles, readyAgain }: { profiles: boolean; readyAgain: number },
): SessionRowNote[] {
  const notes: SessionRowNote[] = [];
  if (profiles && session.agentProfileGone) {
    notes.push({ key: 'profile-gone', tone: 'error', text: 'Profile gone from Agent Farm: right-click › Switch profile to pick one again' });
  } else if (profiles && session.agentProfileChanged) {
    notes.push({ key: 'profile-changed', tone: 'warning', text: 'Profile changed since this Session took it: right-click › Reload profile' });
  }
  if (readyAgain > 0) {
    notes.push({ key: 'ready-again', tone: 'info', text: `${readyAgain} ${readyAgain === 1 ? 'approval' : 'approvals'} updated and ready again` });
  }
  return notes;
}

/** The notes as one sentence for a screen reader, or '' with none. */
export function spokenSessionRowNotes(notes: readonly SessionRowNote[]): string {
  return notes.map(note => note.text).join('. ');
}
