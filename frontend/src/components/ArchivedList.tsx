import { paneDeletedForGood } from './chatTab/useKeptDraft';
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { ChevronDown, ChevronRight, Archive, ArchiveRestore, Trash2 } from 'lucide-react';
import { useSessionStore } from '../stores/sessionStore';
import { useNavigationStore } from '../stores/navigationStore';
import { Bone, Skeleton, SkeletonSwap, TextBone, LoadingStatus } from './ui/Skeleton';
import { API } from '../utils/api';
import { ipcErrorMessage } from '../utils/ipcErrorMessage';
import { showActionError } from '../stores/errorStore';
import type { Session } from '../types/session';
import type { Project } from '../types/project';
import { MovedSessionRow } from './MovedSessionRow';
import { isArchivedOrchestrationSession, useOrchestrationSessionStore } from '../stores/orchestrationSessionStore';
import { restoreArchivedPanes } from './orchestrationSessionActions';

type ArchivedProject = Project & { sessions: Session[] };

/** A hover or focus reloads the list when it is older than this, so the count stays current. */
const ARCHIVED_STALE_MS = 15_000;

/**
 * Archived Panes (by project) and archived Sessions on the active host, with what you can do to
 * them. Nothing loads until `load` runs: the archive icon calls it on hover, focus and open.
 */
