#!/usr/bin/env node
import { runGroups, runSessionTimer } from './sessionGroups';
import { runUpdate, runUpdateHelper } from './update';
import { assertLinuxUpdateTarget } from './updatePreflight';
import { RUNPANE_CONTRACT } from './generated/contract';
import * as os from 'node:os';
import { stdin as input, stdout as output } from 'node:process';
import { createInterface } from 'node:readline/promises';
import * as prompts from './setupPrompts';
import { runAgentContext } from './agentContext';
import { runAgentsSend, runAgentsStart, runAgentsStatus } from './agentTasks';
import { daemonActionFor, runDaemonAction } from './daemonActions';
import { runDocsRead, runDocsSearch } from './docs';
import { runHandoff } from './handoff';
import { runAsk, runModels } from './ask';
import { runLinksCreate } from './links';
import { runNotify } from './notify';
import { runTodos } from './todos';
import { runMessages } from './messages';
import { asksPerson, runAskPerson, runNext } from './sessionEvents';
import { runSend, runStart } from './workerCommands';
import { EXIT_NOT_RUN, runCommandInTab } from './run';
import { isTodoCommand, todosDisabledError, todosOn } from './todosFeature';
import { runLink } from './pairingLink';
import { runSecretsDelete, runSecretsExec, runSecretsLease, runSecretsLeaseEnd, runSecretsList, runSecretsRequest, runSecretsSet } from './secrets';
import { runBrowser, runBrowserSignedIn } from './browser';
import { runDevicesAct, runDevicesClose, runDevicesFree, runDevicesList, runDevicesOpen, runDevicesRun, runDevicesScreenshot, runDevicesUsage } from './devices';
import { runThemeRead, runThemeReset, runThemeSet } from './theme';
import { runMachineCleanup, runMachineHealth, runSavedMachine } from './machine';
import { helpText, isRunArgv, parseRunpaneArgs, splitWorkspacePassThrough, wantsJsonOutput, type ParsedArgs, type RunpaneCommand } from './commands';
import { PaneDaemonClientError, resolvePaneDirectory, routeDaemonCallsTo, routedOtherMachine, withRoutedMachine } from './daemonClient';
import { paneIntro, renderPaneIntro } from './paneIntro';
import { describeFailure, printFailure, RunpaneError } from './errors';
import { boundary, decodeBoundary } from './boundaryDecoder';
import { downloadArtifact } from './download';
import { runDoctor } from './doctor';
import {
  installPaneArtifact,
  launchPaneClient,
  resolveExistingPanePath,
  shouldReuseExistingPane,
  spawnPane,
  spawnPaneCaptured,
  unfinishedInstallError
} from './installers';
import {
  runAgentsDoctor,
  runPanelsClose,
  runPanelsCreate,
  runPanelsInput,
  runPanelsLastMessage,
  runPanelsConversation,
  runConversationHookFromArgv,
  runPanelsList,
  runPanelsOutput,
  runPanelsScreen,
  runPanelsSubmit,
  runPanelsSubmitComposer,
  runPanelsWait,
  runPanelsResume,
  runPause,
  runPanesArchive,
  runPanesAdopt,
  runPanesCreate,
  runPanesCost,
  runPanesList,
  runPanesPin,
  runPanesRename,
  runPanesFocus,
  runReport,
  runInbox,
  runInboxAck,
  runPanelsOpen,
  runSessionsAssociate,
  runSessionsCreate,
  runSessionsDetach,
  runSessionsGet,
  runSessionsList,
  runSessionsOverview,
  runWorkers,
  runLockAcquire,
  runLockList,
  runLockRelease,
  runSessionsSetAgent,
  runSessionsSwitchProfile,
  runSessionsReloadProfile,
  runSessionsUpdate,
  runSessionsPin,
  runReposAdd,
  runReposGet,
  runReposRename,
  runReposList,
  runReposUpdate,
  runWatch,
  runPrWatchCommand,
  runWorkspaceState,
  isInteractiveShell
} from './localControl';
import { detectPlatform } from './platform';
import { resolveRelease } from './releases';
import {
  applyParsedArgsToTelemetryContext,
  categorizeFailure,
  createInitialTelemetryContext,
  recordFailureCause,
  setSetupSelection,
  trackWrapperEvent,
  type WrapperTelemetryContext
} from './telemetry';
import { printVersion } from './version';
import { runRelay } from './relay';
import { handOffToManagedCli } from './managedCli';
import { assertSupportedCliRuntime } from './nodeRuntime';
import {
  findMachine,
  browserWorkspaceNext,
  SIGN_IN_CHECK,
  readWorkspaceSummary,
  runWorkspaceExec,
  runWorkspaceList,
  runWorkspaceRead,
  runWorkspaceSetEnabled,
  runWorkspaceWrite,
  runsHere,
  workspaceHintFor,
  workspaceTarget
} from './workspace';

const SOURCE = 'npm' as const;

