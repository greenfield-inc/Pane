import { useCallback, useEffect, useMemo, useState } from 'react';
import { Server, X } from 'lucide-react';
import type { SessionPanelLayout, ToolPanel } from '../../../shared/types/panels';
import { SSH_HOSTS_SESSION_ID } from '../../../shared/types/sshHosts';
import { SessionProvider } from '../contexts/SessionProvider';
import { panelApi } from '../services/panelApi';
import { confirmTerminalClose } from './terminalClose';
import type { Session } from '../types/session';
import { API } from '../utils/api';
import { useConfigStore } from '../stores/configStore';
import { usePanelStore } from '../stores/panelStore';
import { getActiveRemoteHostId } from '../../../shared/types/remoteDaemon';
import { useSshHostsStore } from '../stores/sshHostsStore';
import { PanelTabStrip } from './panels/PanelTabStrip';
import { SplitLayout } from './panels/SplitLayout';
import { TabStripSkeleton } from './panels/TabStripSkeleton';
import { TerminalSkeleton } from './panels/TerminalSkeleton';
import { LoadingStatus, useSkeletonHold } from './ui/Skeleton';

const EMPTY_PANELS: ToolPanel[] = [];
const GROUP_ID = 'ssh-hosts';
const noop = () => {};

/**
 * The built-in SSH view: one terminal tab per opened host, owned by a hidden
 * project-free Session. With no tabs open it lists the hosts to pick from.
 * Each Pane this window drives has its own SSH Session, so a host switch
 * starts the view over.
 */
export function SshView() {
  const hostId = useConfigStore(state => state.config ? getActiveRemoteHostId(state.config.remoteDaemon) : undefined);
  return <SshViewForHost key={hostId ?? 'local'} />;
}

