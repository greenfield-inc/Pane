import { RemoteMemberRow } from '../RemoteMemberRow';
import { SessionApprovalsCount, SessionRowCounts } from '../approvals/ApprovalsCount';
import { flushSync } from 'react-dom';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, ArrowRightLeft, Check, ChevronDown, ChevronRight, Moon, MoreHorizontal, Pause, Pencil, Pin, Play, Plus, RefreshCw, Sun, X } from 'lucide-react';
import { TriggerMark, TriggerMenuItem } from '../triggers/TriggerMark';
import { runPauseAction } from '../../utils/pause';
import { sessionTimerCall } from '../triggers/triggerView';
import { useSnoozeBox } from '../sessionSnooze/SnoozeBox';
import { SessionActivityCount, SessionActivityIcon, WorkingPaneNames } from '../SessionActivity';
import { ProfileAvatar } from '../profiles/ProfileAvatar';
import { isProfilesEnabled, useConfigStore } from '../../stores/configStore';
import { SessionProfileMenuItems } from '../SessionProfileMenu';
import { useSessionProfileChange } from '../../hooks/useSessionProfileChange';
import { machineProfileHost, profileChangeBlockedReason } from '../../utils/sessionProfileHost';
import { readProfiles } from '../../utils/newOnMachine';
import { showActionError, useErrorStore } from '../../stores/errorStore';
import { LOCAL_MACHINE_ID } from '../../../../shared/types/machineConnections';
import { LEGACY_ORCHESTRATION_SESSION_ID } from '../../../../shared/types/orchestrationSession';
import { SessionAccountMenuItem } from '../SessionAccountMenu';
import { SessionName } from '../SessionName';
import { Button } from '../ui/Button';
import { PopoverButton, TerminalPopover } from '../terminal/TerminalPopover';
import { RenameDialog } from '../CompactSessionMenu';
import { PermissionDialog } from '../PermissionDialog';
import { SessionSwitchMenuItem, SessionSwitchToChatDialog, useSessionSwitchPreview } from '../SessionSwitchToChat';
import { MoveSessionToHostDialog, type MoveSessionTarget } from '../MoveSessionToHostDialog';
import { useMoveToHostBlockedReason } from '../../hooks/useMoveToHostBlockedReason';
import { useOnlyChatTabs } from '../../hooks/useOnlyChatTabs';
import type { SessionChatSwitchPreview } from '../../../../shared/types/chatTab';
import { MachineMark, MachineRowMark, machineMarkTitle, type MarkOutage } from './MachineMark';
import { machineBarStyle } from './machineBar';
import { Tooltip } from '../ui/Tooltip';
import { machineLetter } from '../../../../shared/utils/machineMarks';
import {
  ApprovalsNavRow,
  SessionRowContent,
} from '../ProjectSessionList';
import { TodosNavRow } from '../todos/TodosNavRow';
import { ProfilesNavRow } from '../profiles/ProfilesNavRow';
import { SidebarSectionHeader } from '../SidebarSectionHeader';
import { SIDEBAR_ROW } from '../sidebarRow';
import { paneIconColor } from '../../utils/paneIconColor';
import { IN_GROUPS_OPEN, offlineStart, outageKey, useAllMachinesStore } from '../../stores/allMachinesStore';
import { useAllMachinesTree } from '../../hooks/useAllMachinesTree';
import { useLeaveMainAreaPage } from '../../hooks/useMainAreaPage';
import { useNavigationStore } from '../../stores/navigationStore';
import { useSessionStore } from '../../stores/sessionStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { commandOnMachine, openOnMachine, runOnMachine } from '../../utils/machineRowActions';
import { sessionCursorAttributes, useRowShowsInstantly, useWindowMachineId } from '../../services/sessionCursor';
import { engageRemoteSession, useRemoteEngage } from '../../services/remoteEngage';
import { followMachineMirror } from '../../stores/machineMirrorStore';
import { confirmMachineArchive } from '../archiveConfirm';
import { foldAwayRows, savedOrderAfterMove, type AllMachinesPane, type AllMachinesSession, type MachineRef, type OutagePhase } from '../../utils/allMachinesTree';
import { AllInGroupsNote, EmptyGroupNote } from '../sessionGroups/EmptyGroupNote';
import { MoveToGroupItem, MoveToGroupList } from '../sessionGroups/MoveToGroup';
import { GroupMark } from '../sessionGroups/GroupMark';
import { listForTile, type SessionGroup } from '../../../../shared/types/sessionGroups';
import { moveSessionsToGroup } from '../../stores/groupMoveStore';
import { useChosenGroupId, useOffersGroups, useTileGroups } from '../../stores/sessionGroupsStore';
import { startMachineSessionDrag, type MachineSessionRef } from '../../utils/sessionDrag';
import { useRowSelection } from '../../hooks/useRowSelection';
import { DropLine, useRowReorder, type ReorderList, type RowReorder } from '../../hooks/useRowReorder';
import { cn } from '../../utils/cn';
import { useOpensResuming, useSessionRowNotes } from '../../hooks/useRowNotes';
import { memberNote, notesAreBold, paneRowNotes, spokenRow, type RowNote } from '../../utils/rowNotes';
import { panesRowState } from '../../utils/paneRowState';
import { RowNoteIcons, RowNotesTooltip } from '../RowNotes';
import { paneWaitingCount, useNotifyStore } from '../../stores/notifyStore';
import { usePanelStore } from '../../stores/panelStore';
import { formatClock, formatOfflineSince } from '../../utils/offlineSince';

/** A row goes gray once its machine has been away for five minutes; until then only its mark pulses. */
const isGray = (outage: OutagePhase | null) => outage === 'offline' || outage === 'away';

/** What a row's mark says of its machine's outage: a machine away long enough to fold still reads offline. */
const markOutage = (outage: OutagePhase | null): MarkOutage | null => (outage === 'away' ? 'offline' : outage);

/**
 * A machine offline for 15 minutes or more: one quiet line in place of its rows, which open under
 * it on a click and return to their own places by themselves when the machine answers again. Its
 * Sessions fold into a line at the foot of the list; its Panes into a line at the foot of each
 * project they are in (`project`).
 */