export async function main(argv: string[]): Promise<number> {
  // A Claude Code SessionStart hook: silent and exit 0 whatever happens, so it runs before anything that can print.
  const hooked = await runConversationHookFromArgv(argv);
  if (hooked !== null) return hooked;
  assertSupportedCliRuntime(process.versions.node, process.versions.electron);
  if (argv[0] === '__update-runner' && argv.length === 2) return runUpdateHelper(argv[1]);
  // runpane relay runs the relay of this runpane's own version, so it never hands off.
  const handedOff = argv[0] === 'relay' ? null : await handOffToManagedCli(argv);
  if (handedOff !== null) return handedOff;
  const telemetryContext = createInitialTelemetryContext(argv);
  if (argv.length === 0) {
    return runTrackedCommand(telemetryContext, () => runNoArgsEntrypoint(telemetryContext));
  }
  const passThrough = splitWorkspacePassThrough(argv);
  if (passThrough) {
    return runOnMachine(passThrough.machine, passThrough.command);
  }

  let parsed: ParsedArgs;
  try {
    parsed = parseRunpaneArgs(argv);
  } catch (error) {
    telemetryContext.failureStage = 'parse';
    telemetryContext.failureCategory = 'validation';
    recordFailureCause(telemetryContext, error);
    await trackWrapperEvent('runpane_wrapper_command_failed', telemetryContext);
    if (argv[0] === 'watch') {
      const normalized = error instanceof Error ? error : new Error(String(error));
      const line = `WATCH ERROR ${normalized.name || 'Error'}: ${normalized.message}`;
      process.stdout.write(`${line}\n`);
      process.stderr.write(`${line}\n`);
      return 2;
    }
    throw error;
  }
  applyParsedArgsToTelemetryContext(telemetryContext, parsed);

  if (parsed.command === 'version') {
    return dispatchParsedCommand(parsed, telemetryContext);
  }

  return runTrackedCommand(telemetryContext, () => dispatchWithWorkspaceHint(parsed, telemetryContext));
}

/** Commands that run on this machine only; everything else is a daemon call another machine can answer. */
const THIS_MACHINE_ONLY = new Set<string>([
  'help', 'setup', 'install', 'update', 'version', 'doctor', 'daemon repair', 'agent-context', 'mcp',
  'docs search', 'docs read', 'agents start', 'handoff', 'relay',
  // These pick their own machine with --machine (or --all).
  'ask', 'models',
  // A Session's events are its orchestrator's, whose tab is here.
  'next',
  // Workspace commands pick their own machine; `workspace state` is a daemon call and passes through.
  'machines save', 'machines forget',
  'workspace list', 'workspace enable', 'workspace disable', 'workspace read', 'workspace write', 'workspace exec',
  // These read or change this machine's own secret store; another machine runs its own.
  'secrets list', 'secrets set', 'secrets delete', 'secrets exec', 'secrets request', 'secrets lease', 'secrets lease end',
  // Device tools act for the calling tab's Pane; a machine without Xcode reaches its Mac itself.
  'devices list', 'devices open', 'devices screenshot', 'devices act', 'devices run', 'devices close', 'devices usage', 'devices free',
]);

/** `runpane workspace <machine> <command...>`: the same command, answered by that machine's Pane. */
async function runOnMachine(machineQuery: string, command: string[]): Promise<number> {
  const parsed = parseRunpaneArgs(command);
  if (parsed.command === 'help' && parsed.helpTopic?.startsWith('browser')) return main(command);
  if (parsed.command === 'browser signed-in') {
    throw new RunpaneError('ERR_BROWSER_LOCAL_ONLY', `Run the sign-in check on ${os.hostname()} to include ${machineQuery}. Nothing ran.`, SIGN_IN_CHECK);
  }
  if (parsed.command.startsWith('browser ')) {
    throw new RunpaneError('ERR_BROWSER_LOCAL_ONLY', `This agent runs on ${os.hostname()}. To drive a page hosted on ${machineQuery}, run an agent in a Pane there. Nothing ran.`, browserWorkspaceNext(machineQuery));
  }
  if (THIS_MACHINE_ONLY.has(parsed.command)) {
    throw new Error(`runpane ${parsed.command} runs on this machine only. On ${machineQuery}, use: runpane workspace ${machineQuery} exec -- runpane ${command.join(' ')}`);
  }
  const machine = await findMachine(machineQuery, parsed.paneDir);
  const here = runsHere(machine);
  routeDaemonCallsTo(workspaceTarget(machine), here, machineQuery);
  try {
    return await main(command);
  } catch (error) {
    if (!(error instanceof Error) || here) throw error;
    const failure = describeFailure(error);
    throw new RunpaneError(failure.code, withRoutedMachine(failure.message), failure.next && withRoutedMachine(failure.next));
  } finally {
    routeDaemonCallsTo(null);
  }
}

async function dispatchWithWorkspaceHint(parsed: ParsedArgs, telemetryContext: WrapperTelemetryContext): Promise<number> {
  try {
    return await dispatchParsedCommand(parsed, telemetryContext);
  } catch (error) {
    const hint = error instanceof Error ? await workspaceHintFor(error, parsed).catch(() => null) : null;
    if (!hint) throw error;
    const failure = describeFailure(error);
    throw new RunpaneError(failure.code, failure.next ? `${failure.message} ${failure.next}` : failure.message, hint);
  }
}

type CommandHandler = (parsed: ParsedArgs, telemetryContext: WrapperTelemetryContext) => number | Promise<number>;