export function useArchivedSessions() {
  const [archivedProjects, setArchivedProjects] = useState<ArchivedProject[]>([]);
  const [isLoadingArchived, setIsLoadingArchived] = useState(false);
  const [hasLoadedArchived, setHasLoadedArchived] = useState(false);
  const [orchestrationRestoreError, setOrchestrationRestoreError] = useState<string | null>(null);
  const loadedAt = useRef(0);
  const deletingAll = useRef(false);

  const setActiveSession = useSessionStore(s => s.setActiveSession);
  const activeSessionId = useSessionStore(s => s.activeSessionId);
  const navigateToSessions = useNavigationStore(s => s.navigateToSessions);
  const orchestrationSessions = useOrchestrationSessionStore(s => s.sessions);
  const refreshOrchestrationSessions = useOrchestrationSessionStore(s => s.refresh);
  const updateOrchestrationSession = useOrchestrationSessionStore(s => s.update);
  const archivedOrchestrationSessions = useMemo(
    () => orchestrationSessions
      .filter(session => isArchivedOrchestrationSession(session))
      .slice()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [orchestrationSessions],
  );
  const archivedPaneCount = useMemo(
    () => archivedProjects.reduce((sum, project) => sum + project.sessions.length, 0),
    [archivedProjects],
  );
  /** Archived Panes and Sessions, once the Panes have loaded. */
  const archivedCount = hasLoadedArchived ? archivedPaneCount + archivedOrchestrationSessions.length : null;

  /** Resolves to the list it loaded, or null when the load failed. */
  const loadArchivedSessions = useCallback(async (): Promise<ArchivedProject[] | null> => {
    try {
      setIsLoadingArchived(true);
      const response = await API.sessions.getArchivedWithProjects();
      if (response.success && response.data) {
        // SAFETY: The named IPC/API channel contract establishes this response payload type.
        const projects = response.data as ArchivedProject[];
        setArchivedProjects(projects);
        loadedAt.current = Date.now();
        return projects;
      }
      console.error('Failed to load archived sessions:', response.error);
    } catch (e) {
      console.error('Failed to load archived sessions:', e);
    } finally {
      setIsLoadingArchived(false);
      setHasLoadedArchived(true);
    }
    return null;
  }, []);

  /** Loads both lists; with `ifStale`, only when the last load is old. */
  const load = useCallback((options?: { ifStale?: boolean }) => {
    if (options?.ifStale && Date.now() - loadedAt.current < ARCHIVED_STALE_MS) return;
    void loadArchivedSessions();
    if (useOrchestrationSessionStore.getState().availability !== 'unavailable') {
      void refreshOrchestrationSessions();
    }
  }, [loadArchivedSessions, refreshOrchestrationSessions]);

  // Archived Panes belong to the active host; reload them once they've been shown.
  useEffect(() => {
    if (!hasLoadedArchived) return;
    return window.electronAPI?.events?.onRemoteDaemonResyncRequested?.(() => { void loadArchivedSessions(); });
  }, [hasLoadedArchived, loadArchivedSessions]);

  const restoreSession = async (sessionId: string) => {
    try {
      const response = await API.sessions.restore(sessionId);
      if (response.success) {
        void loadArchivedSessions();
        if (response.data?.note) showActionError('The Pane is back, but check its branch', response.data.note);
      } else showActionError('Could not restore the Pane', response.error);
    } catch (e) {
      console.error('Failed to restore session:', e);
      showActionError('Could not restore the Pane', e);
    }
  };

  const restoreOrchestrationSession = async (sessionId: string) => {
    setOrchestrationRestoreError(null);
    try {
      const moved = archivedOrchestrationSessions.find(session => session.id === sessionId && session.move?.state === 'moved');
      await updateOrchestrationSession(
        { sessionId },
        { archived: false },
      );
      // A Session that moved away archived its Panes; Restore here brings them back, uncommitted work included.
      if (moved) {
        await restoreArchivedPanes(moved.associations.filter(association => !association.machine).map(association => association.paneId));
        // Restored Panes leave the Archived list now, not on the next reload.
        await loadArchivedSessions();
      }
      // Keep the current Session selected when a historical Session is restored.
      await refreshOrchestrationSessions();
    } catch (cause) {
      setOrchestrationRestoreError(ipcErrorMessage(cause, 'Failed to restore Session'));
    }
  };

  const permanentDeleteSession = async (session: Session) => {
    const sessionName = session.name || 'Untitled';
    const confirmed = window.confirm(
      `Permanently delete archived pane "${sessionName}"?\n\nThis removes it from Pane history and cannot be undone.`,
    );
    if (!confirmed) return;

    try {
      const response = await API.sessions.permanentDelete(session.id);
      if (!response.success) {
        showActionError('Could not delete the Pane', response.error);
        return;
      }
      paneDeletedForGood(session.id);
      if (activeSessionId === session.id) {
        await setActiveSession(null);
        navigateToSessions();
      }
      void loadArchivedSessions();
    } catch (e) {
      console.error('Failed to permanently delete session:', e);
      showActionError('Could not delete the Pane', e);
    }
  };

  const permanentDeleteAll = async () => {
    if (deletingAll.current) return;
    deletingAll.current = true;
    try {
      // The list on screen can be old, so the question counts what is archived now.
      const projects = await loadArchivedSessions();
      if (!projects) {
        showActionError('Could not delete the archived Panes', 'Pane could not load the list of archived Panes.');
        return;
      }
      const sessionIds = projects.flatMap(project => project.sessions.map(session => session.id));
      if (sessionIds.length === 0) return;

      const confirmed = window.confirm(
        `Permanently delete all ${sessionIds.length} archived panes?\n\nThis removes them from Pane history and cannot be undone.`,
      );
      if (!confirmed) return;

      // Only the Panes just confirmed go: one archived since then stays, and the host refuses one restored since then.
      const failures = new Set<string>();
      for (const sessionId of sessionIds) {
        try {
          const response = await API.sessions.permanentDelete(sessionId);
          if (!response.success) throw new Error(response.error);
          paneDeletedForGood(sessionId);
        } catch (e) {
          console.error('Failed to permanently delete session:', e);
          failures.add(ipcErrorMessage(e, 'Pane did not say why.'));
          continue;
        }
        if (useSessionStore.getState().activeSessionId === sessionId) {
          await setActiveSession(null);
          navigateToSessions();
        }
      }
      if (failures.size > 0) showActionError('Could not delete every archived Pane', [...failures].join('\n'));
      void loadArchivedSessions();
    } finally {
      deletingAll.current = false;
    }
  };

  const openSession = (sessionId: string) => {
    void setActiveSession(sessionId);
    navigateToSessions();
  };

  return {
    archivedProjects, archivedOrchestrationSessions, archivedPaneCount, archivedCount,
    isLoadingArchived, hasLoadedArchived, orchestrationRestoreError,
    load, restoreSession, restoreOrchestrationSession, permanentDeleteSession, permanentDeleteAll, openSession,
  };
}