export function AwayMachineLine({ machine, since, count, noun, project, expanded, onToggle, children }: {
  machine: MachineRef;
  /** When it was last heard from. */
  since: string | null;
  /** How many rows it folds, and what they are. */
  count: number;
  noun: 'Session' | 'Pane';
  /** The project whose Panes these are; absent for the Sessions line. */
  project?: { key: string; name: string };
  expanded: boolean;
  onToggle: () => void;
  /** Its rows, shown while expanded. */
  children?: React.ReactNode;
}) {
  const offlineSince = `offline since ${formatOfflineSince(since)}`;
  const folds = `${count} ${count === 1 ? noun : `${noun}s`}`;
  return (
    <div data-testid={project ? 'all-machines-away-panes' : 'all-machines-away'} data-machine={machine.id}>
      <button
        type="button"
        data-sidebar-item
        data-sidebar-key={`machine-away-${machine.id}${project ? `-${project.key}` : ''}`}
        onClick={onToggle}
        aria-expanded={expanded}
        aria-label={`${expanded ? 'Collapse' : 'Expand'} ${machine.name}${project ? ` in ${project.name}` : ''}, ${offlineSince}, ${folds}`}
        className={cn(
          'mx-2 flex min-h-7 w-[calc(100%-1rem)] items-center gap-1.5 rounded-md py-0.5 pr-2 text-left text-text-tertiary transition-colors hover:bg-surface-hover hover:text-text-secondary focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-interactive',
          // Under a project the line starts where its Pane rows do.
          project ? 'pl-5' : 'pl-1',
        )}
      >
        <span className="flex h-5 w-5 flex-shrink-0 items-center justify-center">
          {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        </span>
        <span className="min-w-0 flex-1 truncate text-[12px]">{machine.name} · {offlineSince} · {folds}</span>
        <MachineMark letters={machine.letters} slot={machine.slot} size="row" presence="struck" />
      </button>
      {expanded && children}
    </div>
  );
}

const retryMachine = (machineId: string) => void window.electronAPI.machines.retry(machineId).catch(() => undefined);

/** A machine that stopped answering: its rows stay, gray, and Retry reconnects it now. × hides the banner until it answers and drops again. */
export function MachineOfflineBanner({ machine, since, onRetry, onDismiss }: { machine: MachineRef; since: string | null; onRetry: () => void; onDismiss: () => void }) {
  return (
    <div role="status" className="mx-2 mt-2 flex items-center gap-2.5 rounded-md border border-border-primary bg-surface-primary px-2.5 py-2">
      <MachineMark letters={machine.letters} slot={machine.slot} presence="dimmed" size="md" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12px] font-semibold text-text-primary">{machine.name} went offline at {formatClock(since)}</p>
        <p className="truncate text-[11px] text-text-tertiary">Its rows are from then.</p>
      </div>
      <div className="flex flex-none flex-col items-end gap-0.5 self-stretch">
        <Tooltip content="Dismiss" side="bottom" describe={false}>
          <button
            type="button"
            aria-label={`Dismiss: ${machine.name} went offline`}
            onClick={onDismiss}
            className="-mr-1 -mt-1 flex h-[18px] w-[18px] items-center justify-center rounded text-text-tertiary hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </Tooltip>
        <button
          type="button"
          onClick={onRetry}
          className="-mb-1 mt-auto rounded px-1.5 py-0.5 text-[12px] font-semibold text-status-error hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive"
        >
          Retry
        </button>
      </div>
    </div>
  );
}

/** What the row's end shows at rest hides for the "…" on hover and keyboard focus. */
const ROW_END_GIVES_WAY = 'group-hover/row:invisible group-has-[[data-row-actions]:focus-visible]/row:invisible';

interface RowMenu {
  x: number;
  y: number;
  machine: MachineRef;
  target: { kind: 'pane'; row: AllMachinesPane } | { kind: 'session'; row: AllMachinesSession };
}

const showProfileError = (error: string | null) => { if (error) useErrorStore.getState().showError({ title: 'Profile not changed', error }); };

