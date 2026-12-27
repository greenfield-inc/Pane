import { useEffect, useRef } from 'react';
import { SAVED_PROBLEMS, type SavedSession } from '../../../../shared/types/paneCloud';
import { useOrganizationName } from '../../stores/paneCloudStore';
import type { IPCResponse } from '../../utils/api';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { requestOpenSettings } from '../../utils/openSettings';
import { Button } from '../ui/Button';

/** Why a read gave nothing. */
export interface SavedProblem { code?: string; error: string }
export type SavedAnswer<Data> = { data: Data } | { problem: SavedProblem };

export async function readSaved<Data>(request: Promise<IPCResponse<Data>> | undefined): Promise<SavedAnswer<Data>> {
  try {
    const response = await request;
    if (response?.success && response.data !== undefined) return { data: response.data };
    return { problem: { code: response?.code, error: response?.error ?? 'Reading saved Sessions needs a newer Pane on this computer.' } };
  } catch (error) {
    return { problem: { error: ipcErrorMessage(error, 'Pane did not say why.') } };
  }
}

/** Nothing of the organization can be read, not only this Session. */
export const endsReading = ({ code }: SavedProblem): boolean => code === SAVED_PROBLEMS.signedOut || code === SAVED_PROBLEMS.notMember;

/** The whole Session is out of reach, not only the piece asked for. */
export const endsSession = (problem: SavedProblem): boolean => problem.code === SAVED_PROBLEMS.gone || endsReading(problem);

function problemWords({ code, error }: SavedProblem, name: string): string {
  switch (code) {
    case SAVED_PROBLEMS.signedOut: return 'This computer is signed out of Pane Cloud.';
    case SAVED_PROBLEMS.offline: return 'Pane Cloud can’t be reached. Check the connection, then try again.';
    case SAVED_PROBLEMS.later: return 'Pane Cloud can’t answer right now. Try again in a moment.';
    case SAVED_PROBLEMS.notMember: return `You’re no longer a member of ${name}, so you can’t read its Sessions.`;
    case SAVED_PROBLEMS.gone: return 'This is no longer saved: someone deleted it.';
    default: return error;
  }
}

/** What went wrong in plain words, with the one thing to do about it. */
export function ProblemNote({ problem, organization, onRetry }: { problem: SavedProblem; organization: string; onRetry: () => void }) {
  const name = useOrganizationName()(organization);
  const signedOut = problem.code === SAVED_PROBLEMS.signedOut;
  const final = problem.code === SAVED_PROBLEMS.notMember || problem.code === SAVED_PROBLEMS.gone;
  return (
    <div role="status" className="m-auto flex max-w-sm flex-col items-center gap-3 p-4 text-center text-[13px] text-text-secondary" data-testid="cloud-problem">
      <p>{problemWords(problem, name)}</p>
      {!final && <Button type="button" variant="secondary" size="sm" onClick={signedOut ? () => requestOpenSettings({ category: 'privacy' }) : onRetry}>{signedOut ? 'Open Settings' : 'Try again'}</Button>}
    </div>
  );
}

/** Asks for more once it comes near the part of `within` on screen. Give each page its own key, so a page that leaves it in view asks again. */
export function More({ within, onNear }: { within: React.RefObject<HTMLElement | null>; onNear: () => void }) {
  const mark = useRef<HTMLDivElement>(null);
  const near = useRef(onNear);
  useEffect(() => { near.current = onNear; });
  useEffect(() => {
    if (!mark.current) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) near.current(); }, { root: within.current, rootMargin: '600px 0px' });
    observer.observe(mark.current);
    return () => observer.disconnect();
  }, [within]);
  return <div ref={mark} role="status" className="py-3 text-center text-[12.5px] text-text-tertiary">Loading more…</div>;
}

export const ownerName = ({ owner }: SavedSession): string => owner.name ?? owner.login;

function day(iso: string, withMonth = true): string {
  const date = new Date(iso);
  const thisYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, { ...(withMonth && { month: 'short' }), day: 'numeric', ...(!thisYear && withMonth && { year: 'numeric' }) });
}

export const startDay = ({ started_at }: SavedSession): string => day(started_at);

/** "Nov 12", "Nov 12 to 14", or "since Nov 12" while it still runs. */
export function savedDays({ started_at, ended_at }: SavedSession): string {
  const start = day(started_at);
  if (!ended_at) return `since ${start}`;
  const [from, to] = [new Date(started_at), new Date(ended_at)];
  if (from.toDateString() === to.toDateString()) return start;
  const sameMonth = from.getMonth() === to.getMonth() && from.getFullYear() === to.getFullYear() && from.getFullYear() === new Date().getFullYear();
  return `${start} to ${day(ended_at, !sameMonth)}`;
}

export function OwnerMark({ session }: { session: SavedSession }) {
  const letters = ownerName(session).split(/[\s._-]+/u).filter(Boolean).slice(0, 2).map(part => part[0].toUpperCase()).join('');
  return <span title={ownerName(session)} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface-tertiary text-[11px] font-semibold text-text-secondary" aria-hidden="true">{letters || '?'}</span>;
}
