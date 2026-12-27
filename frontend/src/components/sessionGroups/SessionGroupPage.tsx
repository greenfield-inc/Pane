import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, Cloud, KeyRound, MoreHorizontal, Pencil, Plus, SmilePlus, Trash2 } from 'lucide-react';
import type { SessionGroup } from '../../../../shared/types/sessionGroups';
import { usePaneSecrets } from '../../hooks/usePaneSecrets';
import { offerToDelete, stoppedBy, useOrganizationName, usePaneCloudStore } from '../../stores/paneCloudStore';
import { useCoveredMainArea, useLeaveMainAreaPage } from '../../hooks/useMainAreaPage';
import { groupNameTaken, useSessionGroupsStore } from '../../stores/sessionGroupsStore';
import { isImeComposing } from '../../utils/ime';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { requestOpenNewSession } from '../../utils/openNewSession';
import { secretsOfGroup } from '../secrets/secretGroups';
import { Button } from '../ui/Button';
import { Dropdown } from '../ui/Dropdown';
import { Modal } from '../ui/Modal';
import { useAutosave } from './groupEdits';
import { cloudSummary, GroupCloud } from './GroupCloud';
import { GroupIcon } from './GroupIcon';
import { GroupSecrets } from './GroupSecrets';
import { IconPicker } from './IconPicker';
import { useGroupCounts, useListedSessions } from './useGroupCounts';

// The editor is loaded only when a group's page opens.
const InstructionsEditor = lazy(() => import('./InstructionsEditor'));

/** The open group's page, over the main area. */
export function SessionGroupPage() {
  const group = useSessionGroupsStore(state => state.groups.find(item => item.id === state.pageGroupId));
  return group ? <CoveringPage key={group.id} group={group} /> : null;
}

function CoveringPage({ group }: { group: SessionGroup }) {
  const host = useCoveredMainArea();
  return host && createPortal(<GroupPage group={group} />, host);
}

const plural = (count: number) => `${count} Session${count === 1 ? '' : 's'}`;
const HEADER_BUTTON = 'inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-[13px] font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive';

/** One line under a group's name: what is set, opening its details beside the page. */
function SummaryRow({ icon: Icon, label, summary, open, onToggle }: { icon: typeof KeyRound; label: string; summary: string; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" aria-expanded={open} onClick={onToggle}
      className={`-mx-2 flex h-8 w-[calc(100%+16px)] items-center gap-2 rounded-md px-2 text-left text-[14px] hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive ${open ? 'bg-surface-hover' : ''}`}>
      <Icon className="h-4 w-4 shrink-0 text-text-tertiary" aria-hidden="true" />
      <span className="w-[100px] shrink-0 text-text-secondary">{label}</span>
      <span className="min-w-0 flex-1 truncate text-text-primary">{summary}</span>
      <ChevronRight className="h-4 w-4 shrink-0 text-text-tertiary" aria-hidden="true" />
    </button>
  );
}

function secretsSummary(own: number, shared: number): string {
  if (own + shared === 0) return 'None yet';
  return own > 0 ? `${own} for this group, ${shared} shared` : `${shared} shared`;
}