/** Pin, rename, permission, profile, move and archive for a row, run on the row's own machine without switching. */
function RowActionsMenu({ menu, onClose: closeMenu, onRename, onMove, onReviewPermission }: {
  menu: RowMenu | null;
  onClose: () => void;
  onRename: (menu: RowMenu) => void;
  /** A Session's Move to machine…, which asks its agent on its own machine to hand it off. */
  onMove: (target: MoveSessionTarget) => void;
  /** Allow opens the permission dialog, which shows what the agent will run. */
  onReviewPermission: (menu: RowMenu) => void;
}) {
  const machineId = menu?.machine.id ?? '';
  const pane = menu?.target.kind === 'pane' ? menu.target.row : null;
  const session = menu?.target.kind === 'session' ? menu.target.row : null;
  const ref = pane ? { kind: 'pane' as const, id: pane.pane.id } : { kind: 'session' as const, id: session?.session.id ?? '' };
  const pinned = pane ? Boolean(pane.pane.isFavorite) : Boolean(session?.session.isPinned);
  const paused = Boolean(pane ? pane.pane.paused : session?.session.paused);
  const noun = pane ? 'Pane' : 'Session';
  const offersGroups = useOffersGroups();
  /** Move to group's list shows in place of the menu's items. */
  const [choosingGroup, setChoosingGroup] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const onClose = () => { setChoosingGroup(false); closeMenu(); };
  const act = (run: () => Promise<void>) => { onClose(); void run(); };
  const permission = pane?.permission ?? null;
  // A Session's own machine says whether any of its terminal agent tabs can switch to chat, and if not, why.
  // The machine the app is on is this window's host, read and turned on like the Sessions sidebar does.
  const onThisMachine = useAllMachinesStore(state => state.entries.find(entry => entry.active)?.id === machineId);
  // Only the machine this window is on says which accounts it has and is signed in to.
  const hereSession = useOrchestrationSessionStore(state => onThisMachine ? state.sessions.find(candidate => candidate.id === session?.session.id) : undefined);
  const switchMenu = useSessionSwitchPreview(onThisMachine ? { kind: 'here' } : { kind: 'machine', machineId }, session?.session.id ?? null, onThisMachine ? 'this machine' : menu?.machine.name || 'that machine');
  // Read from this window's host only, so another machine's Session keeps Pause on.
  const onlyChatTabs = useOnlyChatTabs(onThisMachine ? session?.session : undefined);
  const [switching, setSwitching] = useState<{ machineId: string; sessionName: string; preview: SessionChatSwitchPreview } | null>(null);
  // Where focus was when the menu opened, so Turn on chat tabs, which only closes it, can hand focus back.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => { if (menu) opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }, [menu]);
  // Switch and Reload profile, as the Sessions sidebar offers them with Profiles on (T-63). The legacy Pane Chat has no profile.
  const profiles = useConfigStore(state => isProfilesEnabled(state.config));
  const { requestSwitch, reloadProfile, elements: profileElements } = useSessionProfileChange(showProfileError);
  const machineName = machineId === LOCAL_MACHINE_ID ? 'This computer' : menu?.machine.name ?? 'another computer';
  const profileHost = useMemo(() => machineProfileHost(machineId, machineName), [machineId, machineName]);
  const readMachineProfiles = useCallback(() => readProfiles({ id: machineId, name: machineName }), [machineId, machineName]);
  const profileAnswer = useAllMachinesStore(state => state.machines.find(machine => machine.id === machineId));
  // The row as its machine lists it now, so a profile that changes while the menu is open shows.
  const listedSession = useAllMachinesStore(state => session ? state.snapshots[machineId]?.sessions.find(candidate => candidate.id === session.session.id) : undefined);
  const profileSession = profiles && session && session.session.id !== LEGACY_ORCHESTRATION_SESSION_ID ? listedSession ?? session.session : undefined;
  const moveBlockedReason = useMoveToHostBlockedReason(menu ? { id: machineId, name: menu.machine.name } : undefined);
  return (<>
    <TerminalPopover key={choosingGroup ? 'groups' : 'actions'} visible={menu !== null} x={menu?.x ?? 0} y={menu?.y ?? 0} onClose={onClose} className={cn(profileSession && 'w-60')}>
      <div ref={menuRef} role="menu" aria-label={choosingGroup ? 'Groups' : `${noun} actions`}>
        {session && choosingGroup ? <MoveToGroupList groupId={(listedSession ?? session.session).groupId} onBack={() => {
          flushSync(() => setChoosingGroup(false));
          menuRef.current?.querySelector<HTMLElement>('[data-move-to-group]')?.focus();
        }} onPick={groupId => act(async () => {
          opener.current?.focus();
          const error = await moveSessionsToGroup([{ machineId, sessionId: session.session.id, name: session.session.name }], groupId);
          if (error) useErrorStore.getState().showError({ title: 'Session not moved', error });
        })} /> : <>
        {menu && isGray(menu.target.row.outage) && (
          <>
            <PopoverButton role="menuitem" onClick={() => { retryMachine(machineId); onClose(); }}>
              <span className="flex items-center gap-2"><RefreshCw className="h-4 w-4" />Retry {menu.machine.name}</span>
            </PopoverButton>
            <div className="pane-glass-divider my-1 border-t border-border-primary" />
          </>
        )}
        {permission && (
          <>
            <PopoverButton role="menuitem" onClick={() => { if (menu) onReviewPermission(menu); onClose(); }}>
              <span className="flex items-center gap-2"><Check className="h-4 w-4" />Allow {permission.toolName}…</span>
            </PopoverButton>
            <PopoverButton role="menuitem" onClick={() => act(() => runOnMachine(machineId, { type: 'answer-permission', requestId: permission.id, response: { behavior: 'deny' } }, `Could not deny ${permission.toolName}`))}>
              <span className="flex items-center gap-2"><X className="h-4 w-4" />Deny {permission.toolName}</span>
            </PopoverButton>
            <div className="pane-glass-divider my-1 border-t border-border-primary" />
          </>
        )}
        <PopoverButton role="menuitem" onClick={() => act(() => runOnMachine(machineId, { type: 'pin', target: ref, pinned: !pinned }, `Could not pin or unpin the ${noun}`))}>
          <span className="flex items-center gap-2"><Pin className="h-4 w-4 rotate-45" />{pinned ? 'Unpin' : 'Pin'}</span>
        </PopoverButton>
        <PopoverButton role="menuitem" aria-disabled={onlyChatTabs} title={onlyChatTabs ? 'Pause leaves chat tabs running' : undefined} className={cn(onlyChatTabs && 'cursor-not-allowed')} onClick={() => {
          if (onlyChatTabs) return;
          opener.current?.focus();
          act(() => onThisMachine
            ? runPauseAction(ref, !paused)
            : runOnMachine(machineId, { type: paused ? 'resume' : 'pause', target: ref }, `Could not ${paused ? 'resume' : 'pause'} the ${noun}`));
        }}>
          <span className={cn('flex items-center gap-2', onlyChatTabs && 'opacity-50')}>{paused ? <Play className="h-4 w-4 fill-current" /> : <Pause className="h-4 w-4" />}{paused ? 'Resume' : 'Pause'}{pane ? '' : ' Session'}{onlyChatTabs && <span className="ml-auto text-[11px] text-text-tertiary">only chat tabs</span>}</span>
        </PopoverButton>
        {session && (session.session.snooze ? (
          <PopoverButton role="menuitem" onClick={() => act(async () => { const failure = await sessionTimerCall({ machineId, sessionId: session.session.id }, { action: 'wake', request: {} }); if (failure) showActionError('Could not wake the Session', failure); })}>
            <span className="flex items-center gap-2"><Sun className="h-4 w-4" />Wake now</span>
          </PopoverButton>
        ) : (
          <PopoverButton role="menuitem" onClick={() => { useSnoozeBox.getState().open({ machineId, sessionId: session.session.id, sessionName: session.session.name || 'Session' }); onClose(); }}>
            <span className="flex items-center gap-2"><Moon className="h-4 w-4" />Snooze…</span>
          </PopoverButton>
        ))}
        {session && <TriggerMenuItem session={listedSession ?? session.session} machineId={machineId} onClose={() => { opener.current?.focus(); onClose(); }} />}
        <PopoverButton role="menuitem" onClick={() => { if (menu) onRename(menu); onClose(); }}>
          <span className="flex items-center gap-2"><Pencil className="h-4 w-4" />Rename {noun}…</span>
        </PopoverButton>
        {session && offersGroups && <MoveToGroupItem onOpen={() => setChoosingGroup(true)} />}
        {profileSession && (
          <SessionProfileMenuItems
            session={profileSession}
            blocked={profileChangeBlockedReason(machineId, machineName, profileAnswer)}
            computer={profileHost.computer}
            readProfiles={readMachineProfiles}
            onSwitch={(target, choice) => requestSwitch(profileHost, target, choice)}
            onReload={target => reloadProfile(profileHost, target)}
            onClose={onClose}
          />
        )}
        {session && (
          <SessionSwitchMenuItem menu={switchMenu} onOpen={preview => { setSwitching({ machineId, sessionName: session.session.name || 'Session', preview }); onClose(); }} onClose={() => { opener.current?.focus(); onClose(); }} />
        )}
        {hereSession && <SessionAccountMenuItem session={hereSession} onClose={onClose} />}
        {session && (
          <PopoverButton
            role="menuitem"
            // Shown while unavailable, with its reason, as in the single-machine sidebar.
            aria-disabled={moveBlockedReason !== null}
            className={cn(moveBlockedReason && 'cursor-not-allowed')}
            onClick={() => {
              if (moveBlockedReason) return;
              onMove({ kind: 'machine', machineId, session: session.session });
              onClose();
            }}
          >
            <span className={cn('flex items-center gap-2', moveBlockedReason && 'opacity-50')}><ArrowRightLeft className="h-4 w-4" />Move to machine…</span>
            {moveBlockedReason && <span className="mt-0.5 block whitespace-normal pl-6 text-[11px] leading-tight text-text-tertiary">{moveBlockedReason}</span>}
          </PopoverButton>
        )}
        <div className="pane-glass-divider my-1 border-t border-border-primary" />
        <PopoverButton role="menuitem" variant="danger" onClick={() => {
          if (!menu) return;
          const archive = (checked: boolean) => commandOnMachine(machineId, { type: 'archive', target: ref, ...(checked && { checked }) });
          confirmMachineArchive(pane ? { kind: 'pane', pane: pane.pane } : { kind: 'session', session: session?.session ?? { name: '' } }, menu.machine.name, archive, opener.current);
          onClose();
        }}>
          <span className="flex items-center gap-2"><Archive className="h-4 w-4" />Archive</span>
        </PopoverButton>
        </>}
      </div>
    </TerminalPopover>
    {profileElements}
    {switching && <SessionSwitchToChatDialog where={{ kind: 'machine', machineId: switching.machineId }} sessionName={switching.sessionName} preview={switching.preview} onClose={() => setSwitching(null)} />}
  </>);
}

