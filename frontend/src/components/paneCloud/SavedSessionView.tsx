import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, Trash2 } from 'lucide-react';
import type { SavedMatch, SavedSession, SavedSessionDetail } from '../../../../shared/types/paneCloud';
import { cloudAnswer, useOrganizationName, usePaneCloudStore } from '../../stores/paneCloudStore';
import { cn } from '../../utils/cn';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { Button } from '../ui/Button';
import { Dropdown } from '../ui/Dropdown';
import { Modal } from '../ui/Modal';
import { LoadingStatus } from '../ui/Skeleton';
import { Tooltip } from '../ui/Tooltip';
import { SavedConversationView } from './SavedConversationView';
import { SavedFiles } from './SavedFiles';
import { OwnerMark, ownerName, ProblemNote, readSaved, savedDays, type SavedProblem } from './savedReads';

interface SavedSessionViewProps {
  organization: string;
  session: SavedSession;
  /** Where a search found it: it opens there. */
  match?: SavedMatch;
  onProblem: (problem: SavedProblem) => void;
  onDeleted: () => void;
}

/** A saved Session, read only: its conversations and its files. */
export function SavedSessionView({ organization, session, match, onProblem, onDeleted }: SavedSessionViewProps) {
  const [detail, setDetail] = useState<SavedSessionDetail | null>(null);
  const [problem, setProblem] = useState<SavedProblem | null>(null);
  const [tab, setTab] = useState<'conversation' | 'files'>(match?.kind === 'file' ? 'files' : 'conversation');
  const [picked, setPicked] = useState(match?.kind === 'message' ? match.conversation : undefined);
  const [asking, setAsking] = useState(false);
  const mine = usePaneCloudStore(state => state.cloud?.signedIn?.id === session.owner.id);

  const report = useRef(onProblem);
  useEffect(() => { report.current = onProblem; });
  const fail = useCallback((failure: SavedProblem) => { setProblem(failure); report.current(failure); }, []);
  const read = useCallback(async () => {
    setProblem(null);
    const answer = await readSaved(window.electronAPI?.paneCloud?.session({ organization, session: session.id }));
    if ('problem' in answer) { fail(answer.problem); return; }
    // Whoever led it comes first.
    setDetail({ ...answer.data, conversations: [...answer.data.conversations].sort((first, second) => Number(first.kind === 'worker') - Number(second.kind === 'worker')) });
  }, [organization, session.id, fail]);
  useEffect(() => { void read(); }, [read]);

  const conversation = detail?.conversations.find(item => item.id === picked) ?? detail?.conversations[0];
  const tabButton = (id: typeof tab, label: string) => (
    <button type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
      className={cn('rounded-md px-2.5 py-[3px]', tab === id ? 'bg-surface-primary font-medium text-text-primary shadow-sm' : 'text-text-tertiary hover:text-text-primary')}>{label}</button>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="saved-session">
      <header className="flex h-[50px] shrink-0 items-center gap-3 border-b border-border-primary px-4">
        <OwnerMark session={session} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[13.5px] font-semibold leading-tight text-text-primary" title={session.name}>{session.name}</h2>
          <p className="truncate text-[12px] leading-tight text-text-tertiary">{ownerName(session)} · {session.computer} · {savedDays(session)}</p>
        </div>
        {mine && (
          <Tooltip content="Delete for everyone" side="bottom">
            <button type="button" aria-label="Delete for everyone" onClick={() => setAsking(true)} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-tertiary hover:bg-surface-hover hover:text-text-primary">
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </button>
          </Tooltip>
        )}
        {detail && !problem && (
          <div role="tablist" aria-label="Saved Session" className="inline-flex shrink-0 gap-0.5 rounded-[9px] bg-surface-tertiary p-[3px] text-[12.5px]">
            {tabButton('conversation', 'Conversation')}
            {tabButton('files', `Files ${detail.files.length}`)}
          </div>
        )}
      </header>
      {problem ? <ProblemNote problem={problem} organization={organization} onRetry={() => void read()} />
        : !detail ? <LoadingStatus label="Opening the Session" />
          : tab === 'files' ? <SavedFiles organization={organization} session={session} files={detail.files} first={match?.kind === 'file' ? match.file : undefined} onProblem={fail} />
            : !conversation ? <p className="m-auto text-[13px] text-text-tertiary">No conversation was saved.</p>
              : <>
                {detail.conversations.length > 1 && (
                  <div className="shrink-0 border-b border-border-primary px-4 py-1.5">
                    <Dropdown className="inline-block" menuLabel="Agents" position="bottom-left" width="md" selectedId={conversation.id} selectedMark="check"
                      items={detail.conversations.map(item => ({ id: item.id, label: item.name, description: `${item.kind === 'worker' ? 'Worker' : 'Orchestrator'} · ${new Date(item.started_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`, onClick: () => setPicked(item.id) }))}
                      trigger={
                        <button type="button" data-testid="saved-agent" className="inline-flex max-w-full items-center gap-1 rounded px-1 py-0.5 text-[13px] font-medium text-text-secondary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle">
                          <span className="truncate">{conversation.name}</span>
                          <span className="shrink-0 font-normal text-text-tertiary">· {detail.conversations.length} agents</span>
                          <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
                        </button>
                      } />
                  </div>
                )}
                <SavedConversationView key={conversation.id} organization={organization} session={session.id} conversation={conversation}
                  match={match?.kind === 'message' && match.conversation === conversation.id ? match : undefined} onProblem={fail} />
              </>}
      {asking && <DeleteQuestion organization={organization} session={session} onClose={() => setAsking(false)} onDeleted={onDeleted} />}
    </div>
  );
}

function DeleteQuestion({ organization, session, onClose, onDeleted }: { organization: string; session: SavedSession; onClose: () => void; onDeleted: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const name = useOrganizationName()(organization);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = `Delete “${session.name}” for everyone?`;
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      const failed = await cloudAnswer(window.electronAPI?.paneCloud?.deleteSaved([session.id], organization));
      if (failed.length > 0) throw new Error('Pane Cloud didn’t confirm it, so others can still read it.');
      onDeleted();
    } catch (cause) {
      setError(ipcErrorMessage(cause, 'Pane did not say why.'));
      setBusy(false);
    }
  };
  return (
    <Modal isOpen onClose={onClose} className="max-w-[460px] p-6" showCloseButton={false} ariaLabel={title} initialFocusRef={cancel}>
      <h2 aria-hidden="true" className="text-[16px] font-semibold text-text-primary">{title}</h2>
      <p className="mt-2 text-[14px] leading-relaxed text-text-secondary">
        Nobody in {name} can read or find it any more: its conversations, the workers’ too, and its files. This can’t be undone. What is on your computer stays.
      </p>
      {error && <p role="alert" className="mt-2 text-[14px] text-status-error">Not deleted: {error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button ref={cancel} type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button type="button" variant="danger" loading={busy} loadingText="Deleting…" onClick={() => void remove()}>Delete for everyone</Button>
      </div>
    </Modal>
  );
}