const commandHandlers = new Map<string, CommandHandler>(Object.entries({
  'help': async (parsed, _telemetryContext) => {
    if (!parsed.helpTopic) console.log(`${renderPaneIntro(paneIntro(resolvePaneDirectory(parsed.paneDir)))}\n`);
    console.log(helpText(parsed.helpTopic, todosOn()));
    if (!parsed.helpTopic || parsed.helpTopic === 'workspace') {
      console.log(['', ...(await readWorkspaceSummary(parsed.paneDir)).lines].join('\n'));
    }
    return 0;
  },
  'setup': async (parsed, telemetryContext) => {
    return runNoArgsEntrypoint(telemetryContext);
  },
  'version': async (parsed, _telemetryContext) => {
    return printVersion(parsed.panePath);
  },
  'doctor': async (parsed, _telemetryContext) => {
    return runDoctor(parsed, SOURCE);
  },
  'daemon repair': async (parsed, _telemetryContext) => {
    return runDaemonRepair(parsed);
  },
  'agent-context': async (parsed, _telemetryContext) => {
    return runAgentContext(parsed);
  },
  'mcp': async (parsed, _telemetryContext) => {
    const { runMcpServer } = await import('./mcp');
    return runMcpServer({ toolsets: parsed.toolsets, readOnly: parsed.readOnly === true });
  },
  'links create': async (parsed, _telemetryContext) => {
    return runLinksCreate(parsed);
  },
  'docs search': async (parsed, _telemetryContext) => {
    return runDocsSearch(parsed);
  },
  'docs read': async (parsed, _telemetryContext) => {
    return runDocsRead(parsed);
  },
  'agents start': async (parsed, _telemetryContext) => {
    return runAgentsStart(parsed);
  },
  'agents status': async (parsed, _telemetryContext) => {
    return runAgentsStatus(parsed);
  },
  'agents send': async (parsed, _telemetryContext) => {
    return runAgentsSend(parsed);
  },
  'start': async (parsed, _telemetryContext) => {
    return runStart(parsed);
  },
  'send': async (parsed, _telemetryContext) => {
    return runSend(parsed);
  },
  'workers': async (parsed, _telemetryContext) => {
    return runWorkers(parsed);
  },
  'repos list': async (parsed, _telemetryContext) => {
    return runReposList(parsed);
  },
  'repos add': async (parsed, _telemetryContext) => {
    return runReposAdd(parsed);
  },
  'repos get': async (parsed, _telemetryContext) => {
    return runReposGet(parsed);
  },
  'repos update': async (parsed, _telemetryContext) => {
    return runReposUpdate(parsed);
  },
  'repos rename': async (parsed, _telemetryContext) => {
    return runReposRename(parsed);
  },
  'secrets list': async (parsed) => runSecretsList(parsed),
  'secrets set': async (parsed) => runSecretsSet(parsed),
  'secrets delete': async (parsed) => runSecretsDelete(parsed),
  'secrets exec': async (parsed) => runSecretsExec(parsed),
  'secrets request': async (parsed) => runSecretsRequest(parsed),
  'secrets lease': async (parsed) => runSecretsLease(parsed),
  'secrets lease end': async (parsed) => runSecretsLeaseEnd(parsed),
  'devices list': async (parsed) => runDevicesList(parsed),
  'devices open': async (parsed) => runDevicesOpen(parsed),
  'devices screenshot': async (parsed) => runDevicesScreenshot(parsed),
  'devices act': async (parsed) => runDevicesAct(parsed),
  'devices run': async (parsed) => runDevicesRun(parsed),
  'devices close': async (parsed) => runDevicesClose(parsed),
  'devices usage': async (parsed) => runDevicesUsage(parsed),
  'devices free': async (parsed) => runDevicesFree(parsed),
  'browser signed-in': runBrowserSignedIn,
  'browser open': async (parsed) => runBrowser(parsed),
  'browser tabs': async (parsed) => runBrowser(parsed),
  'browser close': async (parsed) => runBrowser(parsed),
  'browser snapshot': async (parsed) => runBrowser(parsed),
  'browser screenshot': async (parsed) => runBrowser(parsed),
  'browser click': async (parsed) => runBrowser(parsed),
  'browser type': async (parsed) => runBrowser(parsed),
  'browser fill': async (parsed) => runBrowser(parsed),
  'browser press': async (parsed) => runBrowser(parsed),
  'browser select': async (parsed) => runBrowser(parsed),
  'browser scroll': async (parsed) => runBrowser(parsed),
  'browser navigate': async (parsed) => runBrowser(parsed),
  'browser wait': async (parsed) => runBrowser(parsed),
  'browser dialog': async (parsed) => runBrowser(parsed),
  'browser evaluate': async (parsed) => runBrowser(parsed),
  'browser upload': async (parsed) => runBrowser(parsed),
  'theme read': async (parsed) => runThemeRead(parsed),
  'theme set': async (parsed) => runThemeSet(parsed),
  'theme reset': async (parsed) => runThemeReset(parsed),
  'panes list': async (parsed, _telemetryContext) => {
    return runPanesList(parsed);
  },
  'panes cost': async (parsed, _telemetryContext) => {
    return runPanesCost(parsed);
  },
  'sessions list': async (parsed, _telemetryContext) => {
    return runSessionsList(parsed);
  },
  'sessions create': async (parsed, _telemetryContext) => {
    return runSessionsCreate(parsed);
  },
  'sessions get': async (parsed, _telemetryContext) => {
    return runSessionsGet(parsed);
  },
  'sessions update': async (parsed, _telemetryContext) => {
    return runSessionsUpdate(parsed);
  },
  'sessions pin': async (parsed) => runSessionsPin(parsed, true),
  'sessions unpin': async (parsed) => runSessionsPin(parsed, false),
  'sessions pause': async (parsed) => runPause(parsed, 'session', 'pause'),
  'sessions snooze': async (parsed) => runSessionTimer(parsed),
  'sessions wake': async (parsed) => runSessionTimer(parsed),
  'sessions send-later': async (parsed) => runSessionTimer(parsed),
  'sessions add-trigger': async (parsed) => runSessionTimer(parsed),
  'sessions remove-trigger': async (parsed) => runSessionTimer(parsed),
  'sessions stop-trigger': async (parsed) => runSessionTimer(parsed),
  'groups list': async (parsed) => runGroups(parsed),
  'groups show': async (parsed) => runGroups(parsed),
  'groups create': async (parsed) => runGroups(parsed),
  'groups edit': async (parsed) => runGroups(parsed),
  'groups delete': async (parsed) => runGroups(parsed),
  'groups move': async (parsed) => runGroups(parsed),
  'groups add': async (parsed) => runGroups(parsed),
  'groups remove': async (parsed) => runGroups(parsed),
  'sessions resume': async (parsed) => runPause(parsed, 'session', 'resume'),
  'sessions set-agent': async (parsed, _telemetryContext) => {
    return runSessionsSetAgent(parsed);
  },
  'sessions switch-profile': async (parsed) => runSessionsSwitchProfile(parsed),
  'sessions reload-profile': async (parsed) => runSessionsReloadProfile(parsed),
  'sessions associate': async (parsed, _telemetryContext) => {
    return runSessionsAssociate(parsed);
  },
  'sessions detach': async (parsed, _telemetryContext) => {
    return runSessionsDetach(parsed);
  },
  'sessions overview': async (parsed, _telemetryContext) => {
    return runSessionsOverview(parsed);
  },
  'lock acquire': async (parsed, _telemetryContext) => {
    return runLockAcquire(parsed);
  },
  'lock release': async (parsed, _telemetryContext) => {
    return runLockRelease(parsed);
  },
  'lock list': async (parsed, _telemetryContext) => {
    return runLockList(parsed);
  },
  'machines save': async (parsed) => runSavedMachine(parsed),
  'machines forget': async (parsed) => runSavedMachine(parsed),
  'machine health': async (parsed) => runMachineHealth(parsed),
  'machine cleanup': async (parsed) => runMachineCleanup(parsed),
  'todos create': async (parsed) => runTodos(parsed),
  'todos update': async (parsed) => runTodos(parsed),
  'todos attach': async (parsed) => runTodos(parsed),
  'todos detach': async (parsed) => runTodos(parsed),
  'todos show': async (parsed) => runTodos(parsed),
  'todos list': async (parsed) => runTodos(parsed),
  'todos assign': async (parsed) => runTodos(parsed),
  'todos ask': async (parsed) => runTodos(parsed),
  'todos comment': async (parsed) => runTodos(parsed),
  'todos review': async (parsed) => runTodos(parsed),
  'todos done': async (parsed) => runTodos(parsed),
  'todos drop': async (parsed) => runTodos(parsed),
  'todos archive': async (parsed) => runTodos(parsed),
  'todos start': async (parsed) => runTodos(parsed),
  'todos stop': async (parsed) => runTodos(parsed),
  'todos snooze': async (parsed) => runTodos(parsed),
  'todos wake': async (parsed) => runTodos(parsed),
  'workspace state': async (parsed, _telemetryContext) => {
    return runWorkspaceState(parsed);
  },
  'workspace list': async (parsed) => runWorkspaceList(parsed),
  'workspace enable': async (parsed) => runWorkspaceSetEnabled(parsed, true),
  'workspace disable': async (parsed) => runWorkspaceSetEnabled(parsed, false),
  'workspace read': async (parsed) => runWorkspaceRead(parsed),
  'workspace write': async (parsed) => runWorkspaceWrite(parsed),
  'workspace exec': async (parsed) => runWorkspaceExec(parsed),
  'handoff': async (parsed) => runHandoff(parsed),
  'ask': async (parsed) => asksPerson(parsed) ? runAskPerson(parsed) : runAsk(parsed),
  'next': async (parsed) => runNext(parsed),
  'models': async (parsed) => runModels(parsed),
  'relay': async (parsed) => runRelay(parsed.execCommand ?? []),
  'link': async (parsed) => runLink(parsed),
  'pr watch': async parsed => runPrWatchCommand(parsed),
  'pr unwatch': async parsed => runPrWatchCommand(parsed),
  'pr list': async parsed => runPrWatchCommand(parsed),
  'watch': async (parsed, _telemetryContext) => {
    return runWatch(parsed);
  },
  'panes create': async (parsed, _telemetryContext) => {
    return runPanesCreate(parsed);
  },
  'panes adopt': async (parsed, _telemetryContext) => {
    return runPanesAdopt(parsed);
  },
  'panes archive': async (parsed, _telemetryContext) => {
    return runPanesArchive(parsed);
  },
  'panes pin': async (parsed, _telemetryContext) => {
    return runPanesPin(parsed, true);
  },
  'panes unpin': async (parsed, _telemetryContext) => {
    return runPanesPin(parsed, false);
  },
  'panes pause': async (parsed) => runPause(parsed, 'pane', 'pause'),
  'panes resume': async (parsed) => runPause(parsed, 'pane', 'resume'),
  'panes rename': async (parsed, _telemetryContext) => {
    return runPanesRename(parsed);
  },
  'panes focus': async (parsed, _telemetryContext) => {
    return runPanesFocus(parsed);
  },
  'panels list': async (parsed, _telemetryContext) => {
    return runPanelsList(parsed);
  },
  'panels create': async (parsed, _telemetryContext) => {
    return runPanelsCreate(parsed);
  },
  'panels open': async (parsed, _telemetryContext) => {
    return runPanelsOpen(parsed);
  },
  'panels close': async (parsed, _telemetryContext) => {
    return runPanelsClose(parsed);
  },
  'panels output': async (parsed, _telemetryContext) => {
    return runPanelsOutput(parsed);
  },
  'panels input': async (parsed, _telemetryContext) => {
    return runPanelsInput(parsed);
  },
  'panels screen': async (parsed, _telemetryContext) => {
    return runPanelsScreen(parsed);
  },
  'panels submit': async (parsed, _telemetryContext) => {
    return runPanelsSubmit(parsed);
  },
  'reply': async (parsed) => runMessages(parsed),
  'messages list': async (parsed) => runMessages(parsed),
  'messages show': async (parsed) => runMessages(parsed),
  'messages wait': async (parsed) => runMessages(parsed),
  'panels submit-composer': async (parsed, _telemetryContext) => {
    return runPanelsSubmitComposer(parsed);
  },
  'panels wait': async (parsed, _telemetryContext) => {
    return runPanelsWait(parsed);
  },
  'run': async (parsed) => runCommandInTab(parsed),
  'panels resume': async (parsed, _telemetryContext) => {
    return runPanelsResume(parsed);
  },
  'panels pause': async (parsed) => runPause(parsed, 'panel', 'pause'),
  'panels last-message': async (parsed, _telemetryContext) => {
    return runPanelsLastMessage(parsed);
  },
  'panels conversation': async (parsed) => runPanelsConversation(parsed),
  'report': async (parsed, _telemetryContext) => {
    return runReport(parsed);
  },
  'notify': async (parsed) => runNotify(parsed),
  'inbox': async (parsed) => runInbox(parsed),
  'inbox ack': async (parsed) => runInboxAck(parsed),
  'agents doctor': async (parsed, _telemetryContext) => {
    return runAgentsDoctor(parsed);
  },
  'install': async (parsed, telemetryContext) => {
    return installOrUpdate(parsed, telemetryContext);
  },
  'update': async (parsed, telemetryContext) => {
    return updateOrReinstall(parsed, telemetryContext);
  },
  'panes git-status': (parsed) => { const action = daemonActionFor(parsed.command); if (!action) throw new Error('Missing daemon action'); return runDaemonAction(parsed, action); },
  'panes commit': (parsed) => { const action = daemonActionFor(parsed.command); if (!action) throw new Error('Missing daemon action'); return runDaemonAction(parsed, action); },
  'panes push': (parsed) => { const action = daemonActionFor(parsed.command); if (!action) throw new Error('Missing daemon action'); return runDaemonAction(parsed, action); },
  'panes pull': (parsed) => { const action = daemonActionFor(parsed.command); if (!action) throw new Error('Missing daemon action'); return runDaemonAction(parsed, action); },
  'panes rebase-main': (parsed) => { const action = daemonActionFor(parsed.command); if (!action) throw new Error('Missing daemon action'); return runDaemonAction(parsed, action); },
  'panes restore': (parsed) => { const action = daemonActionFor(parsed.command); if (!action) throw new Error('Missing daemon action'); return runDaemonAction(parsed, action); },
  'panes squash-rebase': (parsed) => { const action = daemonActionFor(parsed.command); if (!action) throw new Error('Missing daemon action'); return runDaemonAction(parsed, action); },
  'panes stash': (parsed) => { const action = daemonActionFor(parsed.command); if (!action) throw new Error('Missing daemon action'); return runDaemonAction(parsed, action); },
  'panes stash-pop': (parsed) => { const action = daemonActionFor(parsed.command); if (!action) throw new Error('Missing daemon action'); return runDaemonAction(parsed, action); },
  'panes soft-reset': (parsed) => { const action = daemonActionFor(parsed.command); if (!action) throw new Error('Missing daemon action'); return runDaemonAction(parsed, action); },
  'panes fetch': (parsed) => { const action = daemonActionFor(parsed.command); if (!action) throw new Error('Missing daemon action'); return runDaemonAction(parsed, action); },
  'panes run-script': (parsed) => { const action = daemonActionFor(parsed.command); if (!action) throw new Error('Missing daemon action'); return runDaemonAction(parsed, action); },
  'panes stop-script': (parsed) => { const action = daemonActionFor(parsed.command); if (!action) throw new Error('Missing daemon action'); return runDaemonAction(parsed, action); },
  'panes move': (parsed) => { const action = daemonActionFor(parsed.command); if (!action) throw new Error('Missing daemon action'); return runDaemonAction(parsed, action); },
  'folders list': (parsed) => { const action = daemonActionFor(parsed.command); if (!action) throw new Error('Missing daemon action'); return runDaemonAction(parsed, action); },
  'folders create': (parsed) => { const action = daemonActionFor(parsed.command); if (!action) throw new Error('Missing daemon action'); return runDaemonAction(parsed, action); },
  'links open': (parsed) => { const action = daemonActionFor(parsed.command); if (!action) throw new Error('Missing daemon action'); return runDaemonAction(parsed, action); },
} satisfies Record<RunpaneCommand, CommandHandler>));