/** A pinned Pane keeps its pin visible at rest. An unpinned row keeps no space for it; pinned Sessions have their own section instead (D-641). */
function PinnedMark() {
  return (
    <span role="img" aria-label="Pinned" className="pane-row-trailing pointer-events-none flex h-[18px] w-3.5 flex-none items-center justify-center text-text-muted">
      <Pin className="h-3.5 w-3.5 rotate-45" />
    </span>
  );
}

/**
 * The row's actions button, shown over the row's right end while the row is hovered or the button
 * has keyboard focus (what sits under it fades out, index.css), so the row never changes width:
 * the bar on the row's edge names its machine (D-42, D-122), and the button's tooltip names the machine and its OS.
 * A read-only machine's row has no actions; the eye among its marks says why.
 */
function RowActions({ machine, outage, label, onMenu }: { machine: MachineRef; outage: OutagePhase | null; label: string; onMenu: (x: number, y: number) => void }) {
  if (machine.readOnly) return null;
  const title = machineMarkTitle(machine, markOutage(outage));
  return (
    <Tooltip content={title} side="bottom">
      <button
        type="button"
        data-testid="all-machines-row-actions"
        aria-label={`Actions for ${label}`}
        onClick={(event) => {
          event.stopPropagation();
          // A keyboard press has no pointer position, so the menu opens under the button.
          if (event.detail > 0) return onMenu(event.clientX, event.clientY);
          const box = event.currentTarget.getBoundingClientRect();
          onMenu(box.left, box.bottom);
        }}
        data-row-actions
        className="absolute right-2 top-1/2 z-10 flex h-[18px] w-[18px] -translate-y-1/2 items-center justify-center rounded text-text-muted opacity-0 hover:bg-surface-hover hover:text-text-primary focus-visible:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive group-hover/row:opacity-100"
      >
        <MoreHorizontal className="h-3.5 w-3.5" />
      </button>
    </Tooltip>
  );
}

/**
 * Profiles on (T-63, D-526): a Session or Pane row has no machine bar, and names its machine with its mark at
 * the row's right end instead. The row's actions button sits over that 18px slot, so on hover or keyboard
 * focus the mark gives way to it and nothing else on the row is covered. A read-only machine's row has
 * no actions, so its mark stays.
 */
function MachineLabel({ machine, outage }: { machine: MachineRef; outage: OutagePhase | null }) {
  return (
    <span data-testid="all-machines-machine-label" className="pointer-events-none flex h-[18px] min-w-[18px] flex-none items-center justify-center">
      <MachineRowMark
        machine={machine}
        outage={markOutage(outage)}
        className={machine.readOnly ? undefined : ROW_END_GIVES_WAY}
      />
    </span>
  );
}

function paneLabel({ pane }: AllMachinesPane): string {
  return pane.gitStatus?.prTitle || pane.name || 'Untitled';
}

/** What a row's edge bar does for its machine's outage: pulses while it reconnects, dims once it is offline. */
const barPresence = (outage: OutagePhase | null) => (outage === 'reconnecting' ? 'pulsing' : outage ? 'dimmed' : undefined);

/**
 * How a Session or Pane row shows its machine. Either way the row takes the sidebar's own hover and
 * selected shades, at the same corners on every row. Profiles off: a faint bar of the machine's colour
 * on the row's leading edge, and no wash (D-122). Profiles on: the machine mark at the row's end
 * (`MachineLabel`), as in build 19 (T-63, D-526).
 */
function rowLook(profiles: boolean, active: boolean, machine: MachineRef, outage: OutagePhase | null, selected = false) {
  const gray = isGray(outage) && 'pane-row-gray';
  const shade = selected ? 'bg-surface-navigation-selected' : active ? 'bg-surface-selected' : 'hover:bg-surface-hover';
  return profiles
    ? { className: cn(gray, shade) }
    : { style: machineBarStyle(machine.slot), 'data-machine-presence': barPresence(outage), className: cn('pane-machine-bar', gray, shade) };
}

/** ", reconnecting" after a row's spoken machine name, which its mark shows. A gray row says since when instead (`useMachineNotes`). */
const spokenOutage = (outage: OutagePhase | null) => (outage === 'reconnecting' ? ', reconnecting' : '');

/** What a row says of its machine: since when it is offline, and that this computer only watches it. */
function useMachineNotes(machine: MachineRef, outage: OutagePhase | null) {
  const since = useAllMachinesStore(state => offlineStart(state.machines.find(candidate => candidate.id === machine.id)));
  return {
    offline: isGray(outage) ? `${machine.name} is offline since ${formatOfflineSince(since)}` : undefined,
    readOnlyOn: machine.readOnly ? machine.name : undefined,
  };
}

function PaneRow({ row, active, nested, onMenu, reorder, member }: { row: AllMachinesPane; member?: RowNote; active: boolean; nested: boolean; onMenu: (menu: RowMenu) => void; reorder?: RowReorder }) {
  const { pane, machine } = row;
  const label = paneLabel(row);
  const openMenu = (x: number, y: number) => { if (!machine.readOnly) onMenu({ x, y, machine, target: { kind: 'pane', row } }); };
  const profiles = useConfigStore(state => isProfilesEnabled(state.config));
  const look = rowLook(profiles, active, machine, row.outage);
  const machineNotes = useMachineNotes(machine, row.outage);
  // A permission request can reach the row before its approval does.
  const waiting = Math.max(useNotifyStore(state => paneWaitingCount(state.snapshot, pane.id, machine.id)), row.permission ? 1 : 0);
  const onShownMachine = useAllMachinesStore(state => state.entries.some(entry => entry.active && entry.id === machine.id));
  // Only the computer this window shows says what finished since the person looked.
  const finished = usePanelStore(state => state.unviewedCompletedActivity[pane.id] !== undefined) && onShownMachine && !active && row.state.activity === 'idle';
  const opensResuming = useOpensResuming(machine.id) && !machine.readOnly;
  const notes = paneRowNotes({ state: row.state, waiting, finished, paused: pane.paused, opensResuming, member, ...machineNotes });
  return (
    <div
      data-testid="all-machines-pane-row"
      data-row-key={row.key}
      {...reorder?.drag}
      onKeyDown={reorder?.onKeyDown}
      onContextMenu={(event) => { event.preventDefault(); openMenu(event.clientX, event.clientY); }}
      {...look}
      className={cn(
        look.className,
        'group/row relative mx-2 flex w-[calc(100%-1rem)] items-center gap-1.5 rounded-md py-1 pr-2 text-left transition-colors',
        nested ? 'pl-6' : 'pl-2',
      )}
      data-sidebar-selected={active || undefined}
    >
      <DropLine edge={reorder?.indicator ?? null} />
      <RowNotesTooltip name={label} notes={notes}>
        <button
          type="button"
          data-row-open
          data-sidebar-item
          data-sidebar-key={`machine-pane-${row.key}`}
          onClick={() => void openOnMachine(machine.id, { kind: 'pane', id: pane.id, name: label })}
          aria-current={active ? 'page' : undefined}
          aria-label={spokenRow(`${label} on ${machine.name}${spokenOutage(row.outage)}`, notes)}
          className="absolute inset-0 z-0 rounded-md focus:outline-none focus:ring-2 focus:ring-inset focus:ring-interactive"
        />
      </RowNotesTooltip>
      <div className="pane-row-fade-end pointer-events-none flex min-w-0 flex-1">
        <SessionRowContent
          session={pane}
          gs={pane.gitStatus}
          iconColor={paneIconColor(pane)}
          hasDiff={false}
          adds={0}
          dels={0}
          displayName={label}
          notes={notes}
          waiting={waiting}
          rowLayout="single"
          offline={isGray(row.outage)}
        />
      </div>
      <RowActions machine={machine} outage={row.outage} label={label} onMenu={openMenu} />
      {pane.isFavorite && <PinnedMark />}
      {profiles && <MachineLabel machine={machine} outage={row.outage} />}
    </div>
  );
}

