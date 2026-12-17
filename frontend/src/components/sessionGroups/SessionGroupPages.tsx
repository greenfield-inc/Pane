import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight, Image as ImageIcon, MoreHorizontal, Pencil, Plus, X } from 'lucide-react';
import { SESSION_GROUP_COLORS, type SessionGroup, type SessionGroupIcon, type SessionGroupInput } from '../../../../shared/types/sessionGroups';
import { useSessionGroupsStore } from '../../stores/sessionGroupsStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { sessionWaitingCount, useNotifyStore } from '../../stores/notifyStore';
import { useSessionMachineScope } from '../../stores/todosStore';
import { useMainAreaHost } from '../createNew/mainAreaHostStore';
import { requestOpenNewSession } from '../../utils/openNewSession';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { MarkdownPreview } from '../MarkdownPreview';
import { Button } from '../ui/Button';
import { cn } from '../../utils/cn';
import { GroupIcon } from './GroupIcon';

const INSTRUCTIONS_NOTE = "Each Session's agent reads this when it starts. Its workers get what it passes on.";

/** The group's details (the right sidebar) or its edit page, drawn over the main area. */
export function SessionGroupPages() {
  const page = useSessionGroupsStore(state => state.page);
  const host = useMainAreaHost(state => state.host);
  if (!page || !host) return null;
  return createPortal(page.kind === 'details' ? <GroupDetails groupId={page.groupId} /> : <GroupEditor key={page.groupId ?? 'new'} groupId={page.groupId} />, host);
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function GroupDetails({ groupId }: { groupId: string }) {
  const group = useSessionGroupsStore(state => state.groups.find(item => item.id === groupId));
  const { openPage, choose } = useSessionGroupsStore.getState();
  const sessions = useOrchestrationSessionStore(state => state.sessions);
  const snapshot = useNotifyStore(state => state.snapshot);
  const machineScope = useSessionMachineScope();
  const [showAll, setShowAll] = useState(false);
  const counts = useMemo(() => {
    const members = sessions.filter(session => session.groupId === groupId && !session.archived);
    return {
      total: members.length,
      waiting: members.reduce((sum, session) => sum + sessionWaitingCount(snapshot, session.id, machineScope), 0),
      snoozed: members.filter(session => session.snooze).length,
    };
  }, [sessions, groupId, snapshot, machineScope]);
  if (!group) return null;
  const instructions = group.instructions?.trim() ?? '';
  const long = instructions.split('\n').length > 14;
  return (
    <aside className="absolute inset-y-0 right-0 z-20 flex w-[340px] flex-col overflow-y-auto border-l border-border-primary bg-bg-primary px-5 py-4" aria-label={`${group.name} details`} data-testid="session-group-details">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-text-tertiary">Group</span>
        <span className="flex items-center gap-1">
          <button type="button" aria-label="Edit group" onClick={() => openPage({ kind: 'edit', groupId })} className="rounded p-1 text-text-tertiary hover:bg-surface-hover hover:text-text-primary"><MoreHorizontal className="h-4 w-4" /></button>
          <button type="button" aria-label="Close details" onClick={() => openPage(null)} className="rounded p-1 text-text-tertiary hover:bg-surface-hover hover:text-text-primary"><X className="h-4 w-4" /></button>
        </span>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <GroupIcon group={group} size={44} />
        <div className="min-w-0">
          <h2 className="truncate text-[17px] font-semibold text-text-primary">{group.name}</h2>
          <p className="text-[13px] text-text-secondary">{[plural(counts.total, 'Session'), counts.waiting > 0 && `${counts.waiting} waiting`, counts.snoozed > 0 && `${counts.snoozed} snoozed`].filter(Boolean).join(' · ')}</p>
        </div>
      </div>
      {group.description && <p className="mt-3 text-[13px] leading-relaxed text-text-secondary">{group.description}</p>}
      <div className="mt-3 flex flex-wrap gap-2 border-b border-border-primary pb-4">
        <Button size="sm" variant="secondary" onClick={() => openPage({ kind: 'edit', groupId })}><Pencil className="mr-1.5 h-3.5 w-3.5" />Edit group</Button>
        <Button size="sm" variant="secondary" onClick={() => { choose(groupId); requestOpenNewSession(); }}><Plus className="mr-1.5 h-3.5 w-3.5" />New Session here</Button>
      </div>
      <h3 className="mt-4 text-[11px] font-semibold uppercase tracking-[0.08em] text-text-tertiary">Instructions</h3>
      {instructions
        ? (
          <div className={cn('relative mt-2 text-[13px]', long && !showAll && 'max-h-[360px] overflow-hidden')}>
            <MarkdownPreview content={instructions} />
          </div>
        )
        : <p className="mt-2 text-[13px] text-text-tertiary">None yet. Add them from Edit group.</p>}
      {long && <button type="button" onClick={() => setShowAll(value => !value)} className="mt-2 self-start text-[13px] text-interactive hover:underline">{showAll ? 'Show less' : 'Show all'}</button>}
      <p className="mt-3 text-[12px] text-text-tertiary">{INSTRUCTIONS_NOTE}</p>
    </aside>
  );
}

type IconKind = SessionGroupIcon['kind'];

function GroupEditor({ groupId }: { groupId: string | null }) {
  const existing = useSessionGroupsStore(state => groupId ? state.groups.find(item => item.id === groupId) : undefined);
  const groupCount = useSessionGroupsStore(state => state.groups.length);
  const { create, update, openPage, choose } = useSessionGroupsStore.getState();
  const [name, setName] = useState(existing?.name ?? '');
  const [description, setDescription] = useState(existing?.description ?? '');
  const [instructions, setInstructions] = useState(existing?.instructions ?? '');
  const [color] = useState(existing?.color ?? SESSION_GROUP_COLORS[groupCount % SESSION_GROUP_COLORS.length]);
  const [kind, setKind] = useState<IconKind>(existing?.icon.kind ?? 'letter');
  const [letter, setLetter] = useState(existing?.icon.kind === 'letter' ? existing.icon.letter : '');
  const [emoji, setEmoji] = useState(existing?.icon.kind === 'emoji' ? existing.icon.emoji : '');
  const [image, setImage] = useState(existing?.icon.kind === 'image' ? existing.icon.dataUrl : '');
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const savedId = useRef<string | null>(groupId);

  const icon: SessionGroupIcon | undefined = kind === 'image' && image
    ? { kind: 'image', dataUrl: image }
    : kind === 'emoji' && emoji.trim()
      ? { kind: 'emoji', emoji: emoji.trim() }
      : letter.trim() ? { kind: 'letter', letter: letter.trim().slice(0, 2).toUpperCase() } : undefined;
  const preview: Pick<SessionGroup, 'icon' | 'color' | 'name'> = { name, color, icon: icon ?? { kind: 'letter', letter: (name.trim()[0] ?? '?').toUpperCase() } };

  const input = (): SessionGroupInput => ({ name: name.trim(), description: description.trim(), instructions, color, icon });

  // An existing group saves as you type, a moment after you stop.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const id = savedId.current;
    if (!id || !name.trim()) return;
    setState('saving');
    const timer = window.setTimeout(() => {
      void update(id, input())
        .then(() => { setState('saved'); setError(null); })
        .catch(cause => { setState('idle'); setError(ipcErrorMessage(cause, 'The group was not saved.')); });
    }, 600);
    return () => window.clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-deps -- saves on any field change; input() reads them all
  }, [name, description, instructions, kind, letter, emoji, image]);

  const done = async () => {
    if (!name.trim()) { setError('Give the group a name.'); return; }
    try {
      if (savedId.current) await update(savedId.current, input());
      else {
        const group = await create(input());
        savedId.current = group.id;
        choose(group.id);
      }
      openPage(null);
    } catch (cause) {
      setError(ipcErrorMessage(cause, 'The group was not saved.'));
    }
  };

  const chooseFile = (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|svg\+xml)$/.test(file.type)) { setError('Choose a PNG, JPG or SVG.'); return; }
    void squareIcon(file)
      .then(dataUrl => { setImage(dataUrl); setKind('image'); setError(null); })
      .catch(() => setError('Pane could not read that image. Choose a PNG, JPG or SVG.'));
  };

  const field = 'w-full rounded-md border border-border-primary bg-surface-primary px-3 py-2 text-[14px] text-text-primary focus:outline-none focus:ring-2 focus:ring-interactive';
  const label = 'mb-1.5 block text-[13px] font-medium text-text-secondary';

  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-bg-primary" role="region" aria-label="Edit group" data-testid="session-group-editor"
      onKeyDown={event => { if (event.key === 'Escape') openPage(null); }}>
      <header className="flex items-center gap-2 border-b border-border-primary px-6 py-3">
        <GroupIcon group={preview} size={24} />
        <span className="text-[15px] font-semibold text-text-primary">{name.trim() || 'New group'}</span>
        <ChevronRight className="h-4 w-4 text-text-tertiary" />
        <span className="text-[15px] text-text-secondary">Group instructions</span>
        <span className="ml-auto text-[13px] text-text-tertiary" aria-live="polite">{state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : ''}</span>
        <Button size="sm" onClick={() => void done()}>{savedId.current ? 'Done' : 'Create group'}</Button>
      </header>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto grid max-w-[1040px] grid-cols-1 gap-8 px-8 py-8 lg:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
          <div className="flex flex-col gap-5">
            <div>
              <label className={label} htmlFor="group-name">Name</label>
              <input id="group-name" autoFocus className={field} value={name} onChange={event => setName(event.target.value)} placeholder="Storefront" />
            </div>
            <div>
              <span className={label}>Icon</span>
              <div className="flex items-center gap-3">
                <GroupIcon group={preview} size={40} />
                <div className="inline-flex rounded-md bg-surface-secondary p-0.5" role="radiogroup" aria-label="Icon kind">
                  {(['letter', 'emoji', 'image'] as const).map(option => (
                    <button key={option} type="button" role="radio" aria-checked={kind === option} onClick={() => setKind(option)}
                      className={cn('rounded px-3 py-1 text-[13px] capitalize', kind === option ? 'bg-surface-primary text-text-primary shadow-sm' : 'text-text-secondary hover:text-text-primary')}>
                      {option}
                    </button>
                  ))}
                </div>
              </div>
              <div className="mt-2">
                {kind === 'letter' && <input aria-label="Letter" className={cn(field, 'w-24')} maxLength={2} value={letter} placeholder={(name.trim()[0] ?? 'S').toUpperCase()} onChange={event => setLetter(event.target.value)} />}
                {kind === 'emoji' && <input aria-label="Emoji" className={cn(field, 'w-24')} value={emoji} placeholder="🏡" onChange={event => setEmoji(event.target.value)} />}
                {kind === 'image' && (
                  <>
                    <Button size="sm" variant="secondary" onClick={() => fileRef.current?.click()}><ImageIcon className="mr-1.5 h-3.5 w-3.5" />Choose…</Button>
                    <p className="mt-1.5 text-[12px] text-text-tertiary">PNG, JPG or SVG. Pane crops it square and shrinks it to 256 px.</p>
                    <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/svg+xml" className="hidden" onChange={event => chooseFile(event.target.files?.[0])} />
                  </>
                )}
              </div>
            </div>
            <div>
              <label className={label} htmlFor="group-description">Description</label>
              <textarea id="group-description" rows={3} className={field} value={description} onChange={event => setDescription(event.target.value)} placeholder="What this group is for" />
            </div>
            {error && <p role="alert" className="text-[13px] text-status-error">{error}</p>}
          </div>
          <div className="flex min-h-[420px] flex-col">
            <div className="mb-1.5 flex items-center gap-2">
              <span className="text-[13px] font-medium text-text-secondary">Instructions</span>
              <span className="text-[12px] text-text-tertiary">Markdown</span>
              <div className="ml-auto inline-flex rounded-md bg-surface-secondary p-0.5">
                {(['write', 'preview'] as const).map(option => (
                  <button key={option} type="button" aria-pressed={tab === option} onClick={() => setTab(option)}
                    className={cn('rounded px-3 py-1 text-[13px] capitalize', tab === option ? 'bg-surface-primary text-text-primary shadow-sm' : 'text-text-secondary hover:text-text-primary')}>
                    {option}
                  </button>
                ))}
              </div>
            </div>
            {tab === 'write'
              ? <textarea aria-label="Instructions" className={cn(field, 'flex-1 resize-none font-mono text-[13px] leading-relaxed')} value={instructions} onChange={event => setInstructions(event.target.value)} placeholder={'# Storefront\n\nHow to work here…'} />
              : <div className="flex-1 overflow-y-auto rounded-md border border-border-primary px-4 py-3 text-[14px]"><MarkdownPreview content={instructions || '_Nothing yet._'} /></div>}
            <p className="mt-2 text-[12px] text-text-tertiary">{INSTRUCTIONS_NOTE}</p>
          </div>
        </div>
      </div>
    </div>
  );
}

const ICON_PIXELS = 256;

/** A picture as a group icon: an SVG as it is; a PNG or JPG cropped to its centre square and shrunk to 256 px. */
async function squareIcon(file: File): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('unreadable'));
    reader.readAsDataURL(file);
  });
  if (file.type === 'image/svg+xml') return dataUrl;
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  const side = Math.min(image.naturalWidth, image.naturalHeight);
  const size = Math.min(side, ICON_PIXELS);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('no canvas');
  context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, size, size);
  return canvas.toDataURL('image/png');
}