const contractCommands = new Set<string>(RUNPANE_CONTRACT.commands.map(command => command.name));
const missingHandlers = [...contractCommands].filter(command => !commandHandlers.has(command));
const unexpectedHandlers = [...commandHandlers.keys()].filter(command => !contractCommands.has(command));
if (missingHandlers.length) throw new Error('Missing command handlers: '+missingHandlers.join(', '));
if (unexpectedHandlers.length) throw new Error('Unexpected command handlers: '+unexpectedHandlers.join(', '));

async function dispatchParsedCommand(parsed: ParsedArgs, telemetryContext: WrapperTelemetryContext): Promise<number> {
  const handler = commandHandlers.get(parsed.command);
  if (!handler) throw new Error('Unsupported command: '+parsed.command);
  // To-dos is removed: `todos …` refuses here; another machine's Pane, reached through `workspace <machine>`, decides for itself.
  if (!routedOtherMachine() && !todosOn()) {
    if (isTodoCommand(parsed.command)) throw todosDisabledError();
    // An older prompt's `--todo` still lets the report, card or agent through, unlinked.
    delete parsed.todo;
  }
  return handler(parsed, telemetryContext);
}

const daemonRepairResultSchema = boundary.object({
  ok: boundary.boolean,
  changed: boundary.boolean,
  paneDir: boundary.string,
  strategy: boundary.enumeration('systemd-user', 'launch-agent', 'scheduled-task', 'manual', 'skipped'),
  launcherPath: boundary.string,
  before: boundary.jsonObject,
  after: boundary.jsonObject,
  message: boundary.string,
});

