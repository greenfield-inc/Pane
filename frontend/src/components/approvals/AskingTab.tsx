import { useEffect, useState, type ReactNode } from 'react';
import type { ToolPanel } from '../../../../shared/types/panels';
import type { Session } from '../../types/session';
import { SessionProvider } from '../../contexts/SessionProvider';
import { panelApi } from '../../services/panelApi';
import { usePanelStore } from '../../stores/panelStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { useSessionStore } from '../../stores/sessionStore';
import { useTabInCard } from '../../stores/cardTabStore';
import { useRemoteRuntimeState } from '../../hooks/useRemoteRuntimeState';
import { API } from '../../utils/api';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { PanelContainer } from '../panels/PanelContainer';
import { TerminalSkeleton } from '../panels/TerminalSkeleton';
import { LoadingStatus } from '../ui/Skeleton';

/** What `sessions:get` says of a Pane in no Pane list: a Session's hidden one, an archived one, or none (`pane: null`). */
type PaneRead = { pane: Session | null } | { failure: string };

async function readPane(paneId: string): Promise<PaneRead> {
  try {
    const answer = await API.sessions.get(paneId);
    if (answer.success) return { pane: answer.data ?? null };
    // Main's words when no Pane has the id; any other error is a read that failed.
    return answer.error === 'Session not found' ? { pane: null } : { failure: answer.error ?? 'Pane did not say why.' };
  } catch (error) {
    return { failure: ipcErrorMessage(error, 'Pane did not say why.') };
  }
}

/** A tab's Pane and tabs: from this window's stores, else read from the computer it shows, again once that reconnects. */
function useTabPlace(paneId: string, connected: boolean) {
  const listed = useSessionStore((state) => state.sessions.find((candidate) => candidate.id === paneId));
  const session = useOrchestrationSessionStore((state) => state.sessions.find((candidate) => candidate.internalSessionId === paneId));
  const stored = usePanelStore((state) => state.panels[paneId]);
  const [read, setRead] = useState<PaneRead | null>(null);
  const [loaded, setLoaded] = useState<ToolPanel[] | null>(null);
  const isListed = listed !== undefined;
  useEffect(() => {
    if (isListed || !connected) return;
    let live = true;
    const readAgain = () => {
      void useOrchestrationSessionStore.getState().refresh();
      void readPane(paneId).then((next) => { if (live) setRead(next); });
    };
    readAgain();
    // Archiving or renaming its Session, here or from anywhere else.
    window.addEventListener('orchestration-sessions-changed', readAgain);
    return () => { live = false; window.removeEventListener('orchestration-sessions-changed', readAgain); };
  }, [paneId, isListed, connected]);
  const hasStored = Boolean(stored?.length);
  useEffect(() => {
    if (hasStored || !connected) return;
    let live = true;
    // Read only: this Pane's own view owns its store entry and layout.
    panelApi.loadPanelsForSession(paneId).then((panels) => { if (live) setLoaded(panels); }, (error) => { if (live) setRead({ failure: ipcErrorMessage(error, 'Pane did not say why.') }); });
    const change = (next: (panels: ToolPanel[]) => ToolPanel[]) => setLoaded((panels) => panels && next(panels));
    const updated = window.electronAPI.events.onPanelUpdated((panel) => change((panels) => panels.map((known) => (known.id === panel.id ? panel : known))));
    const deleted = window.electronAPI.events.onPanelDeleted(({ panelId }) => change((panels) => panels.filter((known) => known.id !== panelId)));
    return () => { live = false; updated(); deleted(); };
  }, [paneId, hasStored, connected]);
  const pane = listed ?? (read && 'pane' in read ? read.pane : undefined);
  return {
    pane,
    // The hidden Pane keeps the name its Session was made with.
    name: session?.name ?? pane?.name ?? '',
    archived: session?.archived === true || pane?.archived === true,
    panels: hasStored ? stored : loaded,
    failure: read && 'failure' in read ? read.failure : undefined,
  };
}

/**
 * A card's linked tab, live, inside its own Pane's context (a Session's own tab is in its hidden Pane). `machine`
 * names the computer the window shows, when it isn't this one. `header`: drawn above the tab once Pane
 * has found it, from Pane's own record of the Pane or Session and the tab.
 */
export function AskingTab({ paneId, panelId, machine, header }: { paneId: string; panelId: string; machine?: string; header: (name: string, panel: ToolPanel) => ReactNode }) {
  const { connectionState } = useRemoteRuntimeState();
  const connected = connectionState.mode !== 'remote' || connectionState.status === 'connected';
  const { pane, name, archived, panels, failure } = useTabPlace(paneId, connected);
  const panel = panels?.find((candidate) => candidate.id === panelId);
  const missing = archived ? `${name} is archived, so its tab isn’t open. Restore it to open the tab.`
    : pane && panel ? undefined
      : !connected ? `${machine ?? 'The computer this window shows'} isn’t connected now, so its tab can’t show. It shows once ${machine ?? 'it'} answers.`
        : pane === null ? `Pane didn’t find this tab on ${machine ?? 'this computer'}: no Pane or Session ${machine ? 'there' : 'here'} has it.`
          : failure !== undefined ? `Pane couldn’t read this tab: ${failure}`
            : pane && panels ? `This tab was closed in ${name}.` : undefined;
  if (missing) return <p className="p-6 text-[13px] text-text-tertiary" data-testid="approval-origin-missing">{missing}</p>;
  // An asking tab is an agent's terminal: its screen, from the last time it was shown here.
  if (!pane || !panel) return (
    <div className="relative min-h-0 flex-1 bg-[var(--color-terminal-bg)]">
      <LoadingStatus label="Loading its tab" />
      <TerminalSkeleton panelId={panelId} />
    </div>
  );
  return <>{header(name, panel)}<TabInCard key={panel.id} pane={pane} panel={panel} /></>;
}

function TabInCard({ pane, panel }: { pane: Session; panel: ToolPanel }) {
  const card = useTabInCard(panel.id);
  return (
    <div className="relative min-h-0 flex-1" data-testid="approval-origin-tab">
      <SessionProvider session={pane}>
        <PanelContainer panel={panel} isActive autoFocus={false} card={card} />
      </SessionProvider>
    </div>
  );
}