function GroupPage({ group }: { group: SessionGroup }) {
  const groups = useSessionGroupsStore(state => state.groups);
  const { openPage, choose, remove } = useSessionGroupsStore.getState();
  const counts = useGroupCounts().get(group.id) ?? { sessions: 0, waiting: 0 };
  const { draft, status, error, save } = useAutosave(group.id);
  const [name, setName] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const cloud = usePaneCloudStore(state => state.cloud?.available ? state.cloud : null);
  const nameOf = useOrganizationName();
  const asking = usePaneCloudStore(state => state.question !== null);
  const ofThisGroup = useListedSessions().filter(({ session }) => session.groupId === group.id);
  const listed = ofThisGroup.filter(({ session }) => !session.archived);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [iconButton, setIconButton] = useState<HTMLButtonElement | null>(null);
  const secrets = usePaneSecrets();
  const [beside, setBeside] = useState<'cloud' | 'secrets' | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const nameBefore = useRef(group.name);
  const taken = name === null ? null : groupNameTaken(groups, name, group.id);

  // The instructions last typed here. When the saved ones differ with nothing typed since, they were
  // changed elsewhere (another computer, runpane) and the editor opens them afresh.
  const saved = group.instructions ?? '';
  const typed = useRef(draft.instructions ?? saved);
  const [opened, setOpened] = useState({ value: typed.current, version: 0 });
  const unsaved = draft.instructions !== undefined;
  useEffect(() => {
    if (unsaved || saved === typed.current) return;
    typed.current = saved;
    setOpened(current => ({ value: saved, version: current.version + 1 }));
  }, [saved, unsaved]);

  const close = () => openPage(null);
  const to = group.save?.to ?? null;
  const closeBeside = () => { setBeside(null); pageRef.current?.focus({ preventScroll: true }); };
  const ofGroup = secrets.overview && secretsOfGroup(secrets.overview, group.id);
  useLeaveMainAreaPage({ onClose: close, escapeBlocked: picking || menuOpen || asking || deleting });
  useEffect(() => {
    // With instructions to read, the page itself takes focus, so Esc reaches it.
    if (typed.current) pageRef.current?.focus({ preventScroll: true });
  }, []);

  const rename = (next: string) => {
    setName(next);
    if (next.trim() && !groupNameTaken(groups, next, group.id)) save({ name: next.trim() });
  };
  const startSession = () => { choose(group.id); close(); requestOpenNewSession(); };
  const deleteGroup = () => {
    setDeleteError(null);
    const stopped = stoppedBy(ofThisGroup, null);
    remove(group.id).then(() => offerToDelete(stopped)).catch(cause => setDeleteError(ipcErrorMessage(cause, 'The group was not deleted.')));
  };

  return (
    <div ref={pageRef} tabIndex={-1} role="region" aria-label={`${group.name} group`} data-testid="session-group-page"
      className="absolute inset-0 z-20 flex bg-bg-primary focus:outline-none"
      onKeyDown={event => {
        // A menu or dialog the page opened is drawn elsewhere in the document, and takes its own Esc.
        const onPage = event.target instanceof Node && event.currentTarget.contains(event.target);
        if (event.key === 'Escape' && onPage && !event.defaultPrevented && !isImeComposing(event)) (beside ? closeBeside : close)();
      }}>
      <div className="min-w-0 flex-1 overflow-y-auto">
      <header className="sticky top-0 z-10 flex h-14 items-center justify-end gap-1.5 px-4">
        <span role="status" className="mr-1 text-[13px] text-text-tertiary">{status === 'saving' ? 'Saving…' : status === 'saved' && !error ? 'Saved' : ''}</span>
        <button type="button" onClick={startSession} className={`${HEADER_BUTTON} needs-full-access`}><Plus className="h-4 w-4" aria-hidden="true" />New Session</button>
        <Dropdown position="bottom-right" width="sm" menuLabel="Group actions" onOpenChange={setMenuOpen}
          items={[
            { id: 'icon', label: 'Change icon', icon: SmilePlus, onClick: () => setPicking(true) },
            { id: 'rename', label: 'Rename', icon: Pencil, onClick: () => requestAnimationFrame(() => nameRef.current?.select()) },
            { id: 'delete', label: 'Delete group…', icon: Trash2, variant: 'danger', separatorBefore: true, onClick: () => setDeleting(true) },
          ]}
          trigger={<button type="button" aria-label="Group actions" className={`${HEADER_BUTTON} w-8 aria-expanded:bg-surface-hover`}><MoreHorizontal className="h-4 w-4" aria-hidden="true" /></button>} />
      </header>
      <div className="mx-auto max-w-[780px] px-10 pb-24 pt-7">
        <button ref={setIconButton} type="button" aria-label="Change icon" aria-expanded={picking} onClick={() => setPicking(open => !open)}
          className="-ml-1 flex h-[66px] min-w-[66px] items-center justify-center rounded-lg p-1 hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
          <GroupIcon group={group} size={58} />
        </button>
        <input ref={nameRef} aria-label="Group name" aria-invalid={Boolean(taken)} value={name ?? draft.name ?? group.name} onChange={event => rename(event.target.value)}
          // Left empty or taken, the name goes back to what it was.
          onFocus={() => { nameBefore.current = group.name; }}
          onBlur={() => {
            if (name !== null && (!name.trim() || taken)) save({ name: nameBefore.current });
            setName(null);
          }}
          onKeyDown={event => {
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape') { event.preventDefault(); event.currentTarget.blur(); }
          }}
          className="mt-4 block w-full bg-transparent text-[34px] font-bold leading-[1.25] tracking-[-0.02em] text-text-primary focus:outline-none" />
        {taken && <p role="alert" className="mt-1 text-[14px] text-status-error">{taken}</p>}
        <input aria-label="Description" placeholder="Add a description" value={draft.description ?? group.description ?? ''} onChange={event => save({ description: event.target.value })}
          className="mt-1 block w-full bg-transparent text-[16px] text-text-secondary placeholder:text-text-tertiary focus:outline-none" />
        <p className="mt-3.5 flex items-center gap-4 text-[14px] text-text-tertiary">
          {counts.sessions ? plural(counts.sessions) : 'No Sessions yet'}
          {counts.waiting > 0 && <span className="flex items-center gap-2"><span aria-hidden="true" className="h-[7px] w-[7px] rounded-full bg-status-warning" />{counts.waiting} waiting on you</span>}
        </p>
        {error && <p role="alert" className="mt-3 text-[14px] text-status-error">{error}</p>}
        {(cloud || ofGroup) && (
          <div className="mt-6">
            {cloud && <SummaryRow icon={Cloud} label="Pane Cloud" summary={cloudSummary(to, to ? nameOf(to) : '', cloud, listed)} open={beside === 'cloud'} onToggle={() => setBeside(beside === 'cloud' ? null : 'cloud')} />}
            {ofGroup && <SummaryRow icon={KeyRound} label="Secrets" summary={secretsSummary(ofGroup.own.length, ofGroup.shared.length)} open={beside === 'secrets'} onToggle={() => setBeside(beside === 'secrets' ? null : 'secrets')} />}
          </div>
        )}
        <div className="mb-4 mt-9 flex items-baseline gap-2.5">
          <h2 className="text-[14px] font-semibold text-text-primary">Instructions</h2>
          <p className="text-[14px] text-text-tertiary">{(draft.instructions ?? saved) ? '' : 'Optional. '}Each Session&rsquo;s agent reads these when it starts.</p>
        </div>
        <Suspense fallback={null}>
          <InstructionsEditor key={opened.version} value={opened.value} autoFocus={!opened.value && opened.version === 0}
            onChange={instructions => { typed.current = instructions; save({ instructions }); }} />
        </Suspense>
      </div>
      </div>
      {beside === 'cloud' && cloud && <GroupCloud group={group} cloud={cloud} sessions={listed} onClose={closeBeside} onLeave={close} />}
      {beside === 'secrets' && <GroupSecrets group={group} overview={secrets.overview} error={secrets.error} run={secrets.run} onClose={closeBeside} />}
      {picking && iconButton && <IconPicker group={group} anchor={iconButton} side="right" onChange={save} onClose={() => setPicking(false)} />}
      <Modal isOpen={deleting} onClose={() => setDeleting(false)} className="max-w-[420px] p-6" showCloseButton={false} ariaLabel={`Delete ${group.name}?`}>
        <h2 aria-hidden="true" className="text-[16px] font-semibold text-text-primary">Delete {group.name}?</h2>
        <p className="mt-2 text-[14px] leading-relaxed text-text-secondary">
          {counts.sessions > 0 && `Its ${plural(counts.sessions)} ${counts.sessions === 1 ? 'stays' : 'stay'}, in no group. `}Its instructions are deleted on every computer.
        </p>
        {deleteError && <p role="alert" className="mt-2 text-[14px] text-status-error">{deleteError}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setDeleting(false)}>Cancel</Button>
          <Button type="button" variant="danger" onClick={deleteGroup}>Delete group</Button>
        </div>
      </Modal>
    </div>
  );
}