async function runDaemonRepair(parsed: ParsedArgs): Promise<number> {
  const executable = resolveExistingPanePath(parsed.panePath);
  if (!executable) {
    throw new Error('Pane is not installed. Install Pane first, then rerun runpane daemon repair.');
  }
  await confirmDaemonRepair(parsed);
  const paneDir = parsed.paneDir ?? `${os.homedir()}/.pane_remote`;
  const args = ['--remote-setup', '--remote-repair-service', '--pane-dir', paneDir];
  if (parsed.json) {
    const child = await spawnPaneCaptured(executable, [...args, '--json']);
    try {
      const result = decodeBoundary(JSON.parse(child.stdout.trim()), daemonRepairResultSchema);
      console.log(JSON.stringify(result, null, 2));
      return child.code === 0 && result.ok ? 0 : 1;
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      throw new Error(`Pane returned an invalid daemon repair result: ${child.stderr.trim() || failure.message}`);
    }
  }
  console.log(`runpane: repairing the remote daemon service in ${paneDir}...`);
  return spawnPane(executable, args);
}

async function confirmDaemonRepair(parsed: ParsedArgs): Promise<void> {
  if (parsed.yes) return;
  if (parsed.json || !input.isTTY || !output.isTTY) {
    throw new Error('runpane daemon repair restarts the remote daemon service. Rerun with --yes to confirm.');
  }
  const rl = createInterface({ input, output });
  try {
    const answer = (await rl.question('Repair and restart the Pane remote daemon service? [y/N] ')).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      throw new Error('Daemon repair cancelled.');
    }
  } finally {
    rl.close();
  }
}