/** A listed Session row's part in Shift- and ⌘-click selection. */
interface RowSelect {
  selected: boolean;
  /** Takes a click on the row; true when it only changed the selection. */
  click: (event: React.MouseEvent) => boolean;
  /** The Sessions a drag of this row carries: the selection it is part of, or just it. */
  sessions: MachineSessionRef[];
  dragEnded: (dataTransfer: DataTransfer) => void;
}

function SessionRow({ row, group, active, expanded, onToggle, onMenu, renderPane, reorder, select }: {
  row: AllMachinesSession;
  /** Its group, whose icon stands before the machine mark In groups. */
  group?: SessionGroup;
  /** Absent under an away machine's line, where rows keep the places they had. */
  reorder?: RowReorder;
  select?: RowSelect;
  active: boolean;
  expanded: boolean;
  onToggle: () => void;
  onMenu: (menu: RowMenu) => void;
  /** Draws a Pane row under it. */
  renderPane: (row: AllMachinesPane, member?: RowNote) => React.ReactNode;
}) {
  const { session, machine } = row;
  const openMenu = (x: number, y: number) => { if (!machine.readOnly) onMenu({ x, y, machine, target: { kind: 'session', row } }); };
  const moving = session.move !== undefined && session.move.state !== 'moved';
  // An arriving Session opens once it has arrived.
  const arriving = session.move?.state === 'arriving';
  const gray = isGray(row.outage);
  // The sidebar cursor shows this Session as it passes when it can show it here (T-116); other rows keep Enter.
  const instant = useRowShowsInstantly(machine.id) && !arriving;
  const windowMachine = useWindowMachineId();
  // The row and its working spinner open the same way. Another of the owner's machines, shown from
  // the mirror: engage it there, the view kept on screen (T-132).
  const open = () => {
    if (arriving) return;
    if (instant && machine.id !== windowMachine) engageRemoteSession({ machineId: machine.id, sessionId: session.id }, 'click');
    else void openOnMachine(machine.id, { kind: 'session', id: session.id, name: session.name });
  };
  const profiles = useConfigStore(state => isProfilesEnabled(state.config));
  const notes = useSessionRowNotes({
    session,
    machineId: machine.id,
    profiles,
    own: row.own,
    foldedPanes: expanded ? undefined : panesRowState(row.members.flatMap(member => member.row?.state ?? [])),
    opensResuming: useOpensResuming(machine.id) && !machine.readOnly,
    ...useMachineNotes(machine, row.outage),
  });
  const spinning = profiles && row.activity === 'working';
  // A working spinner sits above the row's open button, so hovering it shows its count and Panes; a click still opens the row (T-163).
  const workingIconProps = row.activity === 'working'
    ? {
      working: row.workingPanes,
      names: <WorkingPaneNames names={row.members.flatMap(({ row: pane }) => pane?.machine.id === machine.id && pane.state.activity === 'working' ? [paneLabel(pane)] : [])} />,
      className: 'relative z-10',
      onClick: open,
    }
    : { className: 'pointer-events-none' };
  const look = rowLook(profiles, active, machine, row.outage, select?.selected);
  return (
    <div
      className="relative"
      data-row-key={row.key}
      {...reorder?.drag}
      // Also carries the Sessions themselves, for a drop on a Session Group's tile.
      onDragStart={reorder && (event => {
        reorder.drag.onDragStart(event);
        startMachineSessionDrag(event.dataTransfer, select?.sessions ?? [{ machineId: machine.id, sessionId: session.id, name: session.name }]);
      })}
      onDragEnd={reorder && (event => { reorder.drag.onDragEnd(event); select?.dragEnded(event.dataTransfer); })}
      onKeyDown={reorder?.onKeyDown}
    >
      <DropLine edge={reorder?.indicator ?? null} />
      <div
        data-testid="all-machines-session-row"
        data-sidebar-row
        data-sidebar-selected={active || undefined}
        onContextMenu={(event) => { event.preventDefault(); openMenu(event.clientX, event.clientY); }}
        {...look}
        className={cn(
          look.className,
          SIDEBAR_ROW,
          'group/row relative gap-1.5 pr-2 transition-colors',
          profiles ? 'pl-2' : 'pl-1',
        )}
      >
        <RowNotesTooltip name={session.name} notes={notes}>
          <button
            type="button"
            data-row-open
            data-sidebar-item
            data-sidebar-key={`machine-session-${row.key}`}
            {...sessionCursorAttributes(machine.id, instant ? session.id : undefined)}
            data-session-selected={select?.selected || undefined}
            onClick={event => { if (!select?.click(event)) open(); }}
            aria-current={active ? 'page' : undefined}
            aria-disabled={arriving || undefined}
            aria-label={spokenRow(`Session ${session.name} on ${machine.name}${spokenOutage(row.outage)}`, notes)}
            className="absolute inset-0 z-0 rounded-md focus:outline-none focus:ring-2 focus:ring-inset focus:ring-interactive"
          />
        </RowNotesTooltip>
        {profiles ? (
          <>
            {/* Profiles on (T-63): the row's first mark starts at its left padding, in one 16px box, and
                a Session with Panes shows its expand chevron in that box on hover or keyboard focus. */}
            <span className={cn(
              'pane-row-fades pointer-events-none flex h-4 w-4 flex-shrink-0 items-center justify-center',
              row.members.length > 0 && 'group-hover/row:invisible group-has-[[data-session-panes-toggle]:focus-visible]/row:invisible',
            )}>
              <ProfileAvatar profileRef={session.agentProfile?.ref} agent={session.agent} size={16} />
            </span>
            {row.members.length > 0 && (
              <button
                type="button"
                onClick={onToggle}
                aria-expanded={expanded}
                aria-label={`${expanded ? 'Collapse' : 'Expand'} ${session.name}`}
                data-session-panes-toggle
                className="absolute left-2 top-1/2 z-10 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded text-text-tertiary opacity-0 hover:text-text-primary focus:outline-none focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-interactive group-hover/row:opacity-100"
              >
                {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
              </button>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={expanded}
              aria-label={`${expanded ? 'Collapse' : 'Expand'} ${session.name}`}
              disabled={row.members.length === 0}
              className="relative z-10 flex h-5 w-5 flex-shrink-0 items-center justify-center rounded text-text-tertiary hover:text-text-primary disabled:invisible"
            >
              {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            </button>
            <SessionActivityIcon state={row.activity} {...workingIconProps} />
          </>
        )}
        <SessionName name={session.name} session={session} asks={notesAreBold(notes)} className={cn('pane-row-fade-end pointer-events-none', gray && 'text-text-muted')} />
        {/* Profiles on: the right side reads the spinner, the notes' icons, bolt, the approvals badge (or Pane count), then the
            machine mark, which the row's actions take the place of on hover, so they never cover the spinner or the badge (T-63, D-526). */}
        {spinning && <SessionActivityIcon state="working" {...workingIconProps} />}
        <RowNoteIcons notes={notes} />
        {(profiles || group) && !moving && <TriggerMark session={session} machineId={machine.id} className="pane-row-fades relative z-10" />}
        {profiles ? (
          <SessionRowCounts session={session} machineId={machine.id} working={row.workingPanes} panes={row.members.length} />
        ) : (
          <span className="pane-row-trailing flex flex-shrink-0 items-center">
            <SessionApprovalsCount
              sessionId={session.id}
              machineId={machine.id}
              // While Panes work the spinner alone says so, its count on hover (T-163); else the Session's Pane count.
              otherwise={<SessionActivityCount working={row.workingPanes} panes={row.members.length} />}
            />
          </span>
        )}
        <RowActions machine={machine} outage={row.outage} label={session.name} onMenu={openMenu} />
        {group && <GroupMark group={group} className={cn('pane-row-fades', !profiles && !machine.readOnly && ROW_END_GIVES_WAY)} />}
        {/* Profiles off, no machine mark ends the row, so the bolt does (or the group's icon), and the row's actions take its place. */}
        {!profiles && !group && !moving && <TriggerMark session={session} machineId={machine.id} className={cn('pane-row-fades relative z-10 h-[18px] w-[18px]', !machine.readOnly && ROW_END_GIVES_WAY)} />}
        {profiles && <MachineLabel machine={machine} outage={row.outage} />}
      </div>
      {expanded && row.members.map(({ association, row: member }) => {
        const remote = association.machine;
        if (!remote) return member && renderPane(member);
        // A gray row says already that its machine is away.
        if (member) return renderPane(member, machine.readOnly || (remote.state && !member.offline) ? memberNote(remote, machine.readOnly === true) : undefined);
        return (
          <div key={`${remote.id}:${association.paneId}`} className="ml-4">
            <RemoteMemberRow association={association} machine={remote} readOnly={machine.readOnly} />
          </div>
        );
      })}
    </div>
  );
}

/** Row keys split into pinned and the rest, in one pass, each in the order shown. */
function splitPinned<Row extends { key: string }>(rows: readonly Row[], isPinned: (row: Row) => boolean) {
  const pinned: string[] = [];
  const rest: string[] = [];
  for (const row of rows) (isPinned(row) ? pinned : rest).push(row.key);
  return { pinned, rest };
}

/** One mark per machine the project is on: pulsing for a machine that is reconnecting, struck through for one that is offline. */
function ProjectMachineMarks({ entries }: { entries: ReadonlyArray<{ machine: MachineRef; outage: OutagePhase | null }> }) {
  const machines = [...new Map(entries.map((entry) => [entry.machine.id, entry])).values()];
  return (
    <span
      role="img"
      aria-label={`On ${machines.map((entry) => entry.machine.name).join(', ')}`}
      data-testid="all-machines-project-machines"
      className="flex flex-none items-center gap-1"
    >
      {machines.map(({ machine, outage }) => (
        <MachineMark key={machine.id} letters={machine.letters} slot={machine.slot} size="logo" presence={outage === 'reconnecting' ? 'pulsing' : outage ? 'struck' : 'solid'} />
      ))}
    </span>
  );
}

/** The Pinned section is open unless closed: layouts saved before it existed name only the sections they opened. */
const PINNED_CLOSED = 'section:pinned:closed';

const STICKY_HEADER = 'pane-sidebar-projects-header sticky bottom-0 z-30';

/**
 * The sidebar in All machines: today's Sessions and Projects tree with every saved machine's
 * rows, each with a faint bar of its machine's colour, in the order this computer arranged them. A repository on
 * several machines is one project row, with a mark for each machine. Projects and Sessions start closed, and what you
 * open is remembered on this computer.
 */
export function AllMachinesSidebar({ onNew }: { onNew: () => void }) {
  const { views, tree, activeMachineId } = useAllMachinesTree();
  const machines = useAllMachinesStore((state) => state.machines);
  const activeView = useNavigationStore((state) => state.activeView);
  const activeSessionId = useSessionStore((state) => state.activeSessionId);
  const selectedSessionId = useOrchestrationSessionStore((state) => state.selectedSessionId);
  // While an engage switches, its row is the one shown, not this computer's until the switch lands (T-132).
  const engaging = useRemoteEngage((state) => state.engaging);
  const layout = useAllMachinesStore((state) => state.layout);
  const toggleOpen = useAllMachinesStore((state) => state.toggleOpen);
  const arrangeSessions = useAllMachinesStore((state) => state.arrangeSessions);
  const arrangePanes = useAllMachinesStore((state) => state.arrangePanes);
  const isOpen = (key: string) => layout.open.includes(key);
  const [announcement, setAnnouncement] = useState('');
  const reorderRow = useRowReorder(setAnnouncement);
  // The owner's mirrored machines' rows show at once under the cursor (T-116 PR 6).
  useEffect(() => { followMachineMirror(); }, []);
  const [menu, setMenu] = useState<RowMenu | null>(null);
  const [renaming, setRenaming] = useState<RowMenu | null>(null);
  const [reviewing, setReviewing] = useState<RowMenu | null>(null);
  const [moving, setMoving] = useState<MoveSessionTarget | null>(null);
  // The away machines' lines opened by hand, each as `<list> <machine id> <start of the outage it was
  // opened in>`, where the list is `sessions` or a project's key: a machine that answers and later
  // goes away again starts folded.
  const [awayOpened, setAwayOpened] = useState<ReadonlySet<string>>(new Set());
  const awayLine = (list: string, group: { machine: MachineRef; since: string | null }) => {
    const opened = `${list} ${group.machine.id} ${group.since}`;
    const expanded = awayOpened.has(opened);
    return { expanded, onToggle: () => setAwayOpened((keys) => new Set(expanded ? [...keys].filter((key) => key !== opened) : [...keys, opened])) };
  };

  const isActivePane = (row: AllMachinesPane) => row.machine.id === activeMachineId && activeView === 'sessions' && row.pane.id === activeSessionId;
  const renderPane = (row: AllMachinesPane, member?: RowNote) => (
    <PaneRow key={row.key} row={row} member={member} active={isActivePane(row)} nested onMenu={setMenu} />
  );
  // While an engage runs, its Session is the one shown as active (T-116 PR 7).
  const isActiveSession = (row: AllMachinesSession) => engaging
    ? row.machine.id === engaging.machineId && row.session.id === engaging.sessionId
    : row.machine.id === activeMachineId && activeView === 'pane-chat' && row.session.id === selectedSessionId;
  const chosenGroupId = useChosenGroupId();
  const groups = useTileGroups();
  const chosenGroupName = groups.find(group => group.id === chosenGroupId)?.name;
  // Under No group, `grouped` are the other tiles' Sessions, for the In groups section.
  const { own: inGroup, grouped } = listForTile(tree.sessions, groups, chosenGroupId, row => row.session);
  // A machine away for 15 minutes folds its Sessions into one line, but for the one on screen and any with a question waiting.
  // Its Panes fold the same way under each project (D-22).
  const { listed, away } = foldAwayRows(inGroup, views, (row) => isActiveSession(row) || row.members.some(member => member.row && isActivePane(member.row)));
  const folded = new Set(away.map((group) => group.machine.id));
  const renderSession = (row: AllMachinesSession, reorder?: RowReorder, select?: RowSelect, group?: SessionGroup) => (
    <SessionRow
      key={row.key}
      row={row}
      group={group}
      active={isActiveSession(row)}
      expanded={isOpen(`session:${row.key}`)}
      onToggle={() => toggleOpen(`session:${row.key}`)}
      onMenu={setMenu}
      renderPane={renderPane}
      reorder={reorder}
      select={select}
    />
  );

  // Pinned rows and the rest are separate lists; a move saves the whole list as shown.
  const pinnedRows = listed.filter((row) => row.session.isPinned);
  const restRows = listed.filter((row) => !row.session.isPinned);
  const sessionGroups = { pinned: pinnedRows.map((row) => row.key), rest: restRows.map((row) => row.key) };
  const pinnedOpen = !isOpen(PINNED_CLOSED);
  const sessionList = (pinned: boolean): ReorderList => ({
    id: pinned ? 'sessions:pinned' : 'sessions',
    keys: pinned ? sessionGroups.pinned : sessionGroups.rest,
    save: (order) => arrangeSessions(savedOrderAfterMove(layout.sessions, pinned ? [...order, ...sessionGroups.rest] : [...sessionGroups.pinned, ...order])),
  });
  // In groups follows the tiles, so its rows drag onto a tile but not among themselves.
  const groupedList: ReorderList = { id: 'sessions:grouped', keys: grouped.map((row) => row.key), save: null };
  const selection = useRowSelection<string>('sessions');
  /** A listed row: it reorders within its list, and Shift- or ⌘-click selects several to drag together. */
  const renderListedSession = (row: AllMachinesSession, list: ReorderList, rows: AllMachinesSession[], group?: SessionGroup) => {
    const keys = selection.dragged(list.id, list.keys, row.key);
    const moved = rows.filter((one) => keys.includes(one.key));
    return renderSession(row, reorderRow(list, row.key, row.session.name, { keys, label: `${keys.length} Sessions` }), {
      selected: selection.isSelected(list.id, row.key),
      click: (event) => selection.click(event, list.id, list.keys, row.key),
      sessions: moved.map((one) => ({ machineId: one.machine.id, sessionId: one.session.id, name: one.session.name })),
      dragEnded: selection.dragEnded,
    }, group);
  };
  const paneList = (projectKey: string, panes: AllMachinesPane[], pinned: boolean): ReorderList => {
    const groups = splitPinned(panes, (row) => Boolean(row.pane.isFavorite));
    return {
      id: `project:${projectKey}:${pinned ? 'pinned' : 'rest'}`,
      keys: pinned ? groups.pinned : groups.rest,
      save: (order) => arrangePanes(projectKey, savedOrderAfterMove(layout.panes[projectKey] ?? null, pinned ? [...order, ...groups.rest] : [...groups.pinned, ...order])),
    };
  };

  // The banner waits out the first minutes, when the machine is likely to be right back, and
  // gives way to the machine's own line once its Sessions have folded into it.
  const dismissedOutages = useAllMachinesStore((state) => state.dismissedOutages);
  const offline = views.flatMap(({ machine, outage }) => (outage && isGray(outage.phase) && !folded.has(machine.id) && !dismissedOutages.includes(outageKey(machine.id, outage.since))
    ? [{ machine, since: outage.since }]
    : []));
  const loaded = views.some((view) => view.snapshot !== null);
  const empty = loaded && tree.panes.length === 0 && tree.sessions.length === 0;
  const renamingTarget = renaming?.target;
  const reviewingPane = reviewing?.target.kind === 'pane' ? reviewing.target.row : null;
  // The request still pending on its machine: one answered elsewhere closes the dialog.
  const livePermission = reviewingPane ? tree.panes.find((row) => row.key === reviewingPane.key)?.permission : undefined;
  const review = reviewing && reviewingPane && livePermission && livePermission.id === reviewingPane.permission?.id
    ? { machine: reviewing.machine, request: livePermission, label: reviewingPane.pane.gitStatus?.prTitle || reviewingPane.pane.name || 'Untitled' }
    : null;

  return (
    <div className="flex flex-col pb-2" data-testid="all-machines-sidebar">
      <p role="status" aria-live="polite" className="sr-only">{announcement}</p>
      {/* Same order as the single-machine sidebar: Approvals, To-dos (D-198, D-409). */}
      <ApprovalsNavRow />
      <TodosNavRow />
      <ProfilesNavRow />

      {offline.map(({ machine, since }) => (
        <MachineOfflineBanner
          key={machine.id}
          machine={machine}
          since={since}
          onRetry={() => retryMachine(machine.id)}
          onDismiss={() => useAllMachinesStore.setState({ dismissedOutages: [...dismissedOutages, outageKey(machine.id, since)] })}
        />
      ))}

      {!loaded ? null : empty ? (
        <div className="mx-2 mt-6 flex flex-col items-center gap-3 px-2 text-center">
          <p className="text-[13px] text-text-tertiary">Nothing open on your {machines.length} machines</p>
          <Button size="sm" variant="secondary" onClick={onNew}><Plus className="mr-1 h-3.5 w-3.5" />New</Button>
        </div>
      ) : (
        <>
          {chosenGroupName && inGroup.length === 0 && <EmptyGroupNote name={chosenGroupName} />}
          {!chosenGroupId && inGroup.length === 0 && grouped.length > 0 && <AllInGroupsNote />}
          {/* Pinned Sessions have their own section above Sessions, so their rows need no pin (D-641). */}
          {pinnedRows.length > 0 && (
            <>
              <SidebarSectionHeader className={STICKY_HEADER} label="Pinned" expanded={pinnedOpen} onToggle={() => toggleOpen(PINNED_CLOSED)} />
              {pinnedOpen && pinnedRows.map((row) => renderListedSession(row, sessionList(true), pinnedRows))}
            </>
          )}
          {restRows.length > 0 && (
            <>
              <SidebarSectionHeader className={STICKY_HEADER} label="Sessions" expanded={isOpen('section:sessions')} onToggle={() => toggleOpen('section:sessions')} />
              {isOpen('section:sessions') && restRows.map((row) => renderListedSession(row, sessionList(false), restRows))}
            </>
          )}
          {grouped.length > 0 && (
            <div role="group" aria-label="In groups" data-testid="in-groups-section" className="flex shrink-0 flex-col">
              <SidebarSectionHeader label="In groups" count={grouped.length} caretWhenFolded expanded={isOpen(IN_GROUPS_OPEN)} onToggle={() => toggleOpen(IN_GROUPS_OPEN)} />
              {isOpen(IN_GROUPS_OPEN) && grouped.map((row) => renderListedSession(row, groupedList, grouped, groups.find((group) => group.id === row.session.groupId)))}
            </div>
          )}

          <SidebarSectionHeader className={STICKY_HEADER} label="Projects" expanded={isOpen('section:projects')} onToggle={() => toggleOpen('section:projects')} />
          {isOpen('section:projects') && tree.projects.map((project) => {
            const expanded = isOpen(`project:${project.key}`);
            const panes = foldAwayRows(project.panes, views, isActivePane);
            return (
              <div key={project.key} data-testid="all-machines-project">
                <button
                  type="button"
                  data-sidebar-item
                  data-sidebar-key={`machine-project-${project.key}`}
                  onClick={() => toggleOpen(`project:${project.key}`)}
                  aria-expanded={expanded}
                  aria-label={`${expanded ? 'Collapse' : 'Expand'} project ${project.name}`}
                  className={cn(SIDEBAR_ROW, "gap-1.5 px-2 text-left transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-interactive")}
                >
                  <span className="flex h-4 w-3 flex-shrink-0 items-center text-text-tertiary">
                    {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-semibold text-text-primary">{project.name}</span>
                  <ProjectMachineMarks entries={project.entries} />
                </button>
                {expanded && panes.listed.map((row) => (
                  <PaneRow
                    key={row.key}
                    row={row}
                    active={isActivePane(row)}
                    nested
                    onMenu={setMenu}
                    reorder={reorderRow(paneList(project.key, panes.listed, Boolean(row.pane.isFavorite)), row.key, row.pane.gitStatus?.prTitle || row.pane.name || 'Untitled')}
                  />
                ))}
                {/* An away machine's Panes, under its line at the foot of the project. They keep the places they had. */}
                {expanded && panes.away.map((group) => (
                  <AwayMachineLine key={group.machine.id} machine={group.machine} since={group.since} count={group.rows.length} noun="Pane" project={project} {...awayLine(project.key, group)}>
                    {group.rows.map(pane => renderPane(pane))}
                  </AwayMachineLine>
                ))}
              </div>
            );
          })}

          {away.length > 0 && (
            <div className="mt-2" data-testid="all-machines-away-list">
              {away.map((group) => (
                <AwayMachineLine key={group.machine.id} machine={group.machine} since={group.since} count={group.rows.length} noun="Session" {...awayLine('sessions', group)}>
                  {group.rows.map((row) => renderSession(row))}
                </AwayMachineLine>
              ))}
            </div>
          )}
        </>
      )}

      <RowActionsMenu menu={menu} onClose={() => setMenu(null)} onRename={setRenaming} onMove={setMoving} onReviewPermission={setReviewing} />
      <MoveSessionToHostDialog
        target={moving}
        onClose={() => setMoving(null)}
        // A note handoff opens the Session on its machine, so the person can watch its agent hand it off.
        onMoved={() => {
          if (moving?.kind === 'machine') void openOnMachine(moving.machineId, { kind: 'session', id: moving.session.id, name: moving.session.name });
        }}
      />
      {review && (
        <PermissionDialog
          request={review.request}
          session={{ name: `${review.label} on ${review.machine.name}` }}
          onRespond={(requestId, behavior, updatedInput, message) => {
            setReviewing(null);
            void runOnMachine(
              review.machine.id,
              { type: 'answer-permission', requestId, response: { behavior, updatedInput, message } },
              `Could not ${behavior} ${review.request.toolName} on ${review.machine.name}`,
            );
          }}
        />
      )}
      {renaming && renamingTarget && (
        <RenameDialog
          noun={renamingTarget.kind === 'pane' ? 'Pane' : 'Session'}
          initialName={renamingTarget.kind === 'pane' ? renamingTarget.row.pane.name : renamingTarget.row.session.name}
          onClose={() => setRenaming(null)}
          save={async (name) => {
            const target = renamingTarget.kind === 'pane'
              ? { kind: 'pane' as const, id: renamingTarget.row.pane.id }
              : { kind: 'session' as const, id: renamingTarget.row.session.id };
            await commandOnMachine(renaming.machine.id, { type: 'rename', target, name });
          }}
        />
      )}
    </div>
  );
}

/** Shown in place of the Pane view when the row opened is on a machine that stopped answering. */
export function MachineOfflineView({ onMachineDetails }: { onMachineDetails: () => void }) {
  const notice = useAllMachinesStore((state) => state.offlineNotice);
  const { views } = useAllMachinesTree();
  const machines = useAllMachinesStore((state) => state.machines);
  const leave = () => useAllMachinesStore.setState({ offlineNotice: null });
  useLeaveMainAreaPage({ onClose: leave, connectionNotice: 'failed' });
  if (!notice) return null;
  const view = views.find((item) => item.machine.id === notice.machineId);
  const machine = view?.machine ?? { id: notice.machineId, name: notice.machineId, os: null, slot: 0, letters: machineLetter(notice.machineId) };
  const since = offlineStart(machines.find((state) => state.id === notice.machineId));
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-4 bg-bg-primary px-8 text-center" data-testid="machine-offline-view">
      <MachineMark letters={machine.letters} slot={machine.slot} presence="struck" size="lg" />
      <h2 className="text-lg font-semibold text-text-primary">{machine.name} is offline</h2>
      <p className="max-w-md text-sm text-text-secondary">
        It stopped answering at {formatClock(since)}.
        {notice.question ? ` ${notice.title} was waiting on you then: "${notice.question}"` : ''}
      </p>
      <p className="max-w-md text-sm text-text-secondary">Pane keeps trying. Its agents keep running on {machine.name}.</p>
      <div className="flex items-center gap-3">
        <Button variant="secondary" onClick={() => retryMachine(machine.id)}>
          <RefreshCw className="mr-1.5 h-4 w-4" />Retry now
        </Button>
        <Button variant="ghost" onClick={onMachineDetails}>Machine details</Button>
        <Button variant="secondary" onClick={leave}>Close</Button>
      </div>
    </div>
  );
}
