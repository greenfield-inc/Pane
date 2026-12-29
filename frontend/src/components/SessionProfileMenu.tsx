import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { agentLabel } from '../../../shared/agents';
import { Check, ChevronRight, RotateCw } from 'lucide-react';
import type { AgentFarmProfileList } from '../../../shared/types/agentFarmProfiles';
import type { OrchestrationSessionSummary } from '../../../shared/types/orchestrationSession';
import { PopoverButton, TerminalPopover } from './terminal/TerminalPopover';
import { ProfileAvatar } from './profiles/ProfileAvatar';
import { Modal, ModalBody, ModalFooter, ModalHeader } from './ui/Modal';
import { Button } from './ui/Button';
import { cn } from '../utils/cn';
import { isImeComposing } from '../utils/ime';
import { filterProfileSwitchChoices, profileSwitchChoices, profileSwitchText, type ProfileSwitchChoice } from '../utils/sessionProfileSwitch';

const readShownHostProfiles = (): Promise<AgentFarmProfileList> => window.electronAPI?.chatTab?.profiles?.() ?? Promise.resolve({ profiles: [] });

/** The Session's computer's Agent Farm profiles, read while a Session's menu is open. */
function useLocalProfiles(open: boolean, readProfiles = readShownHostProfiles): { list?: AgentFarmProfileList; error?: string } | null {
  const [read, setRead] = useState<{ list?: AgentFarmProfileList; error?: string } | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    readProfiles().then(
      list => { if (live) setRead({ list }); },
      (cause: unknown) => { if (live) setRead({ error: cause instanceof Error ? cause.message : 'Pane could not read this computer\'s profiles.' }); },
    );
    return () => { live = false; setRead(null); };
  }, [open, readProfiles]);
  return read;
}

interface SessionProfileMenuItemsProps {
  /** The Session the menu is for; undefined while the menu is closed. */
  session: OrchestrationSessionSummary | undefined;
  /** Why neither item can run here, with what to do instead: both show disabled above it. */
  blocked?: string | null;
  /** The Session's computer, when it is not this one: the submenu says whose profiles it lists. */
  computer?: string;
  /** Reads that computer's profiles where the window may show another one; a stable function. */
  readProfiles?: () => Promise<AgentFarmProfileList>;
  onSwitch: (session: OrchestrationSessionSummary, choice: ProfileSwitchChoice) => void;
  onReload: (session: OrchestrationSessionSummary) => void;
  /** Closes the whole menu. */
  onClose: () => void;
}

/**
 * Switch profile › and Reload profile in a Session's menu (T-63). The submenu opens on hover, click,
 * Return or →, filters as you type, and goes back with ← or Esc.
 */
export function SessionProfileMenuItems({ session, blocked = null, computer, readProfiles, onSwitch, onReload, onClose }: SessionProfileMenuItemsProps) {
  const [submenu, setSubmenu] = useState<{ x: number; y: number; focus: boolean } | null>(null);
  const itemRef = useRef<HTMLButtonElement>(null);
  const blockedId = useId();
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => { if (!session) setSubmenu(null); }, [session]);
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  // The computer can stop taking changes while the list is open (a reconnect): the list goes, and its reason shows.
  useEffect(() => {
    if (!blocked) return;
    clearTimeout(hoverTimer.current);
    if (!submenu) return;
    itemRef.current?.focus();
    setSubmenu(null);
  }, [blocked, submenu]);
  const open = (focus: boolean) => {
    if (blocked) return;
    const bounds = itemRef.current?.getBoundingClientRect();
    if (!bounds) return;
    setSubmenu({ x: bounds.right + 4, y: bounds.top - 6, focus });
  };
  const back = () => { setSubmenu(null); itemRef.current?.focus(); };
  // A profile Agent Farm no longer has can't be reloaded: the person picks one again (T-83 P3).
  const gone = session?.agentProfileGone === true;
  // A Session with a snapshot can always reload it, even one whose lead runs in a terminal (D-9); an Agent
  // Farm terminal lead restarts on its profile (T-171 PR B).
  const reloadable = !!session?.agentProfile || !!session?.agentFarmSnapshot || (!!session?.terminalLead && !session.terminalLead.refused);
  const canReload = reloadable && !gone && !blocked;
  const reloadNote = blocked ? null : !reloadable ? 'no profile' : gone ? 'profile gone' : session?.agentProfileChanged ? null : 'up to date';
  return (<>
    <div role="separator" className="my-1 border-t border-border-primary" />
    <PopoverButton
      ref={itemRef}
      role="menuitem"
      aria-haspopup="menu"
      aria-expanded={submenu !== null}
      // Focusable while unavailable, so arrow keys reach it and its reason is announced.
      aria-disabled={blocked ? true : undefined}
      aria-describedby={blocked ? blockedId : undefined}
      className={cn(blocked && 'cursor-not-allowed')}
      data-testid="session-switch-profile"
      onClick={() => open(true)}
      onMouseEnter={() => { clearTimeout(hoverTimer.current); hoverTimer.current = setTimeout(() => open(false), 120); }}
      onMouseLeave={() => clearTimeout(hoverTimer.current)}
      onKeyDown={event => { if (event.key === 'ArrowRight') { event.preventDefault(); event.stopPropagation(); open(true); } }}
    >
      <span className={cn('flex items-center gap-2', blocked && 'opacity-50')}>
        <span className="flex h-4 w-4 shrink-0 items-center justify-center">
          {session && <ProfileAvatar profileRef={session.agentProfile?.ref} agent={session.agent} size={16} />}
        </span>
        <span className="flex-1">Switch profile</span>
        {gone && !blocked && <span className="text-[11px] text-status-warning" data-testid="session-switch-profile-pick-again">pick again</span>}
        <ChevronRight className="h-3.5 w-3.5 text-text-tertiary" aria-hidden="true" />
      </span>
    </PopoverButton>
    <PopoverButton
      role="menuitem"
      // Focusable while unavailable, so arrow keys reach it and its reason is announced.
      aria-disabled={!canReload}
      aria-describedby={blocked ? blockedId : undefined}
      data-testid="session-reload-profile"
      className={cn(!canReload && 'cursor-not-allowed')}
      onClick={() => { if (session && canReload) { onReload(session); onClose(); } }}
    >
      <span className={cn('flex items-center gap-2', !canReload && 'opacity-50')}>
        <RotateCw className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="flex-1">Reload profile</span>
        {session?.agentProfileChanged
          ? <span className="flex h-3 w-3 items-center justify-center" title="The profile changed since this Session took it"><span className="h-1.5 w-1.5 rounded-full bg-status-warning" /><span className="sr-only">changed</span></span>
          : <span className="text-[11px] text-text-tertiary">{reloadNote}</span>}
      </span>
    </PopoverButton>
    {blocked && <p id={blockedId} data-testid="session-profile-blocked" className="whitespace-normal px-3 pb-1 pl-9 text-[11px] leading-tight text-text-tertiary">{blocked}</p>}
    <div role="separator" className="my-1 border-t border-border-primary" />
    {session && submenu && !blocked && (
      <SwitchProfileSubmenu
        session={session}
        x={submenu.x}
        y={submenu.y}
        flipY={(itemRef.current?.getBoundingClientRect().bottom ?? submenu.y) + 6}
        autoFocus={submenu.focus}
        readProfiles={readProfiles}
        computer={computer}
        onBack={back}
        onPick={choice => { setSubmenu(null); onClose(); onSwitch(session, choice); }}
      />
    )}
  </>);
}

