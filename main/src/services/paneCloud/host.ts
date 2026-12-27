import fs from 'fs';
import path from 'path';
import type { AppServices } from '../../ipc/types';
import type { OrchestrationSessionRecord } from '../../../../shared/types/orchestrationSession';
import type { TerminalPanelState, ToolPanel } from '../../../../shared/types/panels';
import { effectiveCustomResume, isAgentFarmLaunchCommand } from '../../../../shared/types/customCommandResume';
import { getAppDirectory } from '../../utils/appDirectory';
import { bundledAgentFarm, paneAgentFarmProcess } from '../agentFarm/bundledAgentFarm';
import { profilesOn } from '../agentFarm/profilesFeature';
import { isTranscriptAgent } from '../agentTranscript';
import { thisMachineName } from '../approvals/approvalStore';
import { decodeChatPanelState } from '../chatTabs/state';
import { panelManager } from '../panelManager';
import { sessionGroupStore } from '../sessionGroups';
import { sessionWorkspacePath } from '../sessionWorkspace';
import type { CloudPane, CloudSession, CloudTab } from './cloudSessions';
import { PaneCloud } from './paneCloud';

let instance: PaneCloud | undefined;

/** This Pane's Pane Cloud, once its services are up. */
export function paneCloud(): PaneCloud | undefined { return instance; }

export function startPaneCloud(services: AppServices): PaneCloud | undefined {
  const { configManager, databaseService, orchestrationSessionManager: manager, sessionManager } = services;
  if (!manager) return undefined;
  const bundle = bundledAgentFarm();
  // `history` came with this file. The version that has it is not the one Pane bundles yet.
  const available = bundle !== undefined && fs.existsSync(path.join(bundle.root, 'dist', 'history-send.js'));
  const projectOf = (paneId: string) => {
    const project = sessionManager.getProjectForSession(paneId);
    return project && { id: project.id, path: project.path, name: project.name };
  };
  // A Pane keeps its project, so one that left a Session is looked up once.
  const past = new Map<string, NonNullable<CloudPane['project']>>();
  const pastProject = (paneId: string) => {
    const project = past.get(paneId) ?? projectOf(paneId);
    if (project) past.set(paneId, project);
    return project;
  };
  // Sessions change many times a second while agents work; their tabs are read at most once in one.
  let read: { at: number; tabs: CloudTab[] } | undefined;
  const readTabs = (sessions: readonly CloudSession[]): CloudTab[] => {
    const open = databaseService.getActivePanels().map(panel => panelManager.getPanel(panel.id) ?? panel);
    const seen = new Set(open.map(panel => panel.sessionId));
    // An archived Pane keeps its tabs, though none is open.
    const closed = sessions.flatMap(session => session.archived ? [] : session.panes)
      .filter(pane => !pane.computer && !seen.has(pane.paneId)).flatMap(pane => panelManager.getPanelsForSession(pane.paneId));
    const own = new Set(sessions.map(session => session.panes[0].paneId));
    return [...open, ...closed].flatMap(panel => cloudTab(panel, own.has(panel.sessionId), sessionManager.getDbSession(panel.sessionId)?.name) ?? []);
  };
  const cloud = new PaneCloud({
    directory: getAppDirectory(),
    on: () => configManager.getConfig().paneCloudEnabled === true,
    available: () => available,
    serviceAddress: () => configManager.getConfig().paneCloudService ?? '',
    agentFarm: args => paneAgentFarmProcess(getAppDirectory(), args, { profiles: profilesOn(), bundle }),
    groups: sessionGroupStore(getAppDirectory()),
    sessions: () => manager.storedSessions().map(record => cloudSession(record, projectOf, pastProject)),
    tabs: sessions => {
      if (!read || Date.now() - read.at > 1_000) read = { at: Date.now(), tabs: readTabs(sessions) };
      return read.tabs;
    },
    project: id => {
      const project = databaseService.getProject(id);
      return project && { id: project.id, path: project.path, name: project.name };
    },
    remoteNever: (sessionId, paneId) => manager.remoteNeverSaves(sessionId, paneId),
    running: async panelId => {
      const status = await manager.agentTabStatus(panelId);
      return status !== undefined && status.state !== 'exited';
    },
    computer: thisMachineName(),
  });
  instance = cloud;
  manager.setPaneCloud({ markOf: id => cloud.markOf(id), neverSaves: paneId => cloud.neverSaves(projectOf(paneId)) });
  manager.on('changed', () => cloud.apply());
  configManager.on('config-updated', () => cloud.sync());
  cloud.on('changed', (sessionIds: string[]) => manager.notifyPaneCloud(sessionIds));
  cloud.sync();
  return cloud;
}

type StoredSession = Pick<OrchestrationSessionRecord, 'id' | 'name' | 'groupId' | 'createdAt' | 'archived' | 'move' | 'cloudArrival' | 'promotedFrom' | 'resume' | 'customResume' | 'runtime' | 'internalSessionId' | 'associations' | 'activity'>;

export function cloudSession(record: StoredSession, projectOf: (paneId: string) => CloudPane['project'], pastProject = projectOf): CloudSession {
  return {
    id: record.id,
    name: record.name,
    groupId: record.groupId,
    directory: sessionWorkspacePath(record.id),
    startedAt: record.createdAt,
    archived: record.archived === true,
    moved: record.move?.state === 'moved' || record.move?.state === 'arriving',
    arrival: record.cloudArrival,
    promoted: !!(record.promotedFrom || record.resume || record.customResume),
    wsl: record.runtime === 'wsl',
    panes: [
      { paneId: record.internalSessionId, panelIds: [] },
      ...record.associations.map(({ paneId, panelIds, machine, attachedAt }) => machine ? { paneId, panelIds, computer: machine.label } : { paneId, panelIds, joinedAt: attachedAt, project: projectOf(paneId) }),
    ],
    past: record.activity.flatMap(({ kind, paneId }) => (kind === 'associated' || kind === 'detached') && paneId ? pastProject(paneId) ?? [] : []),
  };
}

/** An agent's tab; undefined for any other. */
function cloudTab(panel: ToolPanel, orchestrator: boolean, paneName: string | undefined): CloudTab | undefined {
  const base = { panelId: panel.id, paneId: panel.sessionId, openedAt: panel.metadata.createdAt, kind: orchestrator ? 'orchestrator' as const : 'worker' as const, name: orchestrator ? 'Lead' : paneName ?? panel.title };
  if (panel.type === 'chat') {
    const chat = decodeChatPanelState(panel.state.customState);
    if (!chat) return undefined;
    return { ...base, readable: isTranscriptAgent(chat.agent), launch: instance?.launchOf(panel.id), conversation: chat.acpSessionId };
  }
  if (panel.type !== 'terminal') return undefined;
  // SAFETY: terminal panels persist TerminalPanelState as their custom state.
  const state = (panel.state.customState ?? {}) as TerminalPanelState;
  const farm = effectiveCustomResume(state)?.source === 'agent-farm' || isAgentFarmLaunchCommand(state.initialCommand);
  if (!state.agentType && !farm) return undefined;
  if (state.sshHost) return { ...base, readable: false };
  const reported = state.conversationReport?.id;
  if (farm) return { ...base, readable: true, launch: state.agentSessionId, conversation: reported };
  return { ...base, readable: isTranscriptAgent(state.agentType), conversation: reported ?? state.agentSessionId };
}