/**
 * Reports real failures only: anything thrown, and a non-zero exit from the wrapper's own install or
 * update work. Other commands' exit codes are documented results (panels wait not ready, doctor
 * findings, watch timeouts) and send nothing.
 */
async function runTrackedCommand(
  telemetryContext: WrapperTelemetryContext,
  execute: () => Promise<number>
): Promise<number> {
  try {
    const code = await execute();
    telemetryContext.exitCode = code;
    if (code !== 0 && (telemetryContext.resolvedCommand === 'install' || telemetryContext.resolvedCommand === 'update')) {
      telemetryContext.failureStage ??= inferFailureStage(telemetryContext);
      telemetryContext.failureCategory ??= 'process_exit';
      await trackWrapperEvent('runpane_wrapper_command_failed', telemetryContext);
    }
    return code;
  } catch (error) {
    telemetryContext.failureStage ??= 'unknown';
    recordFailureCause(telemetryContext, error);
    await trackWrapperEvent('runpane_wrapper_command_failed', telemetryContext);
    throw error;
  }
}

function inferFailureStage(telemetryContext: WrapperTelemetryContext): WrapperTelemetryContext['failureStage'] {
  if (telemetryContext.resolvedCommand === 'install' && telemetryContext.target === 'daemon') {
    return 'remote_setup';
  }
  return 'unknown';
}

async function runNoArgsEntrypoint(telemetryContext: WrapperTelemetryContext): Promise<number> {
  if (!isInteractiveShell()) {
    telemetryContext.resolvedCommand = 'help';
    console.log(`${renderPaneIntro(paneIntro(resolvePaneDirectory()))}\n`);
    console.log(helpText(undefined, todosOn()));
    return 0;
  }

  return runInteractiveWizard(telemetryContext);
}