function SwitchProfileSubmenu({ session, x, y, flipY, autoFocus, computer, readProfiles, onBack, onPick }: {
  session: OrchestrationSessionSummary; x: number; y: number; flipY: number; autoFocus: boolean; computer?: string;
  readProfiles?: () => Promise<AgentFarmProfileList>;
  onBack: () => void; onPick: (choice: ProfileSwitchChoice) => void;
}) {
  const read = useLocalProfiles(true, readProfiles);
  const [query, setQuery] = useState('');
  const filterRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const choices = useMemo(() => profileSwitchChoices(session, read?.list?.profiles ?? []), [read, session]);
  const shown = filterProfileSwitchChoices(choices, query);
  const current = session.agentProfile?.ref;
  useEffect(() => { if (autoFocus) filterRef.current?.focus(); }, [autoFocus]);

  const items = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []);
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const list = items();
    const index = list.findIndex(item => item === document.activeElement);
    if (event.key === 'ArrowDown') { event.preventDefault(); (list[index + 1] ?? list[0])?.focus(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); if (index <= 0) filterRef.current?.focus(); else list[index - 1]?.focus(); }
    else if (event.key === 'ArrowLeft' && document.activeElement !== filterRef.current) { event.preventDefault(); onBack(); }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onBack(); }
    else if (event.key === 'Enter' && !isImeComposing(event) && document.activeElement === filterRef.current) {
      event.preventDefault();
      const first = shown.find(choice => choice.ref !== current && !choice.unavailable);
      if (first) onPick(first);
    }
    // Every key stays in the submenu: the Session menu under it moves its own focus on arrows.
    event.stopPropagation();
  };

  let lastGroup: ProfileSwitchChoice['group'] | null = null;
  return (
    <TerminalPopover visible submenu x={x} y={y} flipY={flipY} onClose={onBack} className="w-[300px]">
      <div data-testid="session-switch-profile-menu" onKeyDown={handleKeyDown}>
        <div className="px-1 pb-1.5 pt-1">
          <input
            ref={filterRef}
            type="text"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="Filter profiles"
            aria-label="Filter profiles"
            autoComplete="off"
            spellCheck={false}
            className="h-7 w-full rounded-md border border-border-primary bg-surface-secondary px-2 text-[13px] text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-interactive"
          />
        </div>
        {session.terminalLead?.refused && <p className="px-3 pb-1.5 text-[12px] text-text-tertiary" data-testid="session-switch-profile-terminal">{session.terminalLead.refused} Start a new Session with the profile, or switch this Session to chat first.</p>}
        <div ref={listRef} role="menu" aria-label="Switch profile">
          {shown.map(choice => {
            const heading = !query && choice.group === 'profiles' && lastGroup !== 'profiles';
            lastGroup = choice.group;
            const selected = choice.ref === current;
            const unavailable = selected ? undefined : choice.unavailable;
            return (
              <div key={choice.key}>
                {heading && <>
                  <div role="separator" className="my-1 border-t border-border-primary" />
                  <div role="presentation" className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-[0.04em] text-text-tertiary">Profiles on {computer ?? 'this computer'}</div>
                </>}
                <PopoverButton
                  role="menuitemradio"
                  aria-checked={selected}
                  // Focusable while unavailable, so arrow keys reach it and its reason is announced (T-171 PR B).
                  aria-disabled={unavailable ? true : undefined}
                  title={unavailable}
                  data-testid={`session-switch-choice-${choice.key}`}
                  onClick={() => { if (!selected && !unavailable) onPick(choice); }}
                  className={cn('py-1.5', unavailable && 'cursor-not-allowed')}
                >
                  <span className={cn('flex items-center gap-2', unavailable && 'opacity-50')}>
                    <ProfileAvatar profileRef={choice.avatarRef} agent={choice.agent} size={18} />
                    <span className="flex min-w-0 flex-1 flex-col leading-tight">
                      <span className="truncate text-[13px]">{choice.label}</span>
                      <span className="truncate text-[11px] text-text-tertiary">{choice.detail}</span>
                      {unavailable && <span className="sr-only">{unavailable}</span>}
                    </span>
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center">{selected && <Check className="h-3.5 w-3.5" aria-hidden="true" />}</span>
                  </span>
                </PopoverButton>
              </div>
            );
          })}
          {read === null && <p className="px-3 py-1.5 text-[12px] text-text-tertiary">Reading {computer ?? 'this computer'}'s profiles…</p>}
          {read?.error && <p className="px-3 py-1.5 text-[12px] text-text-tertiary">Profiles unavailable: {read.error}</p>}
          {read !== null && !shown.length && <p className="px-3 py-1.5 text-[12px] text-text-tertiary">No profile matches</p>}
        </div>
      </div>
    </TerminalPopover>
  );
}

