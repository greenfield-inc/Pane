import { remoteMemberStatus } from '../../../shared/types/orchestrationSession';
import { showActionError } from '../stores/errorStore';
import { useReadOnlyHost } from '../stores/readOnlyHostStore';
import { cachedOverview, rememberOverview, sessionViewGeneration } from '../stores/sessionViewCache';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileText, PanelRight, Pencil, RefreshCw, X } from 'lucide-react';
import { API } from '../utils/api';
import type {
  OrchestrationSessionOverview,
  OrchestrationSessionRecord,
  OrchestrationSessionSummary,
  OrchestrationSessionUpdateInput,
} from '../../../shared/types/orchestrationSession';
import type { ToolPanelType } from '../../../shared/types/panels';
import { Button } from './ui/Button';
import { Bone, LoadingStatus, Skeleton, SkeletonSwap } from './ui/Skeleton';
import { Input } from './ui/Input';
import { WorktreeDownload } from './documents/DownloadButton';
import { SessionStatusPage } from './SessionStatusPage';
import { openBesideChat, useSessionStatusPage, SESSION_STATUS_PAGE } from '../hooks/useSessionStatusPage';
import { cn } from '../utils/cn';
import { useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { useNavigationStore } from '../stores/navigationStore';
import { useSessionStore } from '../stores/sessionStore';
import { getPanelIcon } from './panels/panelIcon';
import { OPEN_INSPECTOR_EVENT, type InspectorRequest, type InspectorTab } from './InspectorTabs';
import { openPaneLink, openPaneTarget } from './terminal/openPaneLink';
import { BoardFold, SessionBoardView, type SessionBoardActions } from './sessionBoard/SessionBoardView';
import { useSessionApprovals } from './approvals/useSessionApprovals';
import { openApprovals } from './approvals/approvalsNavigation';
import { openSessionApproval } from '../stores/approvalColumnStore';
import { boardActivity, boardProgress, sessionBoard } from '../../../shared/sessionBoard';

// A Session's Overview and Changes tabs and the loader they share, moved out of PaneChatView so a
// to-do's split shows the same Overview (round 8, T-4).

function responseError(response: { success: boolean; error?: string }, fallback: string): Error | null {
  return response.success ? null : new Error(response.error || fallback);
}

export interface SessionOverviewState {
  overview: OrchestrationSessionOverview | null;
  error: string | null;
  /** Loads it again; `required` rethrows a failure, which a remote workspace restore retries on. */
  refresh: (required?: boolean) => Promise<void>;
}

/**
 * A Session's overview, loaded and kept fresh: when its Panes, tabs or git status change, and on
 * orchestration-sessions-changed or -overview-updated for it, batched 50 ms apart.
 */
export function useSessionOverview(sessionId: string): SessionOverviewState {
  // A Session shown before paints its overview at once (T-87); it reads again below.
  const [overview, setOverview] = useState<OrchestrationSessionOverview | null>(() => cachedOverview(sessionId) ?? null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const overviewRequestId = useRef(0);
  /** The newest read shown. A read that started before it is out of date; a later one replaces it. */
  const shownRequestId = useRef(0);
  const overviewRefreshTimer = useRef<number | null>(null);
  const isMounted = useRef(false);

  const refreshOverview = useCallback(async (required = false) => {
    const requestId = ++overviewRequestId.current;
    const readGeneration = sessionViewGeneration();
    try {
      const response = await API.orchestrationSessions.overview({ sessionId });
      const responseFailure = responseError(response, 'Failed to refresh Session overview');
      if (responseFailure || !response.data) throw responseFailure ?? new Error('Failed to refresh Session overview');
      // A newer read that only started doesn't discard this answer: a busy Session starts them faster
      // than a slow host answers. An answer from the computer shown before never shows.
      if (!isMounted.current || requestId <= shownRequestId.current || readGeneration !== sessionViewGeneration()) return;
      shownRequestId.current = requestId;
      setOverview(response.data);
      rememberOverview(sessionId, response.data, readGeneration);
      setOverviewError(null);
    } catch (cause) {
      if (!isMounted.current || requestId !== overviewRequestId.current) { if (required && isMounted.current) throw cause; return; }
      setOverviewError(cause instanceof Error ? cause.message : 'Failed to refresh Session overview');
      if (required) throw cause;
    }
  }, [sessionId]);

  const scheduleOverviewRefresh = useCallback(() => {
    if (!isMounted.current || overviewRefreshTimer.current !== null) return;
    overviewRefreshTimer.current = window.setTimeout(() => {
      overviewRefreshTimer.current = null;
      if (isMounted.current) void refreshOverview();
    }, 50);
  }, [refreshOverview]);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      if (overviewRefreshTimer.current !== null) {
        window.clearTimeout(overviewRefreshTimer.current);
        overviewRefreshTimer.current = null;
      }
    };
  }, []);

  useEffect(() => {
    // Reads of the Session shown before are out of date.
    shownRequestId.current = overviewRequestId.current;
    void refreshOverview();
  }, [refreshOverview]);

  useEffect(() => {
    const events = window.electronAPI?.events;
    if (!events) return;

    const currentAssociations = () => {
      const state = useOrchestrationSessionStore.getState();
      return state.sessions.find(session => session.id === sessionId)?.associations ?? [];
    };
    const isAssociatedPane = (paneId: string) => currentAssociations().some(association => association.paneId === paneId);
    const isAssociatedPanel = (panelId: string, paneId: string) => currentAssociations().some(association => (
      association.paneId === paneId
      && (association.panelIds.length === 0 || association.panelIds.includes(panelId))
    ));

    const unsubscribeSessionUpdated = events.onSessionUpdated(session => {
      if (isAssociatedPane(session.id)) scheduleOverviewRefresh();
    });
    const unsubscribeSessionDeleted = events.onSessionDeleted(session => {
      if (isAssociatedPane(session.id)) scheduleOverviewRefresh();
    });
    const unsubscribePanelCreated = events.onPanelCreated(panel => {
      if (isAssociatedPanel(panel.id, panel.sessionId)) scheduleOverviewRefresh();
    });
    const unsubscribePanelUpdated = events.onPanelUpdated(panel => {
      if (isAssociatedPanel(panel.id, panel.sessionId)) scheduleOverviewRefresh();
    });
    const unsubscribePanelDeleted = events.onPanelDeleted(({ panelId, sessionId: paneId }) => {
      if (isAssociatedPanel(panelId, paneId)) scheduleOverviewRefresh();
    });
    const unsubscribeGitStatusUpdated = events.onGitStatusUpdated(({ sessionId: paneId }) => {
      if (isAssociatedPane(paneId)) scheduleOverviewRefresh();
    });
    const unsubscribeGitStatusUpdatedBatch = events.onGitStatusUpdatedBatch?.(updates => {
      if (updates.some(({ sessionId: paneId }) => isAssociatedPane(paneId))) scheduleOverviewRefresh();
    });

    return () => {
      unsubscribeSessionUpdated();
      unsubscribeSessionDeleted();
      unsubscribePanelCreated();
      unsubscribePanelUpdated();
      unsubscribePanelDeleted();
      unsubscribeGitStatusUpdated();
      unsubscribeGitStatusUpdatedBatch?.();
    };
  }, [scheduleOverviewRefresh, sessionId]);

  useEffect(() => {
    const handleRefresh = (event: Event) => {
      const changed = event instanceof CustomEvent ? event.detail?.sessionId : undefined;
      if (changed && changed !== sessionId) return;
      scheduleOverviewRefresh();
    };
    window.addEventListener('orchestration-sessions-changed', handleRefresh);
    window.addEventListener('orchestration-sessions-overview-updated', handleRefresh);
    return () => {
      window.removeEventListener('orchestration-sessions-changed', handleRefresh);
      window.removeEventListener('orchestration-sessions-overview-updated', handleRefresh);
    };
  }, [scheduleOverviewRefresh, sessionId]);

  return { overview, error: overviewError, refresh: refreshOverview };
}

