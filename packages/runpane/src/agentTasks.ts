import { boundary, decodeBoundary } from './boundaryDecoder';
import type { ParsedArgs } from './commands';
import { confirmMutation } from './daemonActions';
import { invokeDaemon, messageSender, PANE_CREATE_TIMEOUT_MS, routedOtherMachine } from './daemonClient';
import { RunpaneError } from './errors';
import { buildPaneLink } from './links';
import { describeReport } from './watchLines';
import { assignTodoToPanel } from './todos';
import {
  type AgentReport,
  buildPaneCreateRequest,
  assertHostAppliesChatSettings,
  buildPanelCreateRequest,
  buildPanelInputRequest,
  markSuggestionLine,
  NO_SENDER_WARNING,
  paneCreateResultSchema,
  panelCreateResultSchema,
  panelListResultSchema,
  panelScreenResultSchema,
  panelSubmitResultSchema,
  printPromptNotes,
  readNamedSession,
  workspaceStateResultSchema,
} from './localControl';

type AgentStatus = 'working' | 'ready' | 'blocked' | 'idle' | 'exited' | 'unknown';

interface AgentStatusResult {
  ok: true;
  paneId: string;
  panelId: string;
  paneName?: string;
  status: AgentStatus;
  screen: string;
  hasUndeliveredText: boolean;
  link?: string;
  progress?: string;
  report?: AgentReport;
}

/** Terminal control bytes other than tab and newline are keystrokes, not message text. */
function hasControlCharacters(text: string): boolean {
  return [...text].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return (code < 32 && code !== 9 && code !== 10) || code === 127;
  });
}

const STATUS_BY_KIND = new Map<string, AgentStatus>([
  ['agent.busy', 'working'],
  ['agent.ready', 'ready'],
  ['agent.blocked', 'blocked'],
  ['agent.idle', 'idle'],
  ['panel.exited', 'exited'],
  ['agent.unknown', 'unknown'],
]);

/**
 * `agents start`: start an agent on a task and return ids and a link.
 * With `--pane <id>` the agent opens as a new tab in that existing Pane (same worktree and branch);
 * without it, Pane creates a new Pane for new work. One Pane per feature.
 */
export async function runAgentsStart(parsed: ParsedArgs): Promise<number> {
  if (!parsed.initialInput) throw new Error('runpane agents start requires --prompt <task>.');
  const paneId = parsed.paneId;
  if (paneId && (parsed.repo || parsed.name || parsed.baseBranch)) {
    throw new Error('runpane agents start takes either --pane <id> (a new tab in existing work) or --repo and --name (a new Pane for new work), not both. Drop --repo, --name and --base-branch, or drop --pane.');
  }
  if (!paneId && (!parsed.repo || !parsed.name)) {
    throw new Error('runpane agents start needs --pane <id> to add a tab to existing work, or --repo and --name to start new work in a new Pane.');
  }
  await confirmMutation(parsed);
  if (paneId) return startAgentInPane(parsed, paneId);
  const request = await buildPaneCreateRequest({ ...parsed, source: 'agent', noFocus: true, focus: false, waitReady: true, yes: true });
  if (parsed.todo !== undefined) request.todo = parsed.todo;
  const created = await invokeDaemon('runpane:panes:create', [request], paneCreateResultSchema, {
    paneDir: parsed.paneDir,
    timeoutMs: (parsed.timeoutMs ?? PANE_CREATE_TIMEOUT_MS) + (parsed.readyTimeoutMs ?? 30_000) + 10_000,
  });
  const item = created.items[0];
  const setupWait = item?.ok ? item.setupQueue ?? item.setupPending : undefined;
  if (item?.ok && item.sessionId && setupWait) {
    const queued = {
      ok: true,
      paneId: item.sessionId,
      name: item.name,
      worktreePath: item.worktreePath,
      link: buildPaneLink({ kind: 'pane', id: item.sessionId }),
      setupQueue: item.setupQueue,
      setupPending: item.setupPending,
      next: `Check on it after setup with \`runpane agents status --pane ${item.sessionId}\`.`,
    };
    if (parsed.todo !== undefined) {
      console.error(`Warning: ${parsed.todo} was not assigned yet: the agent's tab opens after setup. Assign it then with \`runpane todos assign ${parsed.todo} --panel <panel-id>\`.`);
    }
    print(parsed, queued, `Created ${queued.name ?? queued.paneId}: ${queued.link}\n${setupWait.message}\n${queued.next}`);
    return 0;
  }
  // An item can be created yet not ok (agent not ready, prompt unverified); only a missing panel is a failure to start.
  if (!item || 'error' in item || !item.sessionId || !item.panelId) {
    const reason = item && 'error' in item ? item.error.message : 'Pane did not report a created panel.';
    throw new Error(`Could not start the agent: ${reason}`);
  }
  const newPaneId = item.sessionId;
  const ready = item.readiness?.ok ?? false;
  await assignTodoToPanel(parsed, item.panelId);
  const promptDelivered = isPromptDelivered(item.initialInput);
  const result = {
    ok: ready && promptDelivered,
    paneId: newPaneId,
    panelId: item.panelId,
    name: item.name,
    worktreePath: item.worktreePath,
    link: buildPaneLink({ kind: 'pane', id: newPaneId, panelId: item.panelId }),
    ready,
    promptDelivered,
    next: ready && promptDelivered
      ? `Check on it with \`runpane agents status --pane ${newPaneId}\`.`
      : `The agent started but the task may not have reached it. Run \`runpane agents status --pane ${newPaneId}\`, then \`runpane agents send --pane ${newPaneId} --text <task> --yes\` if needed.`,
  };
  print(parsed, result, `Started ${result.name ?? result.paneId}: ${result.link}\n${result.next}`);
  return result.ok ? 0 : 1;
}