async function runInteractiveWizard(telemetryContext: WrapperTelemetryContext): Promise<number> {
  prompts.intro('Pane setup');
  const action = await prompts.select({
    message: 'What should this machine do?',
    options: [
      { value: 'client', label: 'Install Pane desktop', hint: 'work on this machine' },
      { value: 'daemon', label: 'Set up a remote host', hint: 'run agents here, connect from another device' },
      { value: 'update', label: 'Update Pane', hint: 'install the latest desktop release' },
      { value: 'doctor', label: 'Check this machine', hint: 'diagnose an existing setup' }
    ]
  });
  if (prompts.isCancel(action)) {
    prompts.cancel('Setup cancelled.');
    return 0;
  }

  if (action === 'doctor') {
    prompts.outro('Checking your Pane installation…');
    setSetupSelection(telemetryContext, 'doctor');
    return runDoctor(createParsedArgs('doctor'), SOURCE);
  }

  let parsed: ParsedArgs;
  if (action === 'daemon') {
    const defaultLabel = os.hostname() || 'Remote Host';
    const label = await prompts.text({
      message: 'Name this host',
      placeholder: defaultLabel,
      defaultValue: defaultLabel,
      validate: value => value && !value.trim() ? 'Enter a name, or leave blank to use this computer’s name.' : undefined
    });
    if (prompts.isCancel(label)) {
      prompts.cancel('Setup cancelled.');
      return 0;
    }
    prompts.log.info('Pane will install Tailscale if needed and guide you through signing in.');
    prompts.log.info('For SSH or a manual URL: runpane install daemon --help');
    parsed = createParsedArgs('install', {
      target: 'daemon',
      remoteSetupArgs: [
        '--label', label.trim() || defaultLabel,
        '--prefer-tunnel', 'tailscale',
        '--interactive-tailscale-setup',
        '--auto-listen-port'
      ]
    });
    prompts.outro('Setting up your remote host. Follow the login prompts below.');
  } else {
    parsed = createParsedArgs(action === 'update' ? 'update' : 'install', { target: 'client' });
    prompts.outro(action === 'update' ? 'Updating Pane…' : 'Installing Pane…');
  }

  // All prompts have finished before the child inherits stdin for login/sudo.
  setSetupSelection(telemetryContext, action === 'update' ? 'update' : 'install', parsed.target);
  const code = parsed.command === 'update' ? await updateOrReinstall(parsed, telemetryContext) : await installOrUpdate(parsed, telemetryContext);
  if (code === 0) {
    if (parsed.target === 'daemon') {
      prompts.log.success('Remote host setup finished.');
      prompts.log.info('Sign your other device into the same Tailscale network, then paste the connection code above into Pane or https://runpane.com/app/.');
    } else {
      prompts.log.success('Pane is ready.');
    }
  } else {
    prompts.log.error('Setup did not finish. Review the error above, then rerun runpane setup.');
  }
  return code;
}

function createParsedArgs(command: ParsedArgs['command'], overrides: Partial<ParsedArgs> = {}): ParsedArgs {
  return {
    command,
    target: 'client',
    paneVersion: 'latest',
    channel: 'stable',
    format: 'auto',
    dryRun: false,
    yes: false,
    verbose: false,
    json: false,
    remoteSetupArgs: [],
    ...overrides
  };
}

/**
 * An update hands the running Pane's panels to the new release. When Pane is
 * not running here (for example after a failed update left it unable to
 * start), there is nothing to hand over, so install the release instead.
 */
async function updateOrReinstall(parsed: ParsedArgs, telemetryContext: WrapperTelemetryContext): Promise<number> {
  try {
    return await runUpdate(parsed);
  } catch (error) {
    // Only the Pane host lookup connects to the daemon; --cli-only and --status never reach it.
    if (!(error instanceof PaneDaemonClientError && error.connectionFailure)) throw error;
    assertLinuxUpdateTarget(resolvePaneDirectory(parsed.paneDir));
    console.log('runpane: Pane is not running on this machine, so runpane installs the release instead of updating it in place.');
    return installOrUpdate(parsed, telemetryContext);
  }
}