/**
 * A Session's Overview on its own, outside the Session: a to-do's split shows it (round 8, T-4).
 * It is the Session's Overview tab, read from this machine's Sessions; renaming saves there too.
 */
export function SessionOverviewOf({ sessionId }: { sessionId: string }) {
  const record = useOrchestrationSessionStore(state => state.sessions.find(session => session.id === sessionId));
  const { overview, error, refresh } = useSessionOverview(sessionId);
  const update = useCallback(async (input: OrchestrationSessionUpdateInput) => {
    const store = useOrchestrationSessionStore.getState();
    const current = store.sessions.find(session => session.id === sessionId);
    if (!current) throw new Error('This Session is no longer on this machine, so its name was not saved. Pick the Session in the sidebar again.');
    const next = await store.update({ sessionId }, { ...input, expectedRevision: current.revision });
    await refresh();
    return next;
  }, [refresh, sessionId]);
  if (!record) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="session-overview-of">
      <SessionOverviewPanel record={record} folderSessionId={record.internalSessionId} overview={overview} error={error}
        onRefresh={refresh} onUpdate={update} onRetry={() => void refresh()} onOpenApproval={openApprovals} />
    </div>
  );
}

const OVERVIEW_HEADING = 'mb-1 text-[11px] font-semibold uppercase tracking-wide text-text-tertiary';