export type ArchivedSessions = ReturnType<typeof useArchivedSessions>;

const ROW_ACTION = 'needs-full-access relative z-10 flex-shrink-0 p-1 rounded text-text-muted hover:bg-surface-hover transition-all opacity-0 group-hover/archived:opacity-100 group-focus-within/archived:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle';

/** The archived Sessions and Panes, as the archive popover shows them. `onOpen` runs after a Pane opens. */
export function ArchivedSessionsList({ archived, onOpen }: { archived: ArchivedSessions; onOpen?: () => void }) {
  const expandedArchivedProjects = useNavigationStore(s => s.expandedArchivedProjects);
  const toggleArchivedProjectExpanded = useNavigationStore(s => s.toggleArchivedProjectExpanded);
  const {
    archivedProjects, archivedOrchestrationSessions, archivedPaneCount, archivedCount,
    isLoadingArchived, hasLoadedArchived, orchestrationRestoreError,
  } = archived;

  const toggleArchivedProject = (id: number) => {
    const projectIds = toggleArchivedProjectExpanded(id);
    void window.electronAPI.uiState.saveExpandedArchivedProjects(projectIds).catch(error => {
      console.error('Failed to save expanded archived projects:', error);
    });
  };

  return (
    <section aria-label="Archived" data-testid="archived-list">
      <div className="group/archived-header flex items-center gap-1 px-2.5 pb-1 pt-1.5">
        <span className="flex-1 text-[11px] font-medium text-text-tertiary">Archived</span>
        {hasLoadedArchived && archivedPaneCount > 0 && (
          <button
            type="button"
            onClick={() => void archived.permanentDeleteAll()}
            className="needs-full-access flex-shrink-0 p-1 rounded text-text-muted hover:text-status-error hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
            title="Permanently delete all archived panes"
            aria-label="Permanently delete all archived panes"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        )}
        {archivedCount !== null && (
          <span className="text-[11px] text-text-muted tabular-nums">{archivedCount}</span>
        )}
      </div>
      {orchestrationRestoreError && (
        <p role="alert" className="px-2.5 py-1 text-xs text-status-error">{orchestrationRestoreError}</p>
      )}

      <div className="pb-1 max-h-[40vh] overflow-y-auto">
        <SkeletonSwap loading={isLoadingArchived && !hasLoadedArchived} skeleton={
          <>
            <LoadingStatus label="Loading archived Sessions and Panes" />
            <Skeleton>
              <div className="pb-1">
                <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide"><TextBone text="Sessions" /></p>
                {[44, 32].map(width => (
                  <div key={width} className="flex h-8 items-center gap-2 pl-5 pr-1">
                    <Bone className="h-3 w-3 flex-shrink-0" />
                    <Bone className="h-3" style={{ width: `${width}%` }} />
                  </div>
                ))}
              </div>
              <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide"><TextBone text="Panes" /></p>
              {[38, 50].map(width => (
                <div key={width} className="flex h-7 items-center gap-2 pl-2.5 pr-2.5">
                  <Bone className="h-3 w-3 flex-shrink-0" />
                  <Bone className="h-3" style={{ width: `${width}%` }} />
                  <Bone className="ml-auto h-2.5 w-2" />
                </div>
              ))}
            </Skeleton>
          </>
        }>
          <>
            <div data-testid="archived-orchestration-sessions" className="pb-1">
              <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-text-muted">Sessions</p>
              {archivedOrchestrationSessions.length === 0 && <p className="px-2.5 py-1.5 text-xs text-text-tertiary">No archived Sessions</p>}
              {archivedOrchestrationSessions.map(session => session.move?.state === 'moved' ? (
                <MovedSessionRow key={`archived-orchestration-${session.id}`} session={session} mark={session.move} onRestore={archived.restoreOrchestrationSession} />
              ) : (
                <div
                  key={`archived-orchestration-${session.id}`}
                  data-testid={`archived-orchestration-session-${session.id}`}
                  className="group/archived relative flex items-center gap-2 pl-5 pr-1 py-1.5 rounded hover:bg-surface-hover transition-colors"
                >
                  <Archive className="h-3 w-3 flex-shrink-0 text-text-muted" />
                  <span className="min-w-0 flex-1 truncate text-xs text-text-tertiary">
                    {session.name || 'Untitled'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void archived.restoreOrchestrationSession(session.id)}
                    className={`${ROW_ACTION} hover:text-status-success`}
                    title={`Restore Session ${session.name || 'Untitled'}`}
                    aria-label={`Restore Session ${session.name || 'Untitled'}`}
                  >
                    <ArchiveRestore className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
            <p className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-text-muted">Panes</p>
            {archivedPaneCount === 0 && <p className="px-2.5 py-1.5 text-xs text-text-tertiary">No archived Panes</p>}
            {archivedProjects.map(project => {
              const isExpanded = expandedArchivedProjects.has(project.id);
              return (
                <div key={`archived-${project.id}`}>
                  <button
                    type="button"
                    onClick={() => toggleArchivedProject(project.id)}
                    aria-expanded={isExpanded}
                    aria-controls={`archived-project-${project.id}`}
                    className="w-full flex items-center gap-2 pl-2.5 pr-2.5 py-1.5 rounded text-xs text-text-tertiary hover:text-text-secondary hover:bg-surface-hover transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring-subtle"
                  >
                    {isExpanded ? (
                      <ChevronDown className="w-3 h-3 flex-shrink-0" />
                    ) : (
                      <ChevronRight className="w-3 h-3 flex-shrink-0" />
                    )}
                    <span className="truncate">{project.name}</span>
                    <span className="ml-auto text-text-muted text-[10px]">{project.sessions.length}</span>
                  </button>
                  {isExpanded && <div id={`archived-project-${project.id}`}>{project.sessions.map(session => (
                    <div
                      key={session.id}
                      className="group/archived relative flex items-center gap-1 pl-5 pr-1 py-1.5 rounded hover:bg-surface-hover transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => { archived.openSession(session.id); onOpen?.(); }}
                        aria-label={`Open archived pane ${session.name || 'Untitled'}`}
                        className="absolute inset-0 z-0 rounded focus:outline-none focus:ring-2 focus:ring-inset focus:ring-interactive"
                      />
                      <div className="relative z-10 pointer-events-none flex-1 text-left min-w-0">
                        <div className="flex items-center gap-2 min-w-0">
                          <Archive className="w-3 h-3 flex-shrink-0 text-text-muted" />
                          <span className="text-xs text-text-tertiary truncate">
                            {session.name || 'Untitled'}
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); void archived.restoreSession(session.id); }}
                        className={`${ROW_ACTION} hover:text-status-success`}
                        title={`Restore ${session.name || 'Untitled'}`}
                        aria-label={`Restore ${session.name || 'Untitled'}`}
                      >
                        <ArchiveRestore className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); void archived.permanentDeleteSession(session); }}
                        className={`${ROW_ACTION} hover:text-status-error`}
                        title={`Permanently delete ${session.name || 'Untitled'}`}
                        aria-label={`Permanently delete ${session.name || 'Untitled'}`}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}</div>}
                </div>
              );
            })}
          </>
        </SkeletonSwap>
      </div>
    </section>
  );
}