function SshViewForHost() {
  const panels = usePanelStore(state => state.panels[SSH_HOSTS_SESSION_ID] ?? EMPTY_PANELS);
  const storedActiveId = usePanelStore(state => state.activePanels[SSH_HOSTS_SESSION_ID]);
  const hosts = useSshHostsStore(state => state.hosts);
  const openError = useSshHostsStore(state => state.error);
  const refreshHosts = useSshHostsStore(state => state.refresh);
  const openHost = useSshHostsStore(state => state.open);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    void refreshHosts();
    let cancelled = false;
    setError(null);
    // Tabs opened or closed while the saved list is in flight are newer than it.
    let loading = true;
    const createdWhileLoading = new Map<string, ToolPanel>();
    const deletedWhileLoading = new Set<string>();
    void panelApi.loadPanelsForSession(SSH_HOSTS_SESSION_ID).then(saved => {
      if (cancelled) return;
      loading = false;
      const panels = [
        ...saved,
        ...[...createdWhileLoading.values()].filter(panel => !saved.some(known => known.id === panel.id)),
      ].filter(panel => !deletedWhileLoading.has(panel.id));
      const store = usePanelStore.getState();
      store.setPanels(SSH_HOSTS_SESSION_ID, panels);
      const active = store.activePanels[SSH_HOSTS_SESSION_ID];
      if (!active || !panels.some(panel => panel.id === active)) {
        const remembered = panels.find(panel => panel.state.isActive) ?? panels[0];
        if (remembered) store.setActivePanel(SSH_HOSTS_SESSION_ID, remembered.id);
      }
      setLoaded(true);
    }).catch(() => {
      if (!cancelled) setError('Could not load your SSH tabs.');
    });
    const events = window.electronAPI.events;
    const created = events.onPanelCreated(panel => {
      if (panel.sessionId !== SSH_HOSTS_SESSION_ID) return;
      if (loading) createdWhileLoading.set(panel.id, panel);
      usePanelStore.getState().addPanel(panel);
    });
    const updated = events.onPanelUpdated(panel => {
      if (panel.sessionId === SSH_HOSTS_SESSION_ID) usePanelStore.getState().updatePanelState(panel);
    });
    const deleted = events.onPanelDeleted(event => {
      if (event.sessionId !== SSH_HOSTS_SESSION_ID) return;
      if (loading) deletedWhileLoading.add(event.panelId);
      usePanelStore.getState().removePanel(SSH_HOSTS_SESSION_ID, event.panelId);
    });
    return () => {
      cancelled = true;
      created();
      updated();
      deleted();
    };
  }, [refreshHosts, loadAttempt]);

  const tabs = useMemo(() => panels.filter(panel => panel.type === 'terminal'), [panels]);
  // The Session exists once a host has been opened; its terminals read it from context.
  const [session, setSession] = useState<Session | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sessionAttempt, setSessionAttempt] = useState(0);
  const hasTabs = tabs.length > 0;
  useEffect(() => {
    if (!hasTabs || session) return;
    let cancelled = false;
    setSessionError(null);
    const fail = () => { if (!cancelled) setSessionError('Could not load the SSH view. Retry, and if it keeps failing, check the connection to the machine this window controls.'); };
    API.sessions.get(SSH_HOSTS_SESSION_ID).then(response => {
      if (cancelled) return;
      if (response.success && response.data) setSession(response.data);
      else fail();
    }).catch(fail);
    return () => { cancelled = true; };
  }, [hasTabs, session, sessionAttempt]);
  const activePanelId = tabs.some(panel => panel.id === storedActiveId) ? storedActiveId ?? null : tabs[0]?.id ?? null;
  const layout = useMemo<SessionPanelLayout>(() => ({
    version: 1,
    root: { type: 'group', id: GROUP_ID, panelIds: tabs.map(panel => panel.id), activePanelId },
    focusedGroupId: GROUP_ID,
  }), [tabs, activePanelId]);

  const selectPanel = useCallback((panel: ToolPanel) => {
    useSshHostsStore.setState({ error: null });
    usePanelStore.getState().setActivePanel(SSH_HOSTS_SESSION_ID, panel.id);
    void panelApi.setActivePanel(SSH_HOSTS_SESSION_ID, panel.id).catch(() => {});
  }, []);
  const selectGroupPanel = useCallback((_groupId: string, panel: ToolPanel) => selectPanel(panel), [selectPanel]);
  const closePanel = useCallback(async (panel: ToolPanel) => {
    if (!await confirmTerminalClose(panel)) return;
    void panelApi.deletePanel(panel.id).then(() => {
      usePanelStore.getState().removePanel(SSH_HOSTS_SESSION_ID, panel.id);
    }).catch(() => setError('Could not close the tab. Please try again.'));
  }, []);

  // The skeleton waits 150 ms, stays 300 ms once shown, then the view fades in.
  const hold = useSkeletonHold(!loaded && !error);
  if (!loaded || hold.holding) {
    return <div className="flex min-w-0 min-h-0 flex-1 flex-col overflow-hidden bg-bg-primary">
      {error ? <LoadFailure message={`${error} Retry, and if it keeps failing, check the connection to the machine this window controls.`} onRetry={() => setLoadAttempt(value => value + 1)} />
        : <>
          <LoadingStatus label="Opening SSH" />
          <TabStripSkeleton titles={['ssh']} addButton={false} />
          <div className="relative min-h-0 flex-1 bg-[var(--color-terminal-bg)]"><TerminalSkeleton /></div>
        </>}
    </div>;
  }

  const alert = error ?? openError;
  const dismissAlert = () => {
    setError(null);
    useSshHostsStore.setState({ error: null });
  };
  return (
    <div data-testid="ssh-view" className={`ph-no-capture ${hold.reveal ? 'skeleton-reveal ' : ''}flex min-w-0 min-h-0 flex-1 flex-col overflow-hidden bg-bg-primary`}>
      {hasTabs && <div className="flex min-h-9 items-center border-b border-border-primary bg-bg-chrome px-2">
        <PanelTabStrip panels={tabs} activePanelId={activePanelId} idNamespace="top" alwaysShowClose
          onPanelSelect={selectPanel} onPanelClose={closePanel} />
      </div>}
      {alert && !hasTabs && <p role="alert" className="px-3 py-1 text-xs text-status-error">{alert}</p>}
      {hasTabs ? (
        <div className="relative min-h-0 flex-1">
          {/* Over the stage, so showing it never resizes a terminal. */}
          {alert && <div role="alert" className="absolute left-1/2 top-2 z-40 flex max-w-[min(36rem,90%)] -translate-x-1/2 items-start gap-2 rounded border border-border-primary bg-surface-primary py-1 pl-2 pr-1 text-xs text-status-error shadow-sm">
            <span>{alert}</span>
            <button type="button" aria-label="Dismiss" onClick={dismissAlert}
              className="inline-flex h-4 w-4 flex-shrink-0 items-center justify-center rounded text-text-tertiary hover:bg-surface-hover hover:text-text-primary focus:outline-none focus:ring-2 focus:ring-interactive">
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>}
          {sessionError && <LoadFailure message={sessionError} onRetry={() => setSessionAttempt(value => value + 1)} />}
          {session && <SessionProvider session={session}>
            <SplitLayout layout={layout} panels={tabs} focusedGroupId={GROUP_ID} isMainRepo={false}
              onSizesChange={noop} onPanelSelect={selectGroupPanel} onPanelClose={closePanel} onFocusGroup={noop}
              showAddTool={false} alwaysShowClose />
          </SessionProvider>}
        </div>
      ) : (
        <SshHostPicker hosts={hosts} onOpen={alias => { void openHost(alias); }} />
      )}
    </div>
  );
}

function LoadFailure({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex items-center gap-3 p-6 text-sm text-text-secondary">
      {message}
      <button type="button" onClick={onRetry}
        className="flex-shrink-0 rounded bg-surface-secondary px-3 py-1.5 text-text-primary hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-interactive">Retry</button>
    </div>
  );
}

function SshHostPicker({ hosts, onOpen }: { hosts: string[]; onOpen: (alias: string) => void }) {
  return (
    <div className="flex flex-1 flex-col items-center overflow-y-auto px-6 py-12">
      <div className="w-full max-w-md">
        <h2 className="text-base font-semibold text-text-primary">SSH hosts</h2>
        <p className="mt-1 text-sm text-text-secondary">
          {hosts.length > 0
            ? 'Hosts from your SSH config. Pick one to open a terminal that runs ssh with your own keys.'
            : 'No hosts found. Add a Host entry to ~/.ssh/config and it shows up here.'}
        </p>
        {hosts.length > 0 && <ul className="mt-4 flex flex-col gap-1" aria-label="SSH hosts">
          {hosts.map(alias => (
            <li key={alias}>
              <button type="button" onClick={() => onOpen(alias)}
                className="flex h-9 w-full items-center gap-2 rounded-md border border-border-primary bg-surface-primary px-3 text-left text-sm text-text-primary hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-interactive">
                <Server className="h-4 w-4 flex-shrink-0 text-text-tertiary" aria-hidden="true" />
                <span className="truncate">{alias}</span>
              </button>
            </li>
          ))}
        </ul>}
      </div>
    </div>
  );
}