/** `agents start --pane`: a new agent tab in an existing Pane; it shares the Pane's worktree and branch. */
async function startAgentInPane(parsed: ParsedArgs, paneId: string): Promise<number> {
  const request = await buildPanelCreateRequest({ ...parsed, source: 'agent', noFocus: true, focus: false, waitReady: true, yes: true });
  if (parsed.todo !== undefined) request.todo = parsed.todo;
  await assertHostAppliesChatSettings(parsed, request);
  let created: ReturnType<typeof panelCreateResultSchema.decode>;
  try {
    created = await invokeDaemon('runpane:panels:create', [request], panelCreateResultSchema, {
      paneDir: parsed.paneDir,
      timeoutMs: (parsed.readyTimeoutMs ?? 30_000) + 10_000,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not open the agent as a tab in Pane ${paneId}: ${reason} Nothing else was changed. Check the Pane id with \`runpane panes list --json\`; if the work's branch has no Pane yet, start it with --repo and --name instead.`);
  }
  const ready = created.readiness?.ok ?? false;
  await assignTodoToPanel(parsed, created.panelId);
  const promptDelivered = isPromptDelivered(created.initialInput);
  const result = {
    // `chat` is there when composer settings were asked for; the tab's own ok says whether they were applied.
    ok: ready && promptDelivered && (!created.chat || created.ok),
    paneId,
    panelId: created.panelId,
    name: created.title,
    link: buildPaneLink({ kind: 'pane', id: paneId, panelId: created.panelId }),
    ready,
    promptDelivered,
    next: ready && promptDelivered
      ? `Check on it with \`runpane agents status --panel ${created.panelId}\`.`
      : `The agent started but the task may not have reached it. Run \`runpane agents status --panel ${created.panelId}\`, then \`runpane agents send --panel ${created.panelId} --text <task> --yes\` if needed.`,
  };
  print(parsed, result, `Started ${result.name} in Pane ${paneId}: ${result.link}\n${result.next}`);
  return result.ok ? 0 : 1;
}

/** `agents status`: the agent's current state from the workspace journal plus its screen. */
export async function runAgentsStatus(parsed: ParsedArgs): Promise<number> {
  const { paneId, panelId } = await resolveAgentPanel(parsed);
  const [state, screen, panel] = await Promise.all([
    invokeDaemon('runpane:workspace:state', [{}], workspaceStateResultSchema, { paneDir: parsed.paneDir }),
    invokeDaemon('runpane:panels:screen', [{ panelId, limit: parsed.limit ?? 40 }], panelScreenResultSchema, { paneDir: parsed.paneDir }),
    readPanelStatus(parsed, paneId, panelId),
  ]);
  const entry = state.entries.find((candidate) => candidate.panelId === panelId);
  const result: AgentStatusResult = {
    ok: true,
    paneId,
    panelId,
    paneName: entry?.paneName,
    status: (entry && STATUS_BY_KIND.get(entry.kind)) ?? 'unknown',
    screen: screen.text,
    hasUndeliveredText: screen.composer.hasUndeliveredText,
  };
  // A pane:// link opens on this machine.
  if (!routedOtherMachine()) result.link = buildPaneLink({ kind: 'pane', id: paneId, panelId });
  const { report, progress } = panel ?? {};
  if (progress) result.progress = progress;
  if (report) result.report = report;
  const reportLine = progress ? `\nProgress: ${progress}` : report ? `\nReport: ${describeReport(report)} (${report.reportedAt})` : '';
  print(parsed, result, `${result.status}${reportLine}\n${markSuggestionLine(result.screen, screen.composer.ghostText)}`);
  return 0;
}

/** Current progress and the last terminal report share a panel list read. */
async function readPanelStatus(parsed: ParsedArgs, paneId: string, panelId: string) {
  if (!paneId) return undefined;
  const { panels } = await invokeDaemon('runpane:panels:list', [{ paneId }], panelListResultSchema, { paneDir: parsed.paneDir });
  return panels.find((candidate) => candidate.panelId === panelId);
}

/** `agents send`: submit a follow-up and report whether the agent took or queued it. */
export async function runAgentsSend(parsed: ParsedArgs): Promise<number> {
  if (parsed.panelInput !== undefined && hasControlCharacters(parsed.panelInput)) {
    throw new Error('runpane agents send types a message and presses Enter, so it cannot send keys such as arrows, Escape, or Ctrl-C. '
      + `To answer a menu, press keys with \`runpane panels input --panel <panel-id> --keys down,enter --yes\`, then check the screen with \`runpane agents status\`.`);
  }
  if (parsed.attachments?.length) {
    throw new RunpaneError('ERR_ATTACH_UNSUPPORTED', '--attach is not supported by runpane agents send. Nothing was sent.', 'Use runpane panels submit --panel <panel-id> --as-file-pointer --attach <file>.');
  }
  const { paneId, panelId } = await identifyRecipient(parsed);
  await confirmMutation(parsed);
  // A Session's orchestrator tab may have dropped back to its shell: never type a message there (review F-1).
  const request = buildPanelInputRequest({ ...parsed, panelId }, 'submit');
  if (parsed.sessionId) request.agentOnly = true;
  const sender = await messageSender(parsed.paneDir, parsed.source);
  request.from = sender.from;
  const sent = await invokeDaemon('runpane:panels:submit', [request], panelSubmitResultSchema, { paneDir: parsed.paneDir });
  const delivered = sent.ok && sent.verifiedSubmitted;
  const statusTarget = parsed.sessionId ? `--panel ${panelId}` : `--pane ${paneId}`;
  const noSender = sender.unknown ? NO_SENDER_WARNING : undefined;
  const result = {
    ok: delivered,
    paneId,
    panelId,
    delivered,
    message: noSender?.message,
    delivery: sent.delivery,
    blocked: sent.blocked?.message,
    promptFile: sent.promptFile,
    warnings: noSender ? [...sent.warnings ?? [], noSender] : sent.warnings,
    next: delivered
      ? `Check on it with \`runpane agents status ${statusTarget}\`.`
      : sent.blocked && sent.inputBytes === 0
        ? `Nothing was typed. Look at the tab with \`runpane agents status --panel ${panelId}\`, then send it again.`
      : sent.nextCommand
        ? `The message is still in the composer. Run \`${sent.nextCommand}\`, then \`runpane agents status --panel ${panelId}\` to verify delivery.`
        : `The message may still be in the composer. Run \`runpane agents status --panel ${panelId}\` to see the screen.`,
  };
  const how = sent.delivery ? ` (${sent.delivery.state}, from the ${sent.delivery.evidence})` : '';
  print(parsed, result, delivered ? `Delivered to ${panelId}${how}.` : `Not confirmed${how}: ${result.blocked ?? result.next}`);
  if (!parsed.json) printPromptNotes(result);
  return delivered ? 0 : 1;
}

async function identifyRecipient(parsed: ParsedArgs): Promise<{ paneId: string; panelId: string }> {
  if (parsed.sessionId === undefined) return resolveAgentPanel(parsed);
  if (parsed.paneId || parsed.panelId) {
    throw new RunpaneError('ERR_AGENT_RECIPIENT', 'agents send takes exactly one of --session, --pane, or --panel. Nothing was sent.', 'Choose one recipient and try again.');
  }
  const { session } = await readNamedSession(parsed);
  if (session.archived || session.move) {
    throw new RunpaneError('ERR_SESSION_UNAVAILABLE', `Session “${session.name}” is archived or is moving. Nothing was sent.`, 'Restore the Session or use its destination machine, then try again.');
  }
  try {
    const panelId = decodeBoundary(session.panelIds[session.agent], boundary.nonEmptyString);
    return { paneId: session.internalSessionId, panelId };
  } catch {
    throw new RunpaneError('ERR_SESSION_ORCHESTRATOR', `Session “${session.name}” has no orchestrator tab. Nothing was sent.`, 'Open the Session in Pane and try again.');
  }
}

/**
 * A panel id as given, or the agent panel of a Pane: its agent tab, else its first terminal or chat tab.
 * Never its terminal dock, where a message would be typed at a shell prompt, unless an agent runs there.
 */
async function resolveAgentPanel(parsed: ParsedArgs): Promise<{ paneId: string; panelId: string }> {
  if ((parsed.paneId ? 1 : 0) + (parsed.panelId ? 1 : 0) !== 1) {
    throw new Error(`runpane ${parsed.command} needs exactly one of --pane or --panel.`);
  }
  if (parsed.panelId) {
    const screen = await invokeDaemon('runpane:panels:screen', [{ panelId: parsed.panelId, limit: 1 }], panelScreenResultSchema, { paneDir: parsed.paneDir });
    return { paneId: screen.paneId ?? '', panelId: parsed.panelId };
  }
  const paneId = parsed.paneId ?? '';
  const { panels, agentTab, agentTabReason } = await invokeDaemon('runpane:panels:list', [{ paneId }], panelListResultSchema, { paneDir: parsed.paneDir });
  const tabs = panels.filter((candidate) => !candidate.dock && (candidate.type === 'terminal' || candidate.type === 'chat'));
  const isAgent = (candidate: (typeof panels)[number]) => Boolean(candidate.isCliPanel || candidate.agentType);
  const panel = tabs.find(isAgent) ?? panels.find(isAgent) ?? (agentTab ? undefined : tabs[0]);
  if (panel) return { paneId, panelId: panel.panelId };
  if (agentTab === 'pending') {
    throw new RunpaneError('ERR_AGENT_TAB_PENDING', `The agent of Pane ${paneId} has not started yet. ${agentTabReason ?? 'Its tab opens after setup.'}`,
      `Run \`runpane agents status --pane ${paneId}\` again later. Do not start another agent for this work.`);
  }
  throw new RunpaneError('ERR_AGENT_TAB_MISSING', `Pane ${paneId} has no agent tab.${agentTabReason ? ` ${agentTabReason}` : ''}`,
    // An app from before `agentTab` leaves it out while the agent still waits for setup.
    `${agentTab ? '' : 'If the Pane was only just created, its agent may still wait for setup: run this again in a few minutes first. '}Start an agent in it with \`runpane agents start --pane ${paneId} --agent <agent> --prompt <task> --yes\`.`);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- This output serializer receives results already decoded by the named daemon response schemas.
function print(parsed: ParsedArgs, result: unknown, text: string): void {
  console.log(parsed.json ? JSON.stringify(result, null, 2) : text);
}

/** A task prompt counts as delivered when Pane verified it, or sent it to an agent it cannot verify (Cursor, OpenCode). */
function isPromptDelivered(input: { submitted: boolean; verifiedSubmitted?: boolean; verification?: string } | undefined): boolean {
  return Boolean(input && (input.verifiedSubmitted === true || (input.verification === 'unverifiable' && input.submitted)));
}
