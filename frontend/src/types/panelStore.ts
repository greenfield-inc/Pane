import { ToolPanel, SessionPanelLayout, PanelActivationRequest } from '../../../shared/types/panels';
import { AgentState } from '../../../shared/types/agentStatus';

export type TabActivationRequest = PanelActivationRequest & { openerPanelId?: string };

export interface PanelStore {
  // State (using plain objects instead of Maps for React reactivity)
  panels: Record<string, ToolPanel[]>;        // sessionId -> panels
  activePanels: Record<string, string>;       // sessionId -> active panelId
  activityStatus: Record<string, 'active' | 'idle'>; // panelId -> status
  agentStatus: Record<string, AgentState>;    // panelId -> detected agent state (blocked/working/idle)
  agentStatusSession: Record<string, string>; // panelId -> sessionId (so status rolls up without panels loaded)
  agentStatusReason: Record<string, string | null>; // panelId -> rule id behind the last status event
  couldNotStart: Record<string, string>; // panelId -> why its agent couldn't start; means something only while its agentStatus is blocked
  agentStatusSnapshotVersion: number; // Snapshots and terminal endings silently rebaseline notification subscribers
  lastFinish: { panelId: string } | null; // The last tab whose agent worked and went idle: a new object each time
  lastActivityAt: Record<string, string>;     // panelId -> last PTY output timestamp
  unviewedCompletedActivity: Record<string, string>; // sessionId -> completion timestamp
  finishedWhileBusy: Record<string, string>; // panelId -> sessionId: an agent finished while another tab kept its Pane busy

  // Layout state for split tab groups
  layouts: Record<string, SessionPanelLayout>;   // sessionId -> layout tree
  focusedGroupIds: Record<string, string>;        // sessionId -> focused group id
  // Tabs the host or `panes focus` asked to bring forward, applied once that Pane's layout has loaded
  activationRequests: Record<string, TabActivationRequest>; // sessionId -> request

  // Synchronous state update actions
  removeBrowserPanelsForHostSwitch: () => void;
  setPanels: (sessionId: string, panels: ToolPanel[]) => void;
  setActivePanel: (sessionId: string, panelId: string) => void;
  addPanel: (panel: ToolPanel) => void;
  removePanel: (sessionId: string, panelId: string) => void;
  updatePanelState: (panel: ToolPanel) => void;
  setActivityStatus: (panelId: string, status: 'active' | 'idle', lastActivityAt?: string) => void;
  clearActivityStatus: (panelId: string) => void;
  setAgentStatus: (panelId: string, sessionId: string, state: AgentState, reason?: string | null, couldNotStart?: string) => void;
  clearAgentStatus: (panelId: string) => void;
  /** Drop every per-panel status entry, without needing the session id. */
  forgetPanel: (panelId: string) => void;
  /** Drop every per-panel status entry belonging to a deleted or archived session. */
  forgetSession: (sessionId: string) => void;
  /** This tab's agent finished; its Pane counts as done once every tab in it has settled. */
  noteFinished: (panelId: string, sessionId: string) => void;
  markUnviewedCompletedActivity: (sessionId: string, completedAt?: string) => void;
  clearUnviewedCompletedActivity: (sessionId: string) => void;

  // Layout actions
  setLayout: (sessionId: string, layout: SessionPanelLayout) => void;
  setFocusedGroup: (sessionId: string, groupId: string) => void;
  requestActivation: (request: TabActivationRequest) => void;
  clearActivationRequest: (sessionId: string) => void;

  // Getters
  getSessionPanels: (sessionId: string) => ToolPanel[];
  getActivePanel: (sessionId: string) => ToolPanel | undefined;
  getPanelActivityStatus: (panelId: string) => 'active' | 'idle';
  getSessionActivityStatus: (sessionId: string) => 'active' | 'idle';
  getPanelAgentState: (panelId: string) => AgentState | undefined;
  getSessionAgentState: (sessionId: string) => AgentState;
  hasUnviewedCompletedActivity: (sessionId: string) => boolean;
  getLayout: (sessionId: string) => SessionPanelLayout | undefined;
  getFocusedGroupId: (sessionId: string) => string | undefined;
}
