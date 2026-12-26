import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { MessagesSquare, Search } from 'lucide-react';
import { ErrorBoundary } from 'react-error-boundary';
import { organizationLabel, SAVED_PROBLEMS, type SavedMatch, type SavedSession } from '../../../../shared/types/paneCloud';
import { useObservedContentBox } from '../../hooks/useObservedContentBox';
import { useOuterPanelResize } from '../../hooks/useOuterPanelResize';
import { useNavigationStore } from '../../stores/navigationStore';
import { usePaneCloudStore } from '../../stores/paneCloudStore';
import { cn } from '../../utils/cn';
import { Button } from '../ui/Button';
import { OUTER_PANEL_CONFIGS } from '../../utils/outerPanelSizing';
import { isTypingTarget } from '../../utils/typingTarget';
import { OPEN_MENU_OR_DIALOG } from '../approvals/approvalDom';
import { useSideBySide } from '../approvals/ApprovalsView';
import { LoadingStatus } from '../ui/Skeleton';
import { Input } from '../ui/Input';
import { OuterResizeSeparator } from '../ui/OuterResizeSeparator';
import { leaveCloud } from './cloudNavigation';
import { SavedSessionView } from './SavedSessionView';
import { endsReading, More, OwnerMark, ownerName, ProblemNote, readSaved, startDay, type SavedAnswer, type SavedProblem } from './savedReads';

/** The best place a search found in a Session; none in the plain list. */
interface Row { session: SavedSession; match?: SavedMatch }
interface List { rows: Row[]; next: string | null }

const TYPING_MS = 250;

/** An organization's page (Pane Cloud): what is saved there, newest first, with one search, laid out as Approvals is. */
export function CloudPage() {
  const organization = useNavigationStore(state => state.cloudOrganization);
  return organization && <OrganizationPage key={organization} organization={organization} />;
}

async function readPage(organization: string, q: string, before?: string): Promise<SavedAnswer<List>> {
  const cloud = window.electronAPI?.paneCloud;
  if (!q) {
    const answer = await readSaved(cloud?.sessions({ organization, before }));
    return 'problem' in answer ? answer : { data: { rows: answer.data.sessions.map(session => ({ session })), next: answer.data.next } };
  }
  const answer = await readSaved(cloud?.search({ organization, q, before }));
  if ('problem' in answer) return answer;
  return { data: { rows: answer.data.results.map(({ session, matches }) => ({ session, match: matches.find(match => match.kind !== 'name') })), next: answer.data.next } };
}