/** Asks first when a switch can't keep the conversation (A-2): between Claude and Codex, or Codex profiles. */
export function ProfileSwitchConfirm({ pending, onCancel, onConfirm }: {
  pending: { host: { computer?: string }; session: OrchestrationSessionSummary; choice: ProfileSwitchChoice } | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const text = pending ? profileSwitchText(pending.session, pending.choice, pending.host.computer) : null;
  return (
    <Modal isOpen={pending !== null} onClose={onCancel} size="sm" ariaLabel={text?.confirmTitle ?? 'Switch profile'}>
      <ModalHeader title={text?.confirmTitle ?? ''} />
      <ModalBody>
        <div className="space-y-2 text-sm text-text-secondary" data-testid="profile-switch-confirm">
          <p>{text?.confirmReason}</p>
          {text?.confirmWhere && <p>{text.confirmWhere}</p>}
          <p>Same Session, folder and Panes.</p>
        </div>
      </ModalBody>
      <ModalFooter>
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="button" autoFocus onClick={onConfirm}>Switch</Button>
      </ModalFooter>
    </Modal>
  );
}

/**
 * The amber dot on a Session row whose profile changed since it took it: Reload profile takes the new
 * one. A profile Agent Farm no longer has gets a red dot that asks the person to pick one again (T-83 P3).
 */
export function ProfileChangedDot({ session }: { session: Pick<OrchestrationSessionSummary, 'agentProfileChanged' | 'agentProfileGone' | 'usageLimits'> }) {
  const limits = session.usageLimits?.filter(limit => !limit.resetAt || limit.resetAt > Date.now());
  return <>
    {limits?.length ? <span className="shrink-0 rounded bg-status-warning/10 px-1 text-xs text-status-warning" title={limits.map(limit =>
      `${agentLabel(limit.agent)} usage limit${limit.resetAt ? `, resets ${new Date(limit.resetAt).toLocaleString()}` : ''}`).join('\n')}>
      Limit
    </span> : null}
    <ProfileStatus session={session} />
  </>;
}

function ProfileStatus({ session }: { session: Pick<OrchestrationSessionSummary, 'agentProfileChanged' | 'agentProfileGone'> }) {
  if (session.agentProfileGone) {
    return (
      <span className="pointer-events-none flex h-3 w-3 flex-shrink-0 items-center justify-center" data-testid="session-profile-gone" title="Profile gone from Agent Farm: right-click › Switch profile to pick one again">
        <span className="h-1.5 w-1.5 rounded-full bg-status-error" aria-hidden="true" />
        <span className="sr-only">Profile gone: pick one again</span>
      </span>
    );
  }
  if (!session.agentProfileChanged) return null;
  return (
    <span className="pointer-events-none flex h-3 w-3 flex-shrink-0 items-center justify-center" data-testid="session-profile-changed" title="Profile changed: right-click › Reload profile">
      <span className="h-1.5 w-1.5 rounded-full bg-status-warning" aria-hidden="true" />
      <span className="sr-only">Profile changed</span>
    </span>
  );
}