export async function installOrUpdate(parsed: ParsedArgs, telemetryContext?: WrapperTelemetryContext): Promise<number> {
  const target = parsed.command === 'update' ? 'client' : parsed.target;
  const context = telemetryContext ?? createInstallTelemetryContext(parsed, target);
  context.target = target;
  context.paneVersion = parsed.paneVersion;
  context.channel = parsed.channel;
  context.format = parsed.format;
  context.dryRun = parsed.dryRun;
  if (!parsed.dryRun && shouldReuseExistingPane(parsed, target)) {
    const existing = resolveExistingPanePath(parsed.panePath);
    if (existing) {
      console.log(`runpane: using existing Pane executable at ${existing}`);
      console.log('runpane: starting remote setup...');
      context.installKind = 'existing';
      const code = await spawnPane(existing, ['--remote-setup', ...parsed.remoteSetupArgs]);
      context.exitCode = code;
      if (code !== 0) {
        context.failureStage = 'remote_setup';
        context.failureCategory = 'process_exit';
      }
      return code;
    }
  }

  let platform: ReturnType<typeof detectPlatform>;
  try {
    platform = detectPlatform();
    context.platform = platform;
  } catch (error) {
    context.failureStage = 'resolve_release';
    context.failureCategory = categorizeFailure(error);
    throw error;
  }
  console.log(`runpane: resolving Pane release ${parsed.paneVersion}...`);
  let resolved: Awaited<ReturnType<typeof resolveRelease>>;
  try {
    resolved = await resolveRelease({
      version: parsed.paneVersion,
      channel: parsed.channel,
      source: SOURCE,
      platform,
      format: parsed.format,
      target
    });
    context.resolvedFormat = resolved.format;
  } catch (error) {
    context.failureStage = 'resolve_release';
    context.failureCategory = categorizeFailure(error);
    throw error;
  }

  if (parsed.dryRun) {
    printDryRun(parsed, resolved.artifact.name, resolved.preferredDownloadUrl, resolved.fallbackDownloadUrl);
    return 0;
  }

  console.log(`runpane: selected ${resolved.artifact.name}`);
  console.log(`runpane: downloading ${resolved.artifact.name}...`);
  await trackWrapperEvent('runpane_wrapper_download_requested', context);
  let artifact: Awaited<ReturnType<typeof downloadArtifact>>;
  try {
    artifact = await downloadArtifact(resolved, parsed.downloadDir, parsed.verbose, async (error) => {
      await trackWrapperEvent('runpane_wrapper_github_fallback_used', {
        ...context,
        usedFallback: true,
        failureStage: 'download',
        failureCategory: categorizeFailure(error),
      });
    });
    context.usedFallback = artifact.usedFallback;
    await trackWrapperEvent('runpane_wrapper_download_succeeded', context);
  } catch (error) {
    const failureCategory = categorizeFailure(error);
    context.failureStage = failureCategory === 'checksum' ? 'checksum' : 'download';
    context.failureCategory = failureCategory;
    await trackWrapperEvent('runpane_wrapper_download_failed', context);
    throw error;
  }
  console.log(`runpane: downloaded ${artifact.fileName}${artifact.usedFallback ? ' from GitHub fallback' : ''}`);
  console.log('runpane: installing Pane...');
  let installed: Awaited<ReturnType<typeof installPaneArtifact>>;
  try {
    installed = await installPaneArtifact(artifact, {
      parsed,
      platform,
      format: resolved.format,
      target
    });
    context.installKind = installed.installKind;
  } catch (error) {
    context.failureStage = 'install';
    context.failureCategory = categorizeFailure(error);
    throw error;
  }
  const unfinished = unfinishedInstallError(installed, { format: resolved.format, target, fileName: artifact.fileName });
  if (unfinished) {
    context.failureStage = 'install';
    context.failureCategory = categorizeFailure(unfinished);
    throw unfinished;
  }

  if (target === 'daemon') {
    console.log('runpane: starting remote setup...');
    const code = await spawnPane(installed.executablePath, ['--remote-setup', ...parsed.remoteSetupArgs]);
    context.exitCode = code;
    if (code !== 0) {
      context.failureStage = 'remote_setup';
      context.failureCategory = 'process_exit';
    }
    return code;
  }

  if (installed.installKind === 'installed') {
    try {
      launchPaneClient(installed.executablePath);
    } catch (error) {
      context.failureStage = 'launch';
      context.failureCategory = categorizeFailure(error);
      throw error;
    }
  }

  console.log(`Pane ${installed.installKind === 'existing' ? 'found' : 'installed'}: ${installed.executablePath}`);
  return 0;
}

function createInstallTelemetryContext(parsed: ParsedArgs, target: ParsedArgs['target']): WrapperTelemetryContext {
  return {
    command: parsed.command,
    resolvedCommand: parsed.command === 'install' || parsed.command === 'update' ? parsed.command : undefined,
    target,
    paneVersion: parsed.paneVersion,
    channel: parsed.channel,
    format: parsed.format,
    dryRun: parsed.dryRun,
  };
}

function printDryRun(
  parsed: ParsedArgs,
  artifactName: string,
  preferredDownloadUrl: string,
  fallbackDownloadUrl: string
): void {
  const target = parsed.command === 'update' ? 'client' : parsed.target;
  console.log('runpane dry run');
  console.log(`Command: ${parsed.command}`);
  console.log(`Target: ${target}`);
  console.log(`Pane release: ${parsed.paneVersion}`);
  console.log(`Channel: ${parsed.channel}`);
  console.log(`Format: ${parsed.format}`);
  console.log(`Artifact: ${artifactName}`);
  console.log(`Preferred download: ${preferredDownloadUrl}`);
  console.log(`GitHub fallback: ${fallbackDownloadUrl}`);
  if (parsed.panePath) {
    console.log(`Existing Pane path: ${parsed.panePath}`);
  }
  if (target === 'daemon') {
    console.log(`Pane command: <pane executable> --remote-setup ${parsed.remoteSetupArgs.join(' ')}`.trim());
  }
}

/** `--json` for runpane itself; anything after `--` belongs to the command it runs elsewhere. */
if (require.main === module) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    printFailure(error, wantsJsonOutput(process.argv.slice(2)));
    // `runpane run` keeps 1 for the command's own status.
    process.exitCode = isRunArgv(process.argv.slice(2)) ? EXIT_NOT_RUN : 1;
  });
}