function OrganizationPage({ organization }: { organization: string }) {
  const name = organizationLabel(organization);
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [list, setList] = useState<List | null>(null);
  const [problem, setProblem] = useState<SavedProblem | null>(null);
  const [opened, setOpened] = useState<Row | null>(null);
  // Signing in again, or being added again, reads the page again.
  const member = usePaneCloudStore(state => state.cloud?.signedIn?.organizations.includes(organization) === true);
  const listRef = useRef<HTMLDivElement>(null);
  const asked = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setQ(typed.trim()), TYPING_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  const fail = useCallback((failure: SavedProblem) => {
    setProblem(failure);
    if (endsReading(failure)) { setList(null); setOpened(null); }
  }, []);
  const read = useCallback(async (before?: string) => {
    const turn = ++asked.current;
    setProblem(null);
    const answer = await readPage(organization, q, before);
    if (turn !== asked.current) return;
    if ('problem' in answer) { fail(answer.problem); return; }
    setList(current => ({ rows: before && current ? [...current.rows, ...answer.data.rows] : answer.data.rows, next: answer.data.next }));
  }, [organization, q, fail]);
  useEffect(() => {
    setList(null);
    void read();
    return () => { asked.current += 1; };
  }, [read, member]);

  useEffect(() => {
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (isTypingTarget(event.target) || document.querySelector(OPEN_MENU_OR_DIALOG)) return;
      event.preventDefault();
      leaveCloud();
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, []);

  const drop = (id: string) => setList(current => current && { ...current, rows: current.rows.filter(row => row.session.id !== id) });
  const readerFailed = (failure: SavedProblem, id: string) => {
    if (endsReading(failure)) fail(failure);
    else if (failure.code === SAVED_PROBLEMS.gone) drop(id);
  };

  // ↑↓ move through the list, which is one Tab stop, as in Approvals.
  const listKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[data-testid="cloud-row"]'));
    const next = rows[rows.findIndex(row => row === document.activeElement) + (event.key === 'ArrowDown' ? 1 : -1)];
    event.preventDefault();
    next?.focus();
  };

  const box = useObservedContentBox<HTMLDivElement>();
  const resize = useOuterPanelResize({ config: OUTER_PANEL_CONFIGS.approvalsList, containerPx: box.width, enabled: useSideBySide() });
  const rows = list?.rows ?? [];
  const tabStop = rows.find(row => row.session.id === opened?.session.id) ?? rows[0];
  return (
    <div ref={box.ref} className="pane-approvals-screen flex min-h-0 min-w-0 flex-1 flex-col bg-bg-primary min-[1100px]:flex-row" data-testid="cloud-page">
      <section aria-label={name} style={resize.separatorVisible ? { width: resize.renderedPx } : undefined}
        className={cn('pane-approvals-list relative flex min-h-0 flex-col border-b border-border-primary bg-bg-secondary min-[1100px]:max-h-none min-[1100px]:w-[400px] min-[1100px]:flex-none min-[1100px]:shrink-0 min-[1100px]:border-b-0 min-[1100px]:border-r', opened ? 'max-h-[45%] shrink-0' : 'flex-1')}>
        {resize.separatorVisible && (
          <OuterResizeSeparator label="Resize the list" orientation="vertical" value={resize.effectivePx}
            minimum={resize.floor} maximum={resize.cap} className="!left-auto -right-1" {...resize.separatorHandlers} />
        )}
        <header className="flex h-[50px] shrink-0 items-center px-4">
          <h1 className="truncate text-[15px] font-semibold text-text-primary">{name}</h1>
        </header>
        <div className="relative shrink-0 px-4 pb-2">
          <Search className="pointer-events-none absolute left-7 top-[11px] h-3.5 w-3.5 text-text-tertiary" aria-hidden="true" />
          <Input type="search" aria-label={`Search ${name}’s conversations and files`} placeholder="Search conversations and files" value={typed} maxLength={500} className="w-full pl-9 text-sm"
            onChange={event => setTyped(event.target.value)}
            onKeyDown={event => { if (event.key === 'Escape' && typed) { event.preventDefault(); setTyped(''); } }} />
        </div>
        <div ref={listRef} onKeyDown={listKey} className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-4">
          {!list && !problem && <LoadingStatus label={q ? 'Searching' : 'Loading Sessions'} />}
          {list && rows.length === 0 && !problem && (
            <p className="px-3 pt-4 text-[13px] leading-relaxed text-text-tertiary" role="status" data-testid="cloud-empty">
              {q ? `Nothing found for “${q}”. Every word has to match.` : `Nothing is saved to ${name} yet. Sessions show up here once a group, or your default in Settings › Privacy, saves to ${name}.`}
            </p>
          )}
          {rows.map(row => (
            <SessionRow key={row.session.id} row={row} selected={row.session.id === opened?.session.id} tabbable={row === tabStop} onOpen={() => setOpened(row)} />
          ))}
          {problem ? <ProblemNote problem={problem} organization={organization} onRetry={() => void read(list?.next ?? undefined)} />
            : list?.next && <More key={list.next} within={listRef} onNear={() => void read(list.next ?? undefined)} />}
        </div>
      </section>
      <section aria-label="Saved Session" className={cn('pane-approvals-beside relative min-h-0 min-w-0 flex-1 flex-col', opened ? 'flex' : 'hidden min-[1100px]:flex')}>
        {opened
          // What others wrote is drawn here: if that fails, only this part does.
          ? <ErrorBoundary key={`${opened.session.id} ${JSON.stringify(opened.match)}`} fallback={<CantShow onClose={() => setOpened(null)} />}>
            <SavedSessionView organization={organization} session={opened.session} match={opened.match}
              onProblem={failure => readerFailed(failure, opened.session.id)} onDeleted={() => { drop(opened.session.id); setOpened(null); }} />
          </ErrorBoundary>
          : rows.length > 0 && <div className="m-auto flex flex-col items-center gap-2 text-[13px] text-text-tertiary"><MessagesSquare className="h-5 w-5" aria-hidden="true" />Pick a Session to read it here.</div>}
      </section>
    </div>
  );
}

function CantShow({ onClose }: { onClose: () => void }) {
  return (
    <div role="alert" className="m-auto flex max-w-sm flex-col items-center gap-3 p-4 text-center text-[13px] text-text-secondary">
      <p>Pane can’t show this Session. The others still open.</p>
      <Button type="button" variant="secondary" size="sm" onClick={onClose}>Close it</Button>
    </div>
  );
}

function SessionRow({ row: { session, match }, selected, tabbable, onOpen }: { row: Row; selected: boolean; tabbable: boolean; onOpen: () => void }) {
  return (
    <button type="button" data-testid="cloud-row" aria-current={selected || undefined} tabIndex={tabbable ? 0 : -1} onClick={onOpen}
      className={cn('flex w-full shrink-0 items-center gap-3 rounded-xl px-3 py-2.5 text-left hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle', selected && 'bg-surface-selected')}>
      <OwnerMark session={session} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] font-medium text-text-primary">{session.name}</span>
        <span className="block truncate text-[12.5px] text-text-tertiary">{match ? <Snippet match={match} /> : `${ownerName(session)} · ${session.computer}`}</span>
      </span>
      <span className="shrink-0 text-[12px] tabular-nums text-text-tertiary">{startDay(session)}</span>
    </button>
  );
}

/** Words kept before the first match, so it isn't cut off at the row's end. */
const LEAD = 24;
/** More than any row has room for. */
const ROW_LENGTH = 500;

/** The matching line, with what matched in bold. */
function Snippet({ match }: { match: SavedMatch }) {
  const { marks } = match;
  const first = marks[0]?.[0] ?? 0;
  const start = first > LEAD ? match.snippet.indexOf(' ', first - LEAD) + 1 : 0;
  const snippet = match.snippet.slice(0, start + ROW_LENGTH);
  const parts: Array<{ text: string; bold: boolean }> = [];
  let at = start;
  for (const [from, to] of marks) {
    parts.push({ text: snippet.slice(at, from), bold: false }, { text: snippet.slice(from, to), bold: true });
    at = to;
  }
  parts.push({ text: snippet.slice(at), bold: false });
  return <>
    {match.kind === 'file' && `${match.path}: `}{start > 0 && '…'}
    {parts.map((part, index) => part.bold ? <strong key={index} className="font-semibold text-text-primary">{part.text}</strong> : part.text)}
  </>;
}