export interface SessionOverviewPanelProps {
  record: OrchestrationSessionSummary;
  /** The Pane session whose worktree is the Session folder, where the status page lives. */
  folderSessionId: string;
  overview: OrchestrationSessionOverview | null;
  error: string | null;
  onRefresh: () => Promise<void>;
  onUpdate: (input: OrchestrationSessionUpdateInput) => Promise<OrchestrationSessionRecord>;
  onRetry: () => void;
  /** Opens one of its approvals; by default in the Session's own column. */
  onOpenApproval?: (approvalId: string) => void;
}

/** How often a shown board reads again on its own: no event says the agent rewrote its status file. */
const BOARD_REFRESH_MS = 60_000;

const OVERVIEW_ACTION = 'rounded p-1 text-text-tertiary hover:bg-surface-hover hover:text-text-primary focus:outline-none focus:ring-2 focus:ring-interactive';

/**
 * The Overview tab, first in the Session's right sidebar: the live board, with the Session's own record folded
 * at its end. With a status page in the Session folder, the header opens that page here or as a browser tab.
 */
export function SessionOverviewPanel({ record, folderSessionId, overview, error, onRefresh, onUpdate, onRetry, onOpenApproval }: SessionOverviewPanelProps) {
  const statusPage = useSessionStatusPage(folderSessionId, overview);
  const [pageShown, setPageShown] = useState(false);
  const showPage = pageShown && statusPage !== null;
  const approvals = useSessionApprovals(record.id, undefined, true);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = window.setInterval(() => {
      // A tab behind another one has no box.
      if (document.visibilityState === 'visible' && bodyRef.current?.offsetParent) void onRefresh();
    }, BOARD_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [onRefresh]);
  // Shown again (the sidebar opened, its tab picked, the page put away), it reads at once: a minute is too long to wait.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const observer = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) void onRefresh(); });
    observer.observe(body);
    return () => observer.disconnect();
  }, [onRefresh, showPage]);
  const actions: SessionBoardActions = {
    openApproval: onOpenApproval ?? (id => openSessionApproval(record.id, id)),
    openLink: url => {
      const opened = url.startsWith('pane:') ? openPaneLink(url) : openBesideChat(folderSessionId, url);
      opened.catch((cause: unknown) => console.error('[SessionOverview] Did not open the link:', cause));
    },
  };
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(record.name);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (editing) return;
    setName(record.name);
  }, [editing, record]);

  const save = async () => {
    setIsSaving(true);
    setSaveError(null);
    try {
      await onUpdate({
        name,
      });
      setEditing(false);
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : 'Failed to save Session overview');
    } finally {
      setIsSaving(false);
    }
  };

  const progress = useMemo(() => (overview ? boardProgress(sessionBoard(overview, approvals)) : null), [overview, approvals]);

  const cards = overview?.panes.map(pane => (
    <PaneOverviewCard key={`${pane.machine?.id ?? 'local'}:${pane.paneId}`} pane={pane} sessionId={record.id}
      attachedAt={pane.machine?.stale ? overview.session.associations.find(member => member.paneId === pane.paneId && member.machine?.id === pane.machine?.id)?.attachedAt : undefined} />
  ));

  const renameForm = <>
    <Input label="Name" value={name} onChange={event => setName(event.target.value)} fullWidth />
    {saveError && <p role="alert" className="text-status-error">{saveError}</p>}
    <div className="flex justify-end gap-2">
      <Button type="button" variant="secondary" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
      <Button type="button" size="sm" loading={isSaving} loadingText="Saving…" onClick={() => void save()}>Save name</Button>
    </div>
  </>;

  return (
    <div className="flex h-full min-w-0 flex-col bg-surface-primary">
      {/* In a narrow sidebar the controls go under the name, so it stays readable. */}
      <div className="flex flex-shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border-primary px-3 py-2" data-testid="session-overview-header">
        <div className="min-w-0 flex-[1_1_8rem]">
          <h2 className="truncate text-sm font-semibold text-text-primary" title={record.name}>{record.name}</h2>
        </div>
        <div className="ml-auto flex flex-shrink-0 items-center gap-1">
          {progress && <span className="mr-1 whitespace-nowrap text-xs tabular-nums text-text-tertiary">{progress}</span>}
          <button type="button" aria-label="Refresh Session overview" title="Refresh" onClick={() => void onRefresh()} className={OVERVIEW_ACTION}><RefreshCw className="h-3.5 w-3.5" /></button>
          <button type="button" aria-label={editing ? 'Cancel renaming Session' : 'Rename Session'} title={editing ? 'Cancel renaming' : 'Rename Session'} onClick={() => setEditing(value => !value)} className={cn('needs-full-access', OVERVIEW_ACTION)}>{editing ? <X className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5" />}</button>
          {statusPage && <>
            {showPage && <WorktreeDownload sessionId={folderSessionId} filePath={SESSION_STATUS_PAGE} />}
            <button type="button" aria-label="Open as a browser tab" title="Open as a browser tab" className={OVERVIEW_ACTION}
              onClick={() => void openBesideChat(folderSessionId, statusPage).catch((cause: unknown) => console.error('[SessionOverview] Did not open the status page beside chat:', cause))}>
              <PanelRight className="h-3.5 w-3.5" />
            </button>
            <button type="button" aria-label={showPage ? 'Show live board' : 'Show status page'} title={showPage ? 'Show live board' : 'Show status page'} aria-pressed={showPage}
              onClick={() => setPageShown(value => !value)} className={cn(OVERVIEW_ACTION, showPage && 'bg-surface-hover text-text-primary')}>
              <FileText className="h-3.5 w-3.5" />
            </button>
          </>}
        </div>
      </div>
      {showPage && editing && <div className="flex-shrink-0 space-y-3 border-b border-border-primary p-3 text-xs">{renameForm}</div>}
      {showPage ? <>
        <SessionStatusPage url={statusPage} folderSessionId={folderSessionId} />
        {!!cards?.length && <div ref={bodyRef} className="max-h-[40%] shrink-0 overflow-y-auto border-t border-border-primary px-4 py-3 text-xs">
          <h3 className={OVERVIEW_HEADING}>Panes ({cards.length})</h3>
          {cards}
        </div>}
      </> : <div ref={bodyRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-xs">
        {editing ? renameForm : null}

        {overview?.terminalReason && (
          <div className="rounded-md border border-border-primary bg-surface-secondary px-2 py-2" data-testid="session-terminal-reason">
            <h3 className={cn(OVERVIEW_HEADING, 'text-text-primary')}>Runs in a terminal</h3>
            <p className="select-text text-text-secondary">{overview.terminalReason}</p>
          </div>
        )}
        {record.blockers.length > 0 && (
          <div className="rounded-md border border-status-error/30 bg-status-error/10 px-2 py-2">
            <h3 className={cn(OVERVIEW_HEADING, 'text-text-primary')}>Blockers</h3>
            <ul className="select-text list-disc space-y-1 pl-4 text-text-primary">
              {record.blockers.map((blocker, index) => <li key={index}>{blocker}</li>)}
            </ul>
          </div>
        )}
        {error && <div className="space-y-1"><p role="alert" className="text-status-error">{error}</p><button type="button" className="underline text-text-secondary" onClick={onRetry}>Retry</button></div>}
        {(overview || !error) && <div><SkeletonSwap loading={!overview} skeleton={<><LoadingStatus label="Loading the Session's work" /><BoardSkeleton /></>}>
          {overview && <SessionBoardView overview={overview} approvals={approvals} recordedDecisions={record.decisions} actions={actions}>
            {overview.panes.length > 0 && (
              <BoardFold title="Panes" hint={String(overview.panes.length)}>
                {cards}
              </BoardFold>
            )}
            <BoardFold title="Goal and activity">
              <div className="space-y-3 text-xs">
                {record.goal && (
                  <div>
                    <h3 className={OVERVIEW_HEADING}>Goal</h3>
                    <p className="select-text whitespace-pre-wrap text-text-secondary">{record.goal}</p>
                  </div>
                )}
                {record.nextAction && (
                  <div>
                    <h3 className={OVERVIEW_HEADING}>Next step</h3>
                    <p className="select-text whitespace-pre-wrap text-text-secondary">{record.nextAction}</p>
                  </div>
                )}
                <div>
                  <h3 className={OVERVIEW_HEADING}>Activity</h3>
                  <div className="select-text space-y-2">
                    {boardActivity(overview).map(activity => (
                      <div key={activity.id} className="border-l-2 border-border-primary pl-2">
                        <p className="text-text-secondary">{activity.message}</p>
                        <p className="mt-0.5 text-[10px] text-text-muted">{formatActivityTime(activity.at)} · {activity.source}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </BoardFold>
          </SessionBoardView>}
        </SkeletonSwap></div>}
      </div>}
    </div>
  );
}

export function SessionChangesPanel({ overview, error, onRetry }: {
  overview: OrchestrationSessionOverview | null;
  error: string | null;
  onRetry: () => void;
}) {
  const setActiveSession = useSessionStore(state => state.setActiveSession);
  const navigateToSessions = useNavigationStore(state => state.navigateToSessions);
  const panes = overview?.panes ?? [];

  return (
    <div className="flex flex-col gap-2 p-3 text-[12px] text-text-secondary">
      {error && <div role="alert" className="space-y-1"><p className="text-status-error">{error}</p><button type="button" className="underline" onClick={onRetry}>Retry</button></div>}
      {!error && <SkeletonSwap loading={!overview} skeleton={<><LoadingStatus label="Loading the Session's Panes" /><PaneChangeRowsSkeleton /></>}>
      {overview && panes.length === 0 && <p className="text-text-muted">No Panes in this Session yet.</p>}
      {panes.map(pane => (
        <div key={pane.paneId} className="rounded-md bg-surface-secondary px-2 py-2">
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate font-medium text-text-primary">{pane.name}</span>
            {!pane.missing && <button type="button" className="shrink-0 text-interactive hover:underline"
              onClick={() => { setActiveSession(pane.paneId); navigateToSessions(); }}>Open Pane</button>}
          </div>
          <p className="mt-1 text-[11px] text-text-tertiary">
            {pane.missing ? 'Pane unavailable' : pane.git?.hasUncommittedChanges || pane.git?.hasUntrackedFiles ? 'Uncommitted changes' : 'No uncommitted changes'}
            {pane.branch ? ` · ${pane.branch}` : ''}
          </p>
          {pane.git && (pane.git.ahead || pane.git.behind) ? (
            <p className="mt-1 text-[11px] text-text-tertiary">
              {pane.git.ahead ? `${pane.git.ahead} ahead` : ''}
              {pane.git.ahead && pane.git.behind ? ' · ' : ''}
              {pane.git.behind ? `${pane.git.behind} behind` : ''}
            </p>
          ) : null}
        </div>
      ))}
      </SkeletonSwap>}
    </div>
  );
}

/** The board's work: its heading, the colors, then three pieces with their dots. */
function BoardSkeleton() {
  return (
    <Skeleton>
      <Bone className="h-3 w-12" />
      <Bone className="mt-3 h-2.5 w-3/4" />
      <Bone className="mb-2 mt-4 h-2.5 w-1/4" />
      {[60, 45, 70].map(width => (
        <div key={width} className="flex h-[52px] items-center gap-3 border-t border-border-primary">
          <div className="w-[32%] space-y-1.5"><Bone className="h-3" style={{ width: `${width}%` }} /><Bone className="h-2.5 w-1/3" /></div>
          <div className="flex flex-1 justify-around">{[0, 1, 2, 3, 4].map(dot => <Bone key={dot} className="h-2.5 w-2.5 rounded-full" />)}</div>
          <Bone className="h-3 w-12" />
        </div>
      ))}
    </Skeleton>
  );
}

/** Two of SessionChangesPanel's Pane rows: name and Open Pane, then the changes line. */
function PaneChangeRowsSkeleton() {
  return (
    <Skeleton className="space-y-2">
      {[45, 60].map(width => (
        <div key={width} className="rounded-md bg-surface-secondary px-2 py-2">
          <div className="flex h-[18px] items-center justify-between gap-2"><Bone className="h-3" style={{ width: `${width}%` }} /><Bone className="h-3 w-14" /></div>
          <div className="mt-1 flex h-4 items-center"><Bone className="h-2.5 w-2/3" /></div>
        </div>
      ))}
    </Skeleton>
  );
}

/** Explorer and Diff live in a Pane's inspector, under these tabs. */
const INSPECTOR_TABS = {
  explorer: { tab: 'files', label: 'Files' },
  diff: { tab: 'changes', label: 'Changes' },
} satisfies Record<string, { tab: InspectorTab; label: string }>;
/** What a tab is, shown when it has no live agent state. A terminal's title already says it; Files and Changes are their own label. */
const PANEL_TYPE_LABELS = {
  terminal: null, chat: null, explorer: null, diff: null,
  browser: 'Page', editor: 'File', logs: 'Logs', notes: 'Notes', dashboard: 'Dashboard', 'setup-tasks': 'Setup tasks', device: 'Device', computer: 'Computer',
} satisfies Record<ToolPanelType, string | null>;

function PaneOverviewCard({ pane, sessionId, attachedAt }: { pane: OrchestrationSessionOverview['panes'][number]; sessionId: string; attachedAt?: string }) {
  const [detaching, setDetaching] = useState(false);
  const detach = async () => {
    if (!pane.machine || !attachedAt) return;
    setDetaching(true);
    try {
      const result = await API.orchestrationSessions.detach({ sessionId }, { paneId: pane.paneId, machineId: pane.machine.id, attachedAt });
      if (!result.success) throw new Error(result.error || 'Session update failed');
      await useOrchestrationSessionStore.getState().refresh();
    } catch (error) {
      showActionError('Could not detach the Pane', error);
    } finally {
      setDetaching(false);
    }
  };
  const setActiveSession = useSessionStore(state => state.setActiveSession);
  const navigateToSessions = useNavigationStore(state => state.navigateToSessions);
  // A Pane on another saved machine is read-only here; it opens from All machines.
  const remote = pane.machine;
  const readOnly = pane.missing || remote !== undefined;
  // A read-only viewer gets no state for members on the owner's other computers.
  const hostReadOnly = useReadOnlyHost();
  const openPane = () => {
    if (readOnly) return;
    setActiveSession(pane.paneId);
    navigateToSessions();
  };
  return (
    <div className="mt-2 rounded border border-border-primary bg-surface-secondary p-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0"><p className="truncate font-medium text-text-primary">{pane.name}</p><p className="truncate text-[10px] text-text-muted">{remote ? `On ${remote.label}${pane.branch ? ` · ${pane.branch}` : ''}` : pane.branch || 'Branch unknown'}{pane.archived ? ' · archived' : pane.missing ? ' · missing' : ''}{remote && (hostReadOnly ? ' · not shared with you' : ` \u00b7 ${remoteMemberStatus(remote)}`)}</p></div>
        {remote?.stale && attachedAt && !hostReadOnly && <button type="button" disabled={detaching} onClick={() => void detach()}
          className="shrink-0 rounded px-1.5 py-0.5 text-xs text-interactive hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-interactive">Detach</button>}
        {!readOnly && <button type="button" onClick={openPane} className="flex-shrink-0 rounded px-1.5 py-0.5 text-[10px] text-interactive hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-interactive">Open Pane</button>}
      </div>
      {pane.panels.length > 0 && <div className="-mx-1 mt-1">{pane.panels.map(panel => {
        const inspector = panel.type === 'explorer' || panel.type === 'diff' ? INSPECTOR_TABS[panel.type] : undefined;
        const stateLabel = panel.missing
          ? 'Missing'
          : panel.state !== 'unknown'
            ? `${panel.state.charAt(0).toUpperCase()}${panel.state.slice(1)}`
            : panel.type && PANEL_TYPE_LABELS[panel.type];
        const openPanel = () => {
          if (inspector) {
            const request: InspectorRequest = { sessionId: pane.paneId, tab: inspector.tab };
            window.dispatchEvent(new CustomEvent(OPEN_INSPECTOR_EVENT, { detail: request }));
            openPane();
          } else {
            void openPaneTarget({ paneId: pane.paneId, panelId: panel.panelId });
          }
        };
        return (
          <button key={panel.panelId} type="button" disabled={readOnly || panel.missing} onClick={openPanel}
            className="flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left text-[11px] enabled:hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
            <span className="flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center text-text-muted" aria-hidden="true">{panel.type && getPanelIcon(panel.type, { title: panel.title }, 'h-3.5 w-3.5')}</span>
            <span className="min-w-0 flex-1 truncate text-text-secondary">{inspector?.label ?? panel.title}</span>
            {panel.progress && <span className="max-w-[60%] truncate text-text-secondary" title={panel.progress}>{panel.progress}</span>}
            {stateLabel && <span className={cn('flex-shrink-0', panel.state === 'blocked' ? 'text-status-error' : panel.state === 'working' ? 'text-status-warning' : 'text-text-muted')}>{stateLabel}</span>}
          </button>
        );
      })}</div>}
      {pane.git && <p className="mt-1 text-[10px] text-text-muted">{pane.git.hasUncommittedChanges ? 'Uncommitted changes' : 'Clean working tree'}{pane.git.prNumber ? ` · PR #${pane.git.prNumber}` : ''}</p>}
    </div>
  );
}

function formatActivityTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}
