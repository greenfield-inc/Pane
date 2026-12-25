import type { App, BrowserWindow } from 'electron';
import type { CoreServices } from '../core/services';
import type { TaskQueue } from '../services/taskQueue';
import type { AnalyticsManager } from '../services/analyticsManager';
import type { SpotlightManager } from '../services/spotlightManager';
import type { SessionPrMonitor } from '../services/sessionPrMonitor';
import type { WorkspaceJournal } from '../services/workspaceJournal';
import type { WorkspaceStateReader } from '../services/workspaceStateReader';
import type { WorkspaceCursorStore } from '../services/workspaceCursorStore';
import type { WorkspaceWatchLeases } from '../services/workspaceWatchLeases';
import type { NamedLockService } from '../services/namedLockService';
import type { BackgroundActivity } from '../services/backgroundActivity';
import type { SessionInbox } from '../services/sessionInbox';
import type { ExpectedReportTracker } from '../services/expectedReports';
import type { NotifyService } from '../services/notify/notifyService';
import type { MachineHealthService } from '../services/machineHealth/machineHealthService';
import type { CleanupEngine } from '../services/machineHealth/cleanupEngine';
import type { FinishedPaneMonitor } from '../services/machineHealth/finishedPanes';
import type { MemoryRelief } from '../services/machineHealth/memoryRelief';
import type { OtherApps } from '../services/machineHealth/otherApps';
import type { ApprovalStore } from '../services/approvals/approvalStore';
import type { TodoService } from '../services/todos/todoService';
import type { SessionEvents } from '../services/sessionEvents/sessionEvents';
import type { AgentMessageService } from '../services/agentMessages/agentMessageService';
import type { LoopMoveResult } from '../services/loops/loopMove';
import type { SessionWebhooks } from '../services/webhooks/sessionWebhooks';
import type { SessionSnapshotService } from '../services/sessionSnapshots';
import type { JsonStoreImportOutcome } from '../database/jsonStoreImport';

export interface DaemonHostServices extends CoreServices {
  taskQueue: TaskQueue | null;
  getMainWindow: () => BrowserWindow | null;
  analyticsManager?: AnalyticsManager;
  spotlightManager: SpotlightManager;
  workspaceJournal?: WorkspaceJournal;
  sessionPrMonitor?: SessionPrMonitor;
  workspaceStateReader?: WorkspaceStateReader;
  workspaceCursorStore?: WorkspaceCursorStore;
  workspaceWatchLeases?: WorkspaceWatchLeases;
  namedLockService?: NamedLockService;
  /** Desktop only: whether Pane is away, so background checks that serve only the person's eyes pause. */
  backgroundActivity?: BackgroundActivity;
  sessionInbox?: SessionInbox;
  /** This machine's approvals (sessions.db). */
  approvalStore?: ApprovalStore;
  /** How moving session-inbox.json into it went on this start. */
  approvalImport?: JsonStoreImportOutcome;
  expectedReportTracker?: ExpectedReportTracker;
  notifyService?: NotifyService;
  /** Free disk, memory pressure and per-Pane process cost, sampled every minute. */
  machineHealth?: MachineHealthService;
  /** The one path machine health deletes through. */
  machineCleanup?: CleanupEngine;
  /** Finished Panes, checked every 6 hours. */
  finishedPanes?: FinishedPaneMonitor;
  /** Early pause under memory pressure and leftover processes. */
  memoryRelief?: MemoryRelief;
  otherApps?: OtherApps;
  /** To-dos (D-409): this machine's to-dos, their supervisor and load gate. */
  todoService?: TodoService;
  /** T-104: agent-to-agent messages (M-n) and their replies. */
  agentMessageService?: AgentMessageService;
  sessionEvents?: SessionEvents;
  /** This start's move of loops to Session triggers, and what the person still has to be told about it. */
  movedLoops?: Promise<LoopMoveResult>;
  /** Webhook triggers' addresses, secrets and recent calls on this computer. */
  sessionWebhooks?: SessionWebhooks;
  /** Host snapshots of this machine's chat Sessions for the owner's other machines (T-116 PR 4). */
  sessionSnapshots?: SessionSnapshotService;
}

export interface AppServices extends DaemonHostServices {
  app: App;
}
