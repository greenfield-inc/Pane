import {
  RUNPANE_CONTRACT,
  type ArtifactFormat,
  type InstallTarget,
  type RunpaneAgent,
  type RunpaneChannel,
  type RunpaneCommand
} from './generated/contract';
import { boundary, decodeBoundary } from './boundaryDecoder';
import { RunpaneError } from './errors';
import { isTodoCommand, todosDisabledError, todosOn, withoutTodoLines } from './todosFeature';
import { browserWorkspaceNext, SIGN_IN_CHECK } from './workspace';
import { BROWSER_BOOLEAN_FLAGS, BROWSER_VALUE_FLAGS, setBrowserFlag, type BrowserRequest } from './browser';

export type { ArtifactFormat, InstallTarget, RunpaneAgent, RunpaneCommand };

export interface ParsedArgs {
  command: RunpaneCommand;
  helpTopic?: string;
  target: InstallTarget;
  paneVersion: string;
  updateScope?: 'both' | 'pane' | 'cli';
  updateStatus?: string;
  updateWait?: boolean;
  channel: RunpaneChannel;
  format: ArtifactFormat;
  downloadDir?: string;
  panePath?: string;
  dryRun: boolean;
  yes: boolean;
  verbose: boolean;
  json: boolean;
  contextCommand?: string;
  paneDir?: string;
  repo?: string;
  paneId?: string;
  sessionId?: string;
  panelId?: string;
  repoPath?: string;
  folder?: string;
  resume?: string;
  name?: string;
  worktreeName?: string;
  branch?: string;
  baseBranch?: string;
  agent?: RunpaneAgent;
  toolCommand?: string;
  /** `--chat`: open the agent as a chat tab. */
  chat?: boolean;
  /** `--agent` with `--chat` naming an agent outside the terminal agents; the host decides whether it can run it. */
  chatAgent?: string;
  /** `panels create --chat --full-access`: the composer's Full access, on before the first prompt. */
  fullAccess?: boolean;
  /** `panels create --chat --mode <mode>`: the composer's permission mode. `--model` and `--effort` arrive as handoffModel and handoffEffort. */
  chatMode?: string;
  /** `--agent-farm <profile>`: start an Agent Farm profile in a chat tab. */
  agentFarm?: string;
  /** `--arg key=value`, repeatable: launch arguments for --agent-farm. */
  launchArgs?: Record<string, string>;
  /** `panels create --parent <token>`: the Agent Farm parent token of a launch link started with --agent-farm (T-83 P3). */
  agentFarmParent?: string;
  title?: string;
  url?: string;
  file?: string;
  placement?: 'split' | 'tab';
  initialInput?: string;
  initialInputFile?: string;
  asFilePointer?: boolean;
  /** `--attach`, repeatable: files copied beside the prompt file. */
  attachments?: string[];
  interrupt?: boolean;
  panelInput?: string;
  panelInputFile?: string;
  fromJson?: string;
  /** `repos update`: Project Settings values, and the settings to clear. */
  buildScript?: string;
  runScript?: string;
  archiveScript?: string;
  worktreeFolder?: string;
  openIdeCommand?: string;
  systemPrompt?: string;
  extraDirectories?: string;
  clear?: string[];
  /** `--env`, repeatable: `VAR=NAME` for secrets exec, a JSON array of variables for repos update. */
  envArgs?: string[];
  /** `repos update --env-remove`: project variables to remove. */
  envRemove?: string[];
  /** `runpane secrets`: the secret project, exec's --only and --file names, and request's reason. */
  project?: string;
  /** `runpane browser`: the request the command sends to Pane, built from its flags. */
  browserRequest?: BrowserRequest;
  /** `runpane devices`: open's platform and device, run's --background and --wait-ms, free's --idle. */
  devicePlatform?: string;
  deviceName?: string;
  deviceWaitMs?: number;
  deviceBackground?: boolean;
  deviceIdle?: boolean;
  only?: string[];
  secretFiles?: string[];
  /** `secrets lease`: the secret names, given as words. */
  secretNames?: string[];
  /** `secrets set --site`: where agents start with the secret. */
  secretSites?: string[];
  /** `secrets lease end --id`: the lease to end. */
  leaseId?: string;
  reason?: string;
  /** `runpane theme set`: --theme, --colors (JSON text) and --css. --base arrives as baseBranch. */
  themeId?: string;
  themeColors?: string;
  themeCss?: string;
  themeCorners?: string;
  /** `runpane machine cleanup --kind`: checked against the contract's reclaim kinds when it runs. */
  kind?: string;
  timeoutMs?: number;
  waitReady?: boolean;
  readyTimeoutMs?: number;
  concurrency?: number;
  limit?: number;
  waitCondition?: string;
  contains?: string;
  intervalMs?: number;
  source?: string;
  noFocus?: boolean;
  focus?: boolean;
  pinned?: boolean;
  noPinned?: boolean;
  noAssociate?: boolean;
  composerStrategy?: string;
  force?: boolean;
  removeWorktree?: boolean;
  merged?: boolean;
  /** panes archive --session --merged --closed: also Panes whose PR closed unmerged. */
  closed?: boolean;
  launch?: boolean;
  watchAs?: string;
  watchSince?: number;
  watchEpoch?: string;
  watchFrom?: 'now' | 'earliest';
  watchKinds?: string[];
  watchPaneIds?: string[];
  watchExcludePaneIds?: string[];
  nameContains?: string;
  follow?: boolean;
  /** Watch only: wait across daemon calls for the first matching event, print it, and exit 0. */
  untilEvent?: boolean;
  agentsOnly?: boolean;
  ackNow?: boolean;
  includeHeldInput?: boolean;
  watchFormat?: 'lines' | 'json';
  heartbeatSeconds?: number;
  idleAfterMs?: number;
  settleMs?: number;
  blockedSettleMs?: number;
  minIntervalMs?: number;
  idleBackoff?: boolean;
  /** Watch --follow only: exit after this long with no events but IDLE. */
  expireAfterMs?: number;
  allManaged?: boolean;
  allStopped?: boolean;
  includeShells?: boolean;
  noHeldInput?: boolean;
  selfTest?: boolean;
  /** Watch only: drop the _ok, _heartbeat, and _reconnected control lines. */
  quiet?: boolean;
  report?: boolean;
  /** Doctor only: update stale npm installs of runpane to the Pane-managed version. */
  fix?: boolean;
  bodyFile?: string;
  message?: string;
  query?: string;
  doc?: string;
  keys?: string[];
  toolsets?: string[];
  readOnly?: boolean;
  reportState?: ReportState;
  reportPr?: number;
  reportHead?: string;
  summary?: string;
  summaryFile?: string;
  question?: string;
  /** panels conversation `--conversation`: the conversation (agent session) id the panel is on. */
  conversationId?: string;
  /** panels conversation `--source`: what started that conversation. */
  conversationSource?: ConversationSource;
  /** panels conversation `--hook`: read a SessionStart hook's stdin, silently. */
  hook?: boolean;
  /** links create: print the https://runpane.com/open form of a start link. */
  web?: boolean;
  /** panels create|submit, panes create `--wait`: block until that panel reports, misses its report, is blocked, or exits. */
  waitForResult?: boolean;
  /** `--timeout` with `--wait`: give up after this long (exit 124). */
  waitTimeoutMs?: number;
  /**
   * panels create|submit, panes create: whether the sender waits for a `runpane report`.
   * Unset leaves it to the daemon, which expects one for work an agent sent.
   */
  expectReport?: boolean;
  /** `sessions switch-profile` (T-171): the Agent Farm profile, its variant, the new-conversation consent and the stale-read guard. */
  switchProfile?: string;
  switchVariant?: string;
  newConversation?: boolean;
  expectedRevision?: number;
  /** inbox ack: clear every item of the Session. */
  all?: boolean;
  /** inbox ack: the item ids to clear. */
  inboxIds?: string[];
  /** inbox ack `--decision`: the D-n to record on each item. */
  inboxDecision?: string;
  lockTtlMs?: number;
  lockWaitMs?: number;
  note?: string;
  /** `runpane notify`: the question fields as given; JSON ones are parsed and checked when it runs. */
  notifyUi?: string;
  notifyContext?: string;
  /** `--headline`, `--subhead`: the card's small text, on notify and report --state blocked. */
  notifyHeadline?: string;
  notifySubhead?: string;
  /** `report --state blocked --act-in <panel-id>`: the tab the person must act in. */
  reportActIn?: string;
  /** `report --state done --keep <reason>`: why what the tab still runs stays up. */
  reportKeep?: string;
  notifyChoices?: string;
  notifyDetail?: string;
  notifyDetailLabel?: string;
  notifySuggestions?: string;
  notifyAction?: string;
  notifyLinks?: string;
  /** `notify --check`: check the card and print it as Pane would post it, posting nothing. */
  notifyCheck?: boolean;
  notifyRelays?: string;
  notifyAboutSession?: string;
  notifyQuestions?: string;
  /** `notify --took <id|Q-n> answer|question`: the approval, and the word after it (or `--took-as`). */
  notifyTook?: string;
  notifyTookAs?: string;
  notifyStatus?: string;
  /** `notify --close <id|Q-n>`: the asker withdraws its own waiting card. */
  notifyClose?: string;
  /** `notify --update <id|Q-n> --asked <text> --what-changed <text>` */
  notifyUpdate?: string;
  notifyAsked?: string;
  notifyWhatChanged?: string;
  /** `runpane todos <verb>`: the words after the verb (the to-do, then a title, target, id or text). */
  todoArgs?: string[];
  /** `runpane reply` and `runpane messages <verb>`: the words after the command (the message id, then reply's text). */
  messageArgs?: string[];
  /** panels submit `--await-reply`: wait for the receiving agent's `runpane reply` and print it. */
  awaitReply?: boolean;
  /** todos create|update `--done-when`, repeatable; a JSON array of lines also works (the MCP tool's input). */
  doneWhen?: string[];
  /** todos create `--parent <T-n>`. */
  todoParent?: string;
  /** todos update `--check` / `--uncheck`: 1-based done-when lines. */
  todoCheck?: number[];
  todoUncheck?: number[];
  /** todos attach `--label`. */
  label?: string;
  /** todos create `--no-start`. */
  noStart?: boolean;
  /** todos comment `--escalate`. */
  escalate?: boolean;
  /** todos review `--no-attachments <why>`. */
  noAttachments?: string;
  /** todos done `--person-said <words>`. */
  personSaid?: string;
  /** todos snooze and sessions snooze `--until <time>`, as typed. */
  snoozeUntil?: string;
  /** `runpane groups <verb>`: the words after the verb (the group, then Sessions). */
  groupArgs?: string[];
  machineArgs?: string[];
  /** sessions add-trigger's (and send-later's) and groups' own options, as typed. */
  groupFlags?: {
    at?: string;
    why?: string;
    description?: string;
    icon?: string;
    color?: string;
    instructionsFile?: string;
    before?: string;
    position?: string;
    compactMessage?: string;
    trigger?: string;
    compact?: boolean;
    instructions?: boolean;
  };
  /** todos snooze `--remind-me`: a reminder card for the person instead of waking the agents. */
  remindMe?: boolean;
  /** todos list `--status <status>`. */
  todoStatus?: string;
  /** notify, report and agents start `--todo <T-n>`: the to-do it belongs to. */
  todo?: string;
  /** sessions add-trigger: its cron. */
  cron?: string;
  /** `runpane workspace <machine> ...` */
  workspaceMachine?: string;
  workspacePath?: string;
  execCommand?: string[];
  cwd?: string;
  /** `workspace write --content`; without it, write reads stdin. */
  writeContent?: string;
  /** `runpane link <link>`: a one-time link from another computer's Pane. */
  pairingLink?: string;
  /** `runpane handoff <destination...>` */
  handoffDestination?: string;
  handoffTemplate?: boolean;
  handoffNoteFile?: string;
  handoffMachine?: string;
  handoffModel?: string;
  handoffEffort?: string;
  handoffPush?: boolean;
  /** Start a fresh agent with the note instead of carrying the sender's own session. */
  handoffNoteOnly?: boolean;
  remoteSetupArgs: string[];
}

/** `runpane report --state`: what a worker says about its task. */
type ReportState = 'working' | 'ready' | 'blocked' | 'failed' | 'done';
const REPORT_STATES: readonly ReportState[] = ['working', 'ready', 'blocked', 'failed', 'done'];
const reportStateSchema = boundary.enumeration(...REPORT_STATES);
const HEAD_PATTERN = /^[0-9a-fA-F]{7,40}$/;

/** `runpane panels conversation --source`: what started the conversation, as Claude Code's SessionStart hook names it. */
export type ConversationSource = 'startup' | 'resume' | 'clear' | 'compact';
export const CONVERSATION_SOURCES: readonly ConversationSource[] = ['startup', 'resume', 'clear', 'compact'];
const conversationSourceSchema = boundary.enumeration('startup', 'resume', 'clear', 'compact');
/** A conversation id runpane passes on: Claude and Codex session ids are UUIDs; this also bounds anything a hook sends. */
export const CONVERSATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

function isConversationSource(value: string): value is ConversationSource {
  return CONVERSATION_SOURCES.some((source) => source === value);
}

const COMMAND_MATCHERS = RUNPANE_CONTRACT.commands
  .map((command) => ({ name: command.name, tokens: command.name.split(' ') }))
  .sort((a, b) => b.tokens.length - a.tokens.length);
const TARGETS = new Set<string>(RUNPANE_CONTRACT.enums.installTargets);
const FORMATS = new Set<string>(RUNPANE_CONTRACT.enums.artifactFormats);
const CHANNELS = new Set<string>(RUNPANE_CONTRACT.enums.channels);
const AGENTS = new Set<string>(RUNPANE_CONTRACT.enums.agents);
const commandSchema = boundary.enumeration(...RUNPANE_CONTRACT.commands.map((command) => command.name));
const targetSchema = boundary.enumeration(...RUNPANE_CONTRACT.enums.installTargets);
const formatSchema = boundary.enumeration(...RUNPANE_CONTRACT.enums.artifactFormats);
const channelSchema = boundary.enumeration(...RUNPANE_CONTRACT.enums.channels);
const agentSchema = boundary.enumeration(...RUNPANE_CONTRACT.enums.agents);
const AGENT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/u;
const COMMAND_GROUP_HELP_TOPICS = new Set(['panes', 'panels', 'sessions', 'groups', 'workspace', 'lock', 'machine', 'machines', 'todos', 'messages', 'secrets', 'devices', 'browser']);
const LOCK_DURATION_PATTERN = /^(\d+)(ms|s|m|h)?$/u;
const LOCK_DURATION_UNIT_MS = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 } as const;
const MAX_LOCK_DURATION_MS = 86_400_000;

const REMOTE_VALUE_FLAGS = new Set<string>(RUNPANE_CONTRACT.flags.remoteValue.map((flag) => flag.name));
const REMOTE_BOOLEAN_FLAGS = new Set<string>(RUNPANE_CONTRACT.flags.remoteBoolean.map((flag) => flag.name));
/** The event kinds `runpane watch --kinds` takes. */
const WATCH_KINDS: readonly string[] = RUNPANE_CONTRACT.jsonSchemas.workspaceEntry.properties.kind.enum;
/** sessions send-later's and groups' value options, and where each is kept. */
const GROUP_VALUE_FLAGS = new Map<string, 'at' | 'why' | 'description' | 'icon' | 'color' | 'instructionsFile' | 'before' | 'position' | 'compactMessage' | 'trigger'>([
  ['--at', 'at'], ['--why', 'why'], ['--description', 'description'], ['--icon', 'icon'], ['--color', 'color'],
  ['--instructions-file', 'instructionsFile'], ['--before', 'before'], ['--position', 'position'],
  ['--compact-message', 'compactMessage'], ['--trigger', 'trigger'],
]);
/** Flags only some commands own; on any other they are refused rather than ignored. */
const FLAG_OWNERS = new Map<string, readonly string[]>([
  ['--profile', ['sessions switch-profile']],
  ['--variant', ['sessions switch-profile']],
  ['--new-conversation', ['sessions switch-profile']],
  ['--expect-revision', ['sessions switch-profile']],
  ['--relays', ['notify']],
  ['--questions', ['notify', 'report', 'todos ask', 'todos comment']],
  ['--took', ['notify']],
  ['--took-as', ['notify']],
  ['--close', ['notify']],
  ['--status', ['notify', 'update', 'todos list']],
  ['--update', ['notify']],
  ['--asked', ['notify']],
  ['--what-changed', ['notify']],
  ['--decision', ['inbox ack']],
  ['--reason', ['secrets request', 'secrets lease', 'todos drop']],
  ['--id', ['secrets lease end']],
  ['--site', ['secrets set', 'browser signed-in']],
  ['--platform', ['devices open', 'devices screenshot', 'devices act', 'devices run', 'devices close']],
  ['--device', ['devices open']],
  ['--wait-ms', ['devices run']],
  ['--background', ['devices run']],
  ['--idle', ['devices free']],
  ['--theme', ['theme set']],
  ['--colors', ['theme set']],
  ['--css', ['theme set']],
  ['--corners', ['theme set']],
  ['--kind', ['machine cleanup', 'todos attach']],
  ['--done-when', ['todos create', 'todos update']],
  ['--parent', ['todos create', 'panels create']],
  ['--check', ['todos update', 'notify']],
  ['--uncheck', ['todos update']],
  ['--label', ['todos attach']],
  ['--no-start', ['todos create']],
  ['--escalate', ['todos comment']],
  ['--await-reply', ['panels submit']],
  ['--no-attachments', ['todos review']],
  ['--person-said', ['todos done']],
  ['--until', ['todos snooze', 'sessions snooze']],
  ['--at', ['sessions send-later', 'sessions add-trigger']],
  ['--why', ['sessions send-later', 'sessions add-trigger']],
  ['--compact', ['sessions add-trigger']],
  ['--compact-message', ['sessions add-trigger']],
  ['--trigger', ['sessions remove-trigger']],
  ['--description', ['groups create', 'groups edit']],
  ['--icon', ['groups create', 'groups edit']],
  ['--color', ['groups create', 'groups edit']],
  ['--instructions-file', ['groups create', 'groups edit']],
  ['--before', ['groups move']],
  ['--position', ['groups move']],
  ['--instructions', ['groups show']],
  ['--remind-me', ['todos snooze']],
  ['--todo', ['notify', 'report', 'agents start']],
  ['--keep', ['report']],
  ['--conversation', ['panels conversation']],
  ['--hook', ['panels conversation']],
  ['--web', ['links create']],
]);
/** Commands that pick their computer with --machine. Any other refuses it: ignored, it would let the command run on this one. */
const MACHINE_COMMANDS = new Set<string>(['handoff', 'ask', 'models']);
/** Commands that can rehearse. Any other refuses --dry-run: ignored, it would let the real thing run. */
const DRY_RUN_COMMANDS = new Set<string>([
  'install', 'update', 'handoff', 'repos add', 'repos update', 'panes create', 'panes adopt', 'panes archive',
  'panes pin', 'panes unpin', 'panes rename', 'panels close', 'machine cleanup',
]);
const LOCAL_VALUE_FLAGS = createFlagSet(RUNPANE_CONTRACT.flags.localValue);
const LOCAL_BOOLEAN_FLAGS = createFlagSet(RUNPANE_CONTRACT.flags.localBoolean);
const WRAPPER_VALUE_FLAGS = RUNPANE_CONTRACT.flags.wrapper.filter((flag) => 'value' in flag).map((flag) => flag.name);
/** Every flag whose next word is its value, never one of the command's own words. */
const SPACED_VALUE_FLAGS = new Set<string>([...LOCAL_VALUE_FLAGS, ...WRAPPER_VALUE_FLAGS, ...REMOTE_VALUE_FLAGS]);
const INLINE_VALUE_FLAGS = new Set<string>([
  ...LOCAL_VALUE_FLAGS,
  ...WRAPPER_VALUE_FLAGS,
  '--command',
  ...BROWSER_VALUE_FLAGS.keys(),
]);

const DEFAULTS: Omit<ParsedArgs, 'command'> = {
  target: RUNPANE_CONTRACT.defaults.target,
  paneVersion: RUNPANE_CONTRACT.defaults.paneVersion,
  updateScope: 'both',
  updateWait: false,
  channel: RUNPANE_CONTRACT.defaults.channel,
  format: RUNPANE_CONTRACT.defaults.format,
  dryRun: RUNPANE_CONTRACT.defaults.dryRun,
  yes: RUNPANE_CONTRACT.defaults.yes,
  verbose: RUNPANE_CONTRACT.defaults.verbose,
  json: false,
  remoteSetupArgs: []
};

// `runpane --pane-dir <dir> <command>` puts the global flag before the command;
// set those tokens aside so the command matches, then parse them with the flags.
function takeLeadingPaneDir(args: string[]): string[] {
  const taken: string[] = [];
  while (args[0] === '--pane-dir' || args[0]?.startsWith('--pane-dir=')) {
    taken.push(...args.splice(0, args[0] === '--pane-dir' ? 2 : 1));
  }
  return taken;
}

/** Loops became Session triggers (Pane moved each loop to a Session): `runpane loops …` says where they went. */
function loopsRemovedError(): RunpaneError {
  return new RunpaneError(
    'ERR_RUNPANE_LOOPS_REMOVED',
    'Loops are now Session triggers: Pane moved each loop to a Session when it updated. Nothing was changed.',
    'Add a repeating trigger with `runpane sessions add-trigger --session <id|name> --name <name> --cron "<expr>" --message <text>`; `runpane sessions get --session <id|name>` shows a Session\'s triggers.',
  );
}

export function parseRunpaneArgs(argv: string[]): ParsedArgs {
  const args = [...argv];
  const leadingPaneDirArgs = takeLeadingPaneDir(args);
  const first = args[0];

  if (!first || first === '-h' || first === '--help') {
    return { command: 'help', ...DEFAULTS };
  }

  if (first === '-v' || first === '--version') {
    return { command: 'version', ...DEFAULTS };
  }

  if (first === 'help') {
    args.shift();
    if (args[0] === 'autopilot') throw autopilotRemovedError();
    return {
      command: 'help',
      helpTopic: args.join(' ') || undefined,
      ...DEFAULTS
    };
  }

  if (first === 'loops') throw loopsRemovedError();

  const groupHelpTopic = matchCommandGroupHelp(args);
  if (groupHelpTopic) {
    return {
      command: 'help',
      helpTopic: groupHelpTopic,
      ...DEFAULTS
    };
  }

  if (first === 'autopilot') throw autopilotRemovedError();
  const workspaceMachine = takeWorkspaceMachine(args);
  const matched = matchCommand(args);
  if (!matched) {
    const group = RUNPANE_CONTRACT.commands.filter(command => command.name.startsWith(`${first} `));
    if (group.length > 0) {
      const problem = args[1] && !args[1].startsWith('-') ? `Unknown ${first} command: ${args[1]}` : `runpane ${first} needs a command.`;
      const commands = first in RUNPANE_CONTRACT.help.npm ? helpText(first, todosOn()) : ['Commands:', ...group.map(command => `  runpane ${command.name}`)].join('\n');
      throw new Error(`${problem}\n\n${commands}`);
    }
    throw new Error(`Unknown command: ${first}\n\n${helpText(undefined, todosOn())}`);
  }

  args.splice(0, matched.tokens.length);
  const workspaceArgs = takeWorkspaceVerbArgs(matched.name, args);

  const parsed: ParsedArgs = {
    command: decodeBoundary(matched.name, commandSchema),
    ...DEFAULTS,
    remoteSetupArgs: []
  };

  if (parsed.command === 'install' && args[0] && !args[0].startsWith('-')) {
    const target = args.shift();
    if (!target || !TARGETS.has(target)) {
      throw new Error(`Unknown install target: ${target ?? ''}. Expected "client" or "daemon".`);
    }
    parsed.target = decodeBoundary(target, targetSchema);
  }

  if (parsed.command === 'update') {
    parsed.target = 'client';
    parsed.updateScope = 'both';
  }

  Object.assign(parsed, workspaceArgs, workspaceMachine ? { workspaceMachine } : {});
  args.unshift(...leadingPaneDirArgs);
  if (parsed.command === 'watch') {
    const removed = new Map(Object.entries({
      '--settle': '--ready-settle',
      '--format': '--json (or omit for lines)',
      '--agents-only': '--include-shells to include shells; agents are the default',
      '--all-managed': 'omit it; all managed Panes are the default',
      '--quiet': 'omit it; heartbeats are off by default',
      '--no-control-lines': 'omit it; WATCH OK and errors always print',
      '--idle-backoff': 'omit it; backoff is the default',
      '--present': '--follow with individual duration overrides such as --ready-settle 1m --blocked-settle 15s --min-interval 2m',
      '--profile': '--follow with individual duration overrides such as --ready-settle 1m --blocked-settle 15s --min-interval 2m'
    }));
    for (const token of args) {
      const flag = token.split('=')[0];
      if (removed.get(flag)) throw new Error(`${flag} was removed from runpane watch. Use ${removed.get(flag)}.`);
    }
  }
  parseFlags(args, parsed);
  if (parsed.chatAgent !== undefined && !parsed.chat) throw invalidAgentError(parsed.chatAgent);
  if (parsed.command === 'watch' && parsed.follow && parsed.timeoutMs === 0) {
    throw new Error('--timeout-ms must be greater than 0 with --follow.');
  }
  if (parsed.command === 'watch' && parsed.untilEvent) validateUntilEventArgs(parsed);
  if (parsed.command === 'watch' && parsed.sessionId !== undefined && parsed.watchPaneIds?.length) {
    throw new Error('runpane watch accepts either --session or --pane, not both; --session already follows every Pane in the Session.');
  }
  if (parsed.command === 'watch' && parsed.sessionId !== undefined && parsed.allManaged) {
    throw new Error('runpane watch accepts either --session or --all-managed, not both.');
  }
  if (parsed.command === 'watch' && parsed.allManaged && parsed.watchPaneIds?.length) {
    throw new Error('runpane watch accepts either --all-managed or --pane, not both.');
  }
  if (parsed.command === 'panes archive') {
    validatePanesArchiveArgs(parsed);
  }
  if (parsed.command === 'watch' && parsed.json && parsed.watchFormat === 'lines') {
    throw new Error('runpane watch accepts either --json or --format lines, not both.');
  }
  const cadenceValueFlagPresent = hasCadenceValueFlag(parsed);
  if (parsed.command === 'watch' && !parsed.follow && (cadenceValueFlagPresent || parsed.expireAfterMs !== undefined)) {
    throw new Error('--ready-settle, --blocked-settle, --min-interval, and --expire-after require --follow.');
  }
  if (parsed.command === 'watch' && parsed.watchSince !== undefined && cadenceValueFlagPresent) {
    throw new Error('runpane watch accepts either --since or --ready-settle/--blocked-settle/--min-interval, not both (cadence needs a named cursor).');
  }
  if (parsed.command === 'watch' && parsed.watchEpoch !== undefined && (parsed.watchSince === undefined || parsed.watchAs)) {
    throw new Error('--epoch requires --since and cannot be combined with --as.');
  }
  if (parsed.command === 'watch') applyWatchDefaults(parsed);
  if (parsed.command === 'report') validateReportArgs(parsed);
  if (parsed.command === 'panels conversation') validateConversationArgs(parsed);
  validateWaitForResultArgs(parsed);
  if (parsed.command === 'inbox ack' && !parsed.all && !parsed.inboxIds?.length) {
    throw new Error('runpane inbox ack needs the item ids to clear, or --all --session <id|name>.');
  }
  if (parsed.command === 'inbox ack' && parsed.all && parsed.inboxIds?.length) {
    throw new Error('runpane inbox ack accepts either item ids or --all, not both.');
  }
  return parsed;
}

/** `runpane autopilot …`: Autopilot was removed from Pane; its commands say so instead of "Unknown command". */
function autopilotRemovedError(): RunpaneError {
  return new RunpaneError('ERR_AUTOPILOT_REMOVED', 'Autopilot was removed from Pane, so runpane autopilot no longer exists. Nothing was run.', 'Answer approvals in Pane\'s Approvals, or ask a Session\'s orchestrator.');
}

function invalidAgentError(value: string): Error {
  return new Error(`Invalid --agent "${value}". Expected one of: ${[...AGENTS].join(', ')}. With --chat, --agent takes any agent the host can run.`);
}

/** The commands whose `--wait` is a switch: wait for the worker's report or, on `run`, for the command to end. */
const WAIT_FOR_RESULT_COMMANDS: ReadonlySet<string> = new Set(['panels submit', 'panels create', 'panes create', 'run']);

function validateWaitForResultArgs(parsed: ParsedArgs): void {
  // `ask` bounds its one agent turn with --timeout.
  if (parsed.awaitReply && parsed.waitForResult) {
    throw new Error('Pass either --wait (the worker\'s report) or --await-reply (the receiving agent\'s runpane reply), not both.');
  }
  // `ask` bounds its one agent turn with --timeout; --await-reply and `messages wait` bound their wait for a reply.
  if (parsed.waitTimeoutMs !== undefined && !parsed.waitForResult && !parsed.awaitReply && parsed.command !== 'ask' && parsed.command !== 'messages wait') {
    throw new Error('--timeout only applies with --wait or --await-reply.');
  }
  if (!parsed.waitForResult || parsed.command === 'run') return;
  if (parsed.expectReport === false) {
    throw new Error('--wait waits for the worker\'s report, so it cannot be combined with --no-expect-report.');
  }
  parsed.expectReport = true;
}

/** Bare values preserve the old millisecond convention (heartbeat: seconds). */
function parseWatchDuration(flag: string, value: string, bareUnit = 1): number {
  if (value === 'off') return 0;
  const match = /^(\d+)(ms|s|m|h)?$/u.exec(value);
  const units = new Map(Object.entries({ ms: 1, s: 1000, m: 60000, h: 3600000 }));
  const duration = match ? Number(match[1]) * (match[2] ? (units.get(match[2]) ?? bareUnit) : bareUnit) : NaN;
  if (!Number.isSafeInteger(duration) || duration < 0 || duration > 2147483647) {
    throw new Error(`${flag} must be a duration such as 30s, 3m, 3h, or 0 (at most 2147483647ms).`);
  }
  return duration;
}

function applyWatchDefaults(parsed: ParsedArgs): void {
  const defaults = RUNPANE_CONTRACT.defaults.watch;
  if (parsed.untilEvent) parsed.watchKinds ??= [...defaults.untilEvent.kinds];
  if (!parsed.follow) return;
  const follow = defaults.follow;
  parsed.watchKinds ??= [...follow.kinds];
  parsed.settleMs ??= parseWatchDuration('--ready-settle', follow.readySettle);
  parsed.blockedSettleMs ??= parseWatchDuration('--blocked-settle', follow.blockedSettle);
  parsed.minIntervalMs ??= parseWatchDuration('--min-interval', follow.minInterval);
  parsed.idleAfterMs ??= parseWatchDuration('--idle-after', follow.idleAfter);
  parsed.expireAfterMs ??= parseWatchDuration('--expire-after', follow.expireAfter);
  parsed.heartbeatSeconds ??= parseWatchDuration('--heartbeat', follow.heartbeat) / 1000;
  parsed.idleBackoff = follow.idleBackoff;
  // Numeric --since has no durable cadence state; keep it an immediate replay.
  if (parsed.watchSince !== undefined) {
    parsed.settleMs = 0;
    parsed.blockedSettleMs = 0;
    parsed.minIntervalMs = 0;
    parsed.idleBackoff = false;
  }
}

function validateUntilEventArgs(parsed: ParsedArgs): void {
  if (parsed.follow) {
    throw new Error('runpane watch accepts either --until-event or --follow, not both. Use --until-event to exit on the first event, or --follow to stream until interrupted.');
  }
  if (parsed.selfTest) {
    throw new Error('runpane watch accepts either --until-event or --self-test, not both. Run --self-test on its own to probe the watch path.');
  }
  if (parsed.timeoutMs === 0) {
    throw new Error('--timeout-ms must be greater than 0 with --until-event; it is the total deadline. Leave it out to wait as long as it takes.');
  }
}

const WORKSPACE_VERBS = new Set(['read', 'write', 'exec']);

/** Machine names `runpane workspace <name>` cannot take: they are its own subcommands. */
const WORKSPACE_SUBCOMMANDS = new Set(
  RUNPANE_CONTRACT.commands.filter((command) => command.name.startsWith('workspace ')).map((command) => command.name.split(' ')[1]),
);

/** `workspace <machine> read|write|exec ...` → `workspace read|write|exec ...` plus the machine. */
function takeWorkspaceMachine(args: string[]): string | undefined {
  if (args[0] !== 'workspace' || !args[1] || WORKSPACE_SUBCOMMANDS.has(args[1]) || args[1].startsWith('-')) return undefined;
  if (!WORKSPACE_VERBS.has(args[2] ?? '')) return undefined;
  return args.splice(1, 1)[0];
}

/** `--` (or else the first word after exec's options) takes the rest of the line for workspace and secrets exec; relay takes all of it; read and write take one path; inbox ack takes item ids; secrets lease takes secret names; link takes the link; profiles show and launch take the profile's name. */
function takeWorkspaceVerbArgs(command: string, args: string[]): Pick<ParsedArgs, 'workspacePath' | 'execCommand' | 'handoffDestination' | 'inboxIds' | 'pairingLink' | 'todoArgs' | 'messageArgs' | 'secretNames' | 'groupArgs' | 'machineArgs'> {
  if (command.startsWith('machines ')) return { machineArgs: takeTodoWords(args) };
  if (command.startsWith('todos ')) return { todoArgs: takeTodoWords(args) };
  if (command.startsWith('groups ')) return { groupArgs: takeTodoWords(args) };
  if (command === 'reply' || command.startsWith('messages ')) return { messageArgs: takeTodoWords(args) };
  if (command === 'link') {
    const [pairingLink] = takeArguments(args, 1);
    return pairingLink === undefined ? {} : { pairingLink };
  }
  if (command === 'inbox ack') {
    const ids = takeArguments(args);
    return ids.length ? { inboxIds: ids } : {};
  }
  // secrets lease takes the names as words before, between or after its options.
  if (command === 'secrets lease') {
    const names: string[] = [];
    for (let index = 0; index < args.length;) {
      if (args[index].startsWith('-')) index += LOCAL_VALUE_FLAGS.has(args[index]) ? 2 : 1;
      else names.push(...args.splice(index, 1));
    }
    return names.length ? { secretNames: names } : {};
  }
  if (command === 'handoff') {
    const words = takeArguments(args);
    return words.length ? { handoffDestination: words.join(' ') } : {};
  }
  // Every word after `relay` is pane-relay's, --help included.
  if (command === 'relay') return { execCommand: args.splice(0) };
  // agent-device's words, or device_run's command line, after `--`.
  if (command === 'devices act' || command === 'devices run') {
    const separator = args.indexOf('--');
    return separator === -1 ? {} : { execCommand: args.splice(separator).slice(1) };
  }
  if (command === 'workspace exec' || command === 'secrets exec' || command === 'run') {
    const separator = args.indexOf('--');
    if (separator !== -1) return { execCommand: args.splice(separator).slice(1) };
    // PowerShell drops `--` before a .ps1 shim sees it, so the first word that is not
    // one of exec's own options (or its value) starts the command.
    let start = 0;
    const takesValue = (arg: string) => LOCAL_VALUE_FLAGS.has(arg) && !(command === 'run' && arg === '--wait');
    while (args[start]?.startsWith('-')) start += takesValue(args[start]) ? 2 : 1;
    return start < args.length ? { execCommand: args.splice(start) } : {};
  }
  if (command === 'workspace read' || command === 'workspace write') {
    const [workspacePath] = takeArguments(args, 1);
    return workspacePath === undefined ? {} : { workspacePath };
  }
  return {};
}

/**
 * A command's words: every word that is not an option or an option's value, wherever it stands,
 * and everything after `--` (for a title that starts with "-"). They leave `args`.
 */
const OPTION_TOKEN_PATTERN = /^--?[a-zA-Z][a-zA-Z0-9-]*(?:=[\s\S]*)?$/;

function takeTodoWords(args: string[], isOption = (arg: string) => OPTION_TOKEN_PATTERN.test(arg), limit = Infinity): string[] {
  const words: string[] = [];
  const rest: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--') {
      const after = args.slice(index + 1);
      words.push(...after.splice(0, limit - words.length));
      // With its `--`, so a word too many is refused instead of read as an option.
      if (after.length > 0) rest.push('--', ...after);
      break;
    }
    // Only `-x`, `--flag` or `--flag=value` is an option: text such as "- fix the tests" (an MCP tool's positional input) is a word.
    if (!isOption(arg)) {
      (words.length < limit ? words : rest).push(arg);
      continue;
    }
    rest.push(arg);
    if (SPACED_VALUE_FLAGS.has(arg) && index + 1 < args.length) rest.push(args[++index]);
  }
  args.splice(0, args.length, ...rest);
  return words;
}

/** Ids, a link, a path or a destination: at most `limit`. Anything that starts with `-` is an option, so a mistyped one is refused. */
function takeArguments(args: string[], limit = Infinity): string[] {
  return takeTodoWords(args, (arg) => arg.startsWith('-'), limit);
}

/** Whether runpane itself was asked for JSON: a `--json` inside an exec command belongs to that command. */
export function wantsJsonOutput(argv: string[]): boolean {
  try {
    return parseRunpaneArgs(argv).json;
  } catch {
    const end = argv.indexOf('--');
    return (end === -1 ? argv : argv.slice(0, end)).includes('--json');
  }
}

/** Whether argv is a `runpane run`, here or on another machine, even when its options do not parse. */
export function isRunArgv(argv: string[]): boolean {
  const args = [...(splitWorkspacePassThrough(argv)?.command ?? argv)];
  takeLeadingPaneDir(args);
  return args[0] === 'run';
}

/** `runpane workspace <machine> <command...>` for any command other than read, write, and exec. */
export function splitWorkspacePassThrough(argv: string[]): { machine: string; command: string[] } | null {
  const args = [...argv];
  takeLeadingPaneDir(args);
  if (args[0] !== 'workspace' || !args[1] || WORKSPACE_SUBCOMMANDS.has(args[1]) || args[1].startsWith('-')) return null;
  if (!args[2] || WORKSPACE_VERBS.has(args[2])) return null;
  return { machine: args[1], command: args.slice(2) };
}

function validateReportArgs(parsed: ParsedArgs): void {
  if (!parsed.reportState) {
    throw new Error(`runpane report requires --state <${REPORT_STATES.join('|')}>.`);
  }
  if (parsed.summary !== undefined && parsed.summaryFile !== undefined) {
    throw new Error('runpane report accepts either --summary or --summary-file, not both.');
  }
  if (parsed.reportState === 'working' && !parsed.summary?.trim() && !parsed.summaryFile) {
    throw new Error('runpane report --state working requires --summary "<progress line>".');
  }
  if (parsed.reportState === 'blocked' && !parsed.question?.trim()) {
    throw new Error('runpane report --state blocked requires --question "<what you need answered>".');
  }
  if (parsed.reportState !== 'blocked' && (parsed.notifyChoices !== undefined || parsed.notifyQuestions !== undefined)) {
    throw new Error('runpane report takes --choices and --questions only with --state blocked: they are the buttons on its question card.');
  }
  if (parsed.reportState !== 'blocked' && (parsed.notifyHeadline !== undefined || parsed.notifySubhead !== undefined)) {
    throw new Error('runpane report takes --headline and --subhead only with --state blocked: they are the small text of its question card.');
  }
  if (parsed.reportState !== 'blocked' && parsed.reportActIn !== undefined) {
    throw new Error('runpane report takes --act-in only with --state blocked: it is the tab the person must act in to answer its question.');
  }
  if (parsed.reportState !== 'done' && parsed.reportKeep !== undefined) {
    throw new Error('runpane report takes --keep only with --state done: it is why what this tab still runs stays up after its work.');
  }
}

function validateConversationArgs(parsed: ParsedArgs): void {
  if (parsed.hook) {
    if (parsed.conversationId !== undefined || parsed.conversationSource !== undefined || parsed.panelId !== undefined
      || parsed.paneId !== undefined || parsed.json) {
      throw new RunpaneError(
        'ERR_RUNPANE_INVALID_ARGUMENT',
        'runpane panels conversation --hook reads the conversation from the hook\'s stdin and the panel from PANE_PANEL_ID, '
          + 'so it takes no --conversation, --source, --panel, --pane or --json. Nothing was recorded.',
        'Run `runpane panels conversation --hook` from a SessionStart hook, or report by hand with `runpane panels conversation --conversation <id>`.',
      );
    }
    return;
  }
  if (parsed.conversationId === undefined) throw missingConversationError();
}

export function missingConversationError(): RunpaneError {
  return new RunpaneError(
    'ERR_RUNPANE_INVALID_ARGUMENT',
    'runpane panels conversation needs --conversation <id>, or --hook when a Claude Code SessionStart hook runs it. Nothing was recorded.',
    'Run `runpane panels conversation --conversation <id> [--source startup|resume|clear|compact]`.',
  );
}

function validatePanesArchiveArgs(parsed: ParsedArgs): void {
  if (parsed.paneId && parsed.sessionId) {
    throw new Error('runpane panes archive accepts either --pane or --session, not both.');
  }
  if (parsed.merged && !parsed.sessionId) {
    throw new Error('--merged requires --session.');
  }
  if (parsed.closed && !parsed.sessionId) {
    throw new RunpaneError(
      'ERR_RUNPANE_INVALID_ARGUMENT',
      '--closed requires --session: it adds Panes whose PR closed unmerged to a Session sweep. Nothing was archived.',
      'Run `runpane panes archive --session <id|name> --merged --closed`, or archive one Pane with `runpane panes archive --pane <pane-id>`.',
    );
  }
  if (parsed.sessionId && !parsed.merged) {
    throw new Error('runpane panes archive --session requires --merged.');
  }
  if (parsed.sessionId && parsed.force) {
    throw new Error('runpane panes archive --session does not accept --force; archive one Pane with --pane to discard its work.');
  }
}

function parseFlags(rawArgs: string[], parsed: ParsedArgs): void {
  const { args, literalValues } = splitInlineValues(rawArgs);
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const isAgentContextCommand = parsed.command === 'agent-context';
    const isLocalCommand = isRunpaneLocalCommand(parsed.command);

    if (parsed.command === 'update') {
      if (arg === '--pane-only' || arg === '--cli-only') {
        const scope = arg === '--pane-only' ? 'pane' : 'cli';
        if (parsed.updateScope !== 'both' && parsed.updateScope !== scope) throw new Error('--pane-only and --cli-only are mutually exclusive.');
        parsed.updateScope = scope;
        continue;
      }
      if (arg === '--status') { parsed.updateStatus = readValue(args, ++index, arg, literalValues); continue; }
      if (arg === '--wait') { parsed.updateWait = true; continue; }
      if (arg === '--json') { parsed.json = true; continue; }
      if (arg === '--pane-dir') { parsed.paneDir = readValue(args, ++index, arg, literalValues); continue; }
    }

    if (arg === '-h' || arg === '--help') {
      const topic = parsed.command;
      parsed.command = 'help';
      parsed.helpTopic = topic;
      continue;
    }
    if (arg === '--dry-run') {
      if (parsed.command !== 'help' && !DRY_RUN_COMMANDS.has(parsed.command)) {
        throw new RunpaneError(
          'ERR_RUNPANE_NO_DRY_RUN',
          `runpane ${parsed.command} has no dry run, so it does not take --dry-run. Nothing was changed.`,
          `Read \`runpane help ${parsed.command}\`, and run it without --dry-run only when you mean to do it.`,
        );
      }
      parsed.dryRun = true;
      continue;
    }
    // Setup on a new host passes on flags it doesn't know, so a misread one would let the real thing run.
    if (arg.startsWith('--dry-run=')) throw new Error('--dry-run takes no value: write it on its own. Nothing was changed.');
    if (arg === '--machine' && !MACHINE_COMMANDS.has(parsed.command)) {
      const ownForm = /^workspace (?:read|write|exec)$/.test(parsed.command);
      throw new RunpaneError(
        'ERR_RUNPANE_INVALID_ARGUMENT',
        `runpane ${parsed.command} does not take --machine. Nothing was changed.`,
        parsed.command === 'browser signed-in' ? SIGN_IN_CHECK
          : parsed.command.startsWith('browser ') ? browserWorkspaceNext('<machine>') :
        `To use another computer, name it after workspace: runpane workspace <machine> ${ownForm ? parsed.command.slice('workspace '.length) : parsed.command}.`
          + (ownForm ? '' : ` A command that runs only on its own computer goes through exec: runpane workspace <machine> exec -- runpane ${parsed.command}.`),
      );
    }
    if (arg === '--yes' || arg === '-y') {
      parsed.yes = true;
      continue;
    }
    if (arg === '--verbose') {
      parsed.verbose = true;
      continue;
    }
    if (isAgentContextCommand && arg === '--json') {
      parsed.json = true;
      continue;
    }
    if (isAgentContextCommand && arg === '--command') {
      parsed.contextCommand = readValue(args, ++index, arg, literalValues);
      continue;
    }
    // Offline commands accept --pane-dir and ignore it, so one --pane-dir works for every command.
    if ((isAgentContextCommand || parsed.command === 'version') && arg === '--pane-dir') {
      parsed.paneDir = readValue(args, ++index, arg, literalValues);
      continue;
    }
    // Browser commands own their flags, whose values may start with "-" (`--dy -300`).
    if (parsed.command.startsWith('browser ') && (BROWSER_VALUE_FLAGS.has(arg) || BROWSER_BOOLEAN_FLAGS.has(arg))) {
      // Each browser command takes only the flags its usage line names.
      const usage = RUNPANE_CONTRACT.commands.find((command) => command.name === parsed.command)?.usage.join(' ') ?? '';
      if (!usage.split(/[^a-z-]+/).includes(arg)) throw new Error(`runpane ${parsed.command} does not take ${arg}. Run runpane help ${parsed.command} for its options.`);
      const request = (parsed.browserRequest ??= {});
      const field = BROWSER_BOOLEAN_FLAGS.get(arg);
      if (field) {
        request[field] = true;
        continue;
      }
      index += 1;
      if (index >= args.length || (!literalValues.has(index) && /^--[a-z]/.test(args[index]))) throw new Error(`${arg} requires a value.`);
      setBrowserFlag(request, arg, args[index]);
      continue;
    }
    // `lock acquire --wait <ms>` takes a value; on these commands `--wait` is a switch.
    if (isLocalCommand && arg === '--wait' && WAIT_FOR_RESULT_COMMANDS.has(parsed.command)) {
      parsed.waitForResult = true;
      continue;
    }
    const owners = FLAG_OWNERS.get(arg);
    if (isLocalCommand && owners && !owners.includes(parsed.command)) {
      throw new Error(`${arg} is only valid with runpane ${owners.join(' or runpane ')}.`);
    }
    // `todos update --check <n,...>` takes a value; on notify `--check` is a switch.
    if (parsed.command === 'notify' && arg === '--check') {
      parsed.notifyCheck = true;
      continue;
    }
    // `notify --took <id|Q-n> answer|question`: the word after the id says how the reply was taken.
    if (parsed.command === 'notify' && arg === '--took') {
      parsed.notifyTook = readValue(args, ++index, arg, literalValues);
      const word = args[index + 1];
      if (word !== undefined && !word.startsWith('-')) {
        setNotifyTookAs(parsed, word);
        index++;
      }
      continue;
    }
    if (isLocalCommand && LOCAL_BOOLEAN_FLAGS.has(arg)) {
      parseLocalBooleanFlag(arg, parsed);
      continue;
    }
    if (isLocalCommand && LOCAL_VALUE_FLAGS.has(arg)) {
      const value = readValue(args, ++index, arg, literalValues);
      parseLocalValueFlag(arg, value, parsed);
      continue;
    }
    if (arg === '--version') {
      parsed.paneVersion = readValue(args, ++index, arg, literalValues);
      continue;
    }
    if (arg === '--download-dir') {
      parsed.downloadDir = readValue(args, ++index, arg, literalValues);
      continue;
    }
    if (arg === '--pane-path') {
      parsed.panePath = readValue(args, ++index, arg, literalValues);
      continue;
    }
    if (arg === '--format') {
      const value = readValue(args, ++index, arg, literalValues);
      if (!FORMATS.has(value)) {
        throw new Error(`Invalid --format "${value}". Expected one of: ${[...FORMATS].join(', ')}`);
      }
      parsed.format = decodeBoundary(value, formatSchema);
      continue;
    }

    if (REMOTE_VALUE_FLAGS.has(arg)) {
      const value = readValue(args, ++index, arg, literalValues);
      if (arg === '--channel') {
        if (!CHANNELS.has(value)) {
          throw new Error(`Invalid --channel "${value}". Expected stable or nightly.`);
        }
        parsed.channel = decodeBoundary(value, channelSchema);
      }
      appendRemoteArg(parsed, arg, value);
      continue;
    }

    if (REMOTE_BOOLEAN_FLAGS.has(arg)) {
      appendRemoteArg(parsed, arg);
      continue;
    }

    if (parsed.command === 'install' && parsed.target === 'daemon') {
      index = appendUnknownRemoteArg(args, index, parsed, arg);
      continue;
    }

    throw new Error(`Unknown option for ${parsed.command}: ${arg.split('=', 1)[0]}`);
  }
}

export function matchCommand(args: string[]): { name: RunpaneCommand; tokens: string[] } | undefined {
  return COMMAND_MATCHERS.find((command) =>
    command.tokens.every((token, index) => args[index] === token)
  );
}

function matchCommandGroupHelp(args: string[]): string | undefined {
  if (args.length !== 2 || !['-h', '--help'].includes(args[1])) {
    return undefined;
  }
  return COMMAND_GROUP_HELP_TOPICS.has(args[0]) ? args[0] : undefined;
}

function createFlagSet(flags: readonly { name: string; aliases?: readonly string[] }[]): Set<string> {
  return new Set(flags.flatMap((flag) => [flag.name, ...(flag.aliases ?? [])]));
}

function parseLocalBooleanFlag(flag: string, parsed: ParsedArgs): void {
  if (flag === '--json') {
    parsed.json = true;
    return;
  }
  if (flag === '--wait-ready') {
    parsed.waitReady = true;
    return;
  }
  if (flag === '--no-focus') {
    parsed.noFocus = true;
    return;
  }
  if (flag === '--focus') {
    parsed.focus = true;
    return;
  }
  if (flag === '--split' || flag === '--tab') {
    if (parsed.placement && parsed.placement !== flag.slice(2)) {
      throw new Error('Use either --split or --tab, not both.');
    }
    parsed.placement = flag === '--split' ? 'split' : 'tab';
    return;
  }
  if (flag === '--pinned') {
    parsed.pinned = true;
    return;
  }
  if (flag === '--no-pinned') {
    parsed.noPinned = true;
    return;
  }
  if (flag === '--no-associate') {
    parsed.noAssociate = true;
    return;
  }
  if (flag === '--force') {
    parsed.force = true;
    return;
  }
  if (flag === '--remove-worktree') {
    parsed.removeWorktree = true;
    return;
  }
  if (flag === '--merged') {
    parsed.merged = true;
    return;
  }
  if (flag === '--closed') {
    parsed.closed = true;
    return;
  }
  if (flag === '--launch') {
    parsed.launch = true;
    return;
  }
  if (flag === '--interrupt') {
    parsed.interrupt = true;
    return;
  }
  if (flag === '--as-file-pointer') {
    parsed.asFilePointer = true;
    return;
  }
  if (flag === '--chat') {
    parsed.chat = true;
    return;
  }
  if (flag === '--full-access') {
    parsed.fullAccess = true;
    return;
  }
  if (flag === '--follow') {
    parsed.follow = true;
    return;
  }
  if (flag === '--until-event') {
    parsed.untilEvent = true;
    return;
  }
  if (flag === '--idle-backoff') {
    parsed.idleBackoff = true;
    return;
  }
  if (flag === '--ack-now') {
    parsed.ackNow = true;
    return;
  }
  if (flag === '--include-held-input') {
    parsed.includeHeldInput = true;
    return;
  }
  if (flag === '--agents-only') {
    parsed.agentsOnly = true;
    return;
  }
  if (flag === '--all-managed') {
    parsed.allManaged = true;
    return;
  }
  if (flag === '--all-stopped') {
    parsed.allStopped = true;
    return;
  }
  if (flag === '--include-shells') {
    parsed.includeShells = true;
    return;
  }
  if (flag === '--no-held-input') {
    parsed.noHeldInput = true;
    return;
  }
  if (flag === '--self-test') {
    parsed.selfTest = true;
    return;
  }
  if (flag === '--quiet' || flag === '--no-control-lines') {
    if (parsed.command !== 'watch') {
      throw new Error(`${flag} is only valid with runpane watch.`);
    }
    parsed.quiet = true;
    return;
  }
  if (flag === '--report') {
    parsed.report = true;
    return;
  }
  if (flag === '--hook') {
    parsed.hook = true;
    return;
  }
  if (flag === '--web') {
    parsed.web = true;
    return;
  }
  if (flag === '--fix') {
    if (parsed.command !== 'doctor') {
      throw new Error('--fix is only valid with runpane doctor.');
    }
    parsed.fix = true;
    return;
  }
  if (flag === '--read-only') {
    parsed.readOnly = true;
    return;
  }
  if (flag === '--template') {
    parsed.handoffTemplate = true;
    return;
  }
  if (flag === '--new-conversation') {
    parsed.newConversation = true;
    return;
  }
  if (flag === '--expect-report' || flag === '--no-expect-report') {
    const expectReport = flag === '--expect-report';
    if (parsed.expectReport === !expectReport) throw new Error('Pass either --expect-report or --no-expect-report, not both.');
    parsed.expectReport = expectReport;
    return;
  }
  if (flag === '--all') {
    parsed.all = true;
    return;
  }
  if (flag === '--background') {
    parsed.deviceBackground = true;
    return;
  }
  if (flag === '--idle') {
    parsed.deviceIdle = true;
    return;
  }
  if (flag === '--push') {
    parsed.handoffPush = true;
    return;
  }
  if (flag === '--note-only') {
    parsed.handoffNoteOnly = true;
    return;
  }
  if (flag === '--compact') {
    (parsed.groupFlags ??= {}).compact = true;
    return;
  }
  if (flag === '--no-start') {
    parsed.noStart = true;
    return;
  }
  if (flag === '--await-reply') {
    parsed.awaitReply = true;
    return;
  }
  if (flag === '--escalate') {
    parsed.escalate = true;
    return;
  }
  if (flag === '--remind-me') {
    parsed.remindMe = true;
    return;
  }
  if (flag === '--instructions') {
    (parsed.groupFlags ??= {}).instructions = true;
    return;
  }

  throw new Error(`Unknown option for ${parsed.command}: ${flag}`);
}

function parseLocalValueFlag(flag: string, value: string, parsed: ParsedArgs): void {
  if (flag === '--pane-dir') {
    parsed.paneDir = value;
    return;
  }
  if (flag === '--repo') {
    parsed.repo = value;
    return;
  }
  if (flag === '--pane') {
    if (parsed.command === 'watch') {
      (parsed.watchPaneIds ??= []).push(value);
    } else {
      parsed.paneId = value;
    }
    return;
  }
  if (flag === '--session') {
    parsed.sessionId = value;
    return;
  }
  if (flag === '--exclude-pane') {
    (parsed.watchExcludePaneIds ??= []).push(value);
    return;
  }
  if (flag === '--attach') {
    (parsed.attachments ??= []).push(...(parsed.command === 'todos create' ? jsonLines(value) : [value]));
    return;
  }
  if (flag === '--done-when') {
    (parsed.doneWhen ??= []).push(...jsonLines(value));
    return;
  }
  if (flag === '--parent') {
    if (parsed.command === 'panels create') parsed.agentFarmParent = value;
    else parsed.todoParent = value;
    return;
  }
  if (flag === '--check' || flag === '--uncheck') {
    const lines = parseDoneWhenLines(flag, value);
    if (flag === '--check') (parsed.todoCheck ??= []).push(...lines);
    else (parsed.todoUncheck ??= []).push(...lines);
    return;
  }
  if (flag === '--label') {
    parsed.label = value;
    return;
  }
  if (flag === '--no-attachments') {
    parsed.noAttachments = value;
    return;
  }
  if (flag === '--person-said') {
    parsed.personSaid = value;
    return;
  }
  if (flag === '--until') {
    parsed.snoozeUntil = value;
    return;
  }
  const groupFlag = GROUP_VALUE_FLAGS.get(flag);
  if (groupFlag) {
    (parsed.groupFlags ??= {})[groupFlag] = value;
    return;
  }
  if (flag === '--status' && parsed.command === 'todos list') {
    parsed.todoStatus = value;
    return;
  }
  if (flag === '--todo') {
    parsed.todo = value;
    return;
  }
  if (flag === '--panel') {
    parsed.panelId = value;
    return;
  }
  if (flag === '--path') {
    parsed.repoPath = value;
    return;
  }
  if (flag === '--cwd') {
    parsed.cwd = value;
    return;
  }
  if (flag === '--content') {
    parsed.writeContent = value;
    return;
  }
  if (flag === '--note-file') {
    parsed.handoffNoteFile = value;
    return;
  }
  if (flag === '--machine') {
    parsed.handoffMachine = value;
    return;
  }
  if (flag === '--mode' || flag === '--permission-mode') {
    if (parsed.chatMode !== undefined) throw new Error('Choose one permission mode with --mode or --permission-mode.');
    parsed.chatMode = value;
    return;
  }
  if (flag === '--model') {
    parsed.handoffModel = value;
    return;
  }
  if (flag === '--effort') {
    parsed.handoffEffort = value;
    return;
  }
  if (flag === '--url') {
    parsed.url = value;
    return;
  }
  if (flag === '--file') {
    if (parsed.command === 'secrets exec') (parsed.secretFiles ??= []).push(value);
    else parsed.file = value;
    return;
  }
  if (flag === '--name') {
    parsed.name = value;
    return;
  }
  if (flag === '--worktree-name') {
    parsed.worktreeName = value;
    return;
  }
  if (flag === '--branch') {
    parsed.branch = value;
    return;
  }
  if (flag === '--base-branch' || flag === '--base') {
    parsed.baseBranch = value;
    return;
  }
  if (flag === '--folder') {
    parsed.folder = value;
    return;
  }
  if (flag === '--resume') {
    parsed.resume = value;
    return;
  }
  if (flag === '--agent') {
    if (AGENTS.has(value)) {
      parsed.agent = decodeBoundary(value, agentSchema);
      return;
    }
    // A chat tab runs any agent the host can run; parseRunpaneArgs refuses it without --chat.
    if (!AGENT_ID_PATTERN.test(value)) throw invalidAgentError(value);
    parsed.chatAgent = value;
    return;
  }
  if (flag === '--tool-command') {
    parsed.toolCommand = value;
    return;
  }
  if (flag === '--profile') {
    parsed.switchProfile = value;
    return;
  }
  if (flag === '--variant') {
    parsed.switchVariant = value;
    return;
  }
  if (flag === '--expect-revision') {
    parsed.expectedRevision = parseNonNegativeIntegerFlag(flag, value);
    return;
  }
  if (flag === '--agent-farm') {
    parsed.agentFarm = value;
    return;
  }
  if (flag === '--arg') {
    const separator = value.indexOf('=');
    if (separator <= 0) throw new Error(`Invalid --arg "${value}". Expected key=value.`);
    (parsed.launchArgs ??= {})[value.slice(0, separator)] = value.slice(separator + 1);
    return;
  }
  if (flag === '--title') {
    parsed.title = value;
    return;
  }
  if (flag === '--initial-input' || flag === '--prompt') {
    parsed.initialInput = value;
    return;
  }
  if (flag === '--text') {
    parsed.panelInput = value;
    return;
  }
  if (flag === '--input-file') {
    parsed.panelInputFile = value;
    return;
  }
  if (flag === '--initial-input-file' || flag === '--prompt-file') {
    parsed.initialInputFile = value;
    return;
  }
  if (flag === '--from-json') {
    parsed.fromJson = value;
    return;
  }
  if (flag === '--build-script') {
    parsed.buildScript = value;
    return;
  }
  if (flag === '--run-script') {
    parsed.runScript = value;
    return;
  }
  if (flag === '--archive-script') {
    parsed.archiveScript = value;
    return;
  }
  if (flag === '--worktree-folder') {
    parsed.worktreeFolder = value;
    return;
  }
  if (flag === '--open-ide-command') {
    parsed.openIdeCommand = value;
    return;
  }
  if (flag === '--extra-directories') {
    parsed.extraDirectories = value;
    return;
  }
  if (flag === '--system-prompt') {
    parsed.systemPrompt = value;
    return;
  }
  if (flag === '--clear') {
    (parsed.clear ??= []).push(...splitList(value));
    return;
  }
  if (flag === '--env') {
    (parsed.envArgs ??= []).push(value);
    return;
  }
  if (flag === '--env-remove') {
    (parsed.envRemove ??= []).push(...splitList(value));
    return;
  }
  if (flag === '--site') {
    (parsed.secretSites ??= []).push(...splitList(value));
    return;
  }
  if (flag === '--only') {
    (parsed.only ??= []).push(...splitList(value));
    return;
  }
  if (flag === '--project') {
    parsed.project = value;
    return;
  }
  if (flag === '--platform') {
    parsed.devicePlatform = value;
    return;
  }
  if (flag === '--device') {
    parsed.deviceName = value;
    return;
  }
  if (flag === '--wait-ms') {
    const ms = Number(value);
    if (!Number.isInteger(ms) || ms < 0) throw new Error('--wait-ms must be a whole number of milliseconds.');
    parsed.deviceWaitMs = ms;
    return;
  }
  if (flag === '--reason') {
    parsed.reason = value;
    return;
  }
  if (flag === '--id') {
    parsed.leaseId = value;
    return;
  }
  if (flag === '--theme') {
    parsed.themeId = value;
    return;
  }
  if (flag === '--colors') {
    parsed.themeColors = value;
    return;
  }
  if (flag === '--css') {
    parsed.themeCss = value;
    return;
  }
  if (flag === '--corners') {
    parsed.themeCorners = value;
    return;
  }
  if (flag === '--kind') {
    parsed.kind = value;
    return;
  }
  if (flag === '--timeout-ms') {
    const timeoutMs = parsed.command === 'watch' ? parseWatchDuration(flag, value) : Number(value);
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || (timeoutMs === 0 && parsed.command !== 'watch')) {
      throw new Error('--timeout-ms must be a positive number (watch also accepts 0).');
    }
    parsed.timeoutMs = timeoutMs;
    return;
  }
  if (flag === '--ready-timeout-ms') {
    const readyTimeoutMs = Number(value);
    if (!Number.isFinite(readyTimeoutMs) || readyTimeoutMs <= 0) {
      throw new Error('--ready-timeout-ms must be a positive number.');
    }
    parsed.readyTimeoutMs = readyTimeoutMs;
    return;
  }
  if (flag === '--concurrency') {
    const concurrency = Number(value);
    if (!Number.isInteger(concurrency) || concurrency <= 0) {
      throw new Error('--concurrency must be a positive integer.');
    }
    parsed.concurrency = concurrency;
    return;
  }
  if (flag === '--limit') {
    const limit = Number(value);
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error('--limit must be a positive integer.');
    }
    parsed.limit = limit;
    return;
  }
  if (flag === '--for') {
    if (!['initialized', 'ready', 'idle', 'text', 'exit'].includes(value)) {
      throw new Error('--for must be one of: initialized, ready, idle, text, exit.');
    }
    parsed.waitCondition = value;
    return;
  }
  if (flag === '--contains') {
    parsed.contains = value;
    return;
  }
  if (flag === '--interval-ms') {
    const intervalMs = Number(value);
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      throw new Error('--interval-ms must be a positive number.');
    }
    parsed.intervalMs = intervalMs;
    return;
  }
  if (flag === '--source' && parsed.command === 'panels conversation') {
    if (!isConversationSource(value)) {
      throw new Error(`--source must be one of: ${CONVERSATION_SOURCES.join(', ')}.`);
    }
    parsed.conversationSource = decodeBoundary(value, conversationSourceSchema);
    return;
  }
  if (flag === '--source') {
    if (!['user', 'agent'].includes(value)) {
      throw new Error('--source must be one of: user, agent.');
    }
    parsed.source = value;
    return;
  }
  if (flag === '--strategy') {
    if (!['auto', 'codex-ctrl-enter', 'enter', 'tab'].includes(value)) {
      throw new Error('--strategy must be one of: auto, codex-ctrl-enter, enter, tab.');
    }
    parsed.composerStrategy = value;
    return;
  }
  if (flag === '--as') {
    parsed.watchAs = value;
    return;
  }
  if (flag === '--epoch') {
    if (!value.trim()) throw new Error('--epoch must not be empty.');
    parsed.watchEpoch = value;
    return;
  }
  if (flag === '--since') {
    const since = Number(value);
    if (!Number.isInteger(since) || since < 0) throw new Error('--since must be a non-negative integer.');
    parsed.watchSince = since;
    return;
  }
  if (flag === '--from') {
    if (value !== 'now' && value !== 'earliest') throw new Error('--from must be now or earliest.');
    parsed.watchFrom = value;
    return;
  }
  if (flag === '--kinds') {
    parsed.watchKinds = value.split(',').map(kind => kind.trim()).filter(Boolean);
    const unknown = parsed.watchKinds.filter(kind => !WATCH_KINDS.includes(kind));
    if (unknown.length > 0) {
      throw new RunpaneError(
        'ERR_RUNPANE_INVALID_ARGUMENT',
        `Unknown --kinds ${unknown.map(kind => `"${kind}"`).join(', ')}. Valid kinds: ${WATCH_KINDS.join(', ')}. Nothing was watched.`,
        'Run it again with valid kinds, separated by commas.',
      );
    }
    return;
  }
  if (flag === '--name-contains') {
    parsed.nameContains = value;
    return;
  }
  if (flag === '--format') {
    if (parsed.command === 'watch') {
      if (value !== 'lines' && value !== 'json') {
        throw new Error('--format for watch must be lines or json.');
      }
      parsed.watchFormat = value;
      return;
    }
    if (!FORMATS.has(value)) {
      throw new Error(`Invalid --format "${value}". Expected one of: ${[...FORMATS].join(', ')}`);
    }
    parsed.format = decodeBoundary(value, formatSchema);
    return;
  }
  if (flag === '--heartbeat') {
    parsed.heartbeatSeconds = parseWatchDuration(flag, value, 1000) / 1000;
    return;
  }
  if (flag === '--expire-after') {
    parsed.expireAfterMs = parseWatchDuration(flag, value);
    return;
  }
  if (flag === '--idle-after') {
    parsed.idleAfterMs = parseWatchDuration(flag, value);
    return;
  }
  if (flag === '--ready-settle') {
    parsed.settleMs = parseWatchDuration(flag, value);
    return;
  }
  if (flag === '--blocked-settle') {
    parsed.blockedSettleMs = parseWatchDuration(flag, value);
    return;
  }
  if (flag === '--min-interval') {
    parsed.minIntervalMs = parseWatchDuration(flag, value);
    return;
  }
  if (flag === '--body-file') {
    parsed.bodyFile = value;
    return;
  }
  if (flag === '--message') {
    parsed.message = value;
    return;
  }
  if (flag === '--query' || flag === '--search') {
    parsed.query = value;
    return;
  }
  if (flag === '--doc') {
    parsed.doc = value;
    return;
  }
  if (flag === '--url') {
    parsed.url = value;
    return;
  }
  if (flag === '--keys') {
    parsed.keys = value.split(',').map((key) => key.trim()).filter(Boolean);
    return;
  }
  if (flag === '--toolsets') {
    parsed.toolsets = value.split(',').map((name) => name.trim()).filter(Boolean);
    return;
  }
  if (flag === '--state') {
    if (!REPORT_STATES.some((state) => state === value)) {
      throw new Error(`--state must be one of: ${REPORT_STATES.join(', ')}.`);
    }
    parsed.reportState = decodeBoundary(value, reportStateSchema);
    return;
  }
  if (flag === '--pr') {
    const pr = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(pr) || pr <= 0) throw new Error('--pr must be a positive integer.');
    parsed.reportPr = pr;
    return;
  }
  if (flag === '--head') {
    if (!HEAD_PATTERN.test(value)) throw new Error('--head must be a commit SHA of 7 to 40 hex characters.');
    parsed.reportHead = value.toLowerCase();
    return;
  }
  if (flag === '--summary') {
    parsed.summary = value;
    return;
  }
  if (flag === '--summary-file') {
    parsed.summaryFile = value;
    return;
  }
  if (flag === '--question') {
    parsed.question = value;
    return;
  }
  if (flag === '--conversation') {
    if (!CONVERSATION_ID_PATTERN.test(value)) {
      throw new Error('--conversation must be a conversation id: up to 256 letters, digits, ".", "_", ":" or "-", starting with a letter or digit.');
    }
    parsed.conversationId = value;
    return;
  }
  if (flag === '--ttl') {
    parsed.lockTtlMs = parseLockTtl(value);
    return;
  }
  if (flag === '--timeout') {
    parsed.waitTimeoutMs = parseWatchDuration(flag, value);
    return;
  }
  if (flag === '--wait') {
    const waitMs = parseNonNegativeIntegerFlag(flag, value);
    if (waitMs > MAX_LOCK_DURATION_MS) throw new Error('--wait must be at most 86400000 (24h).');
    parsed.lockWaitMs = waitMs;
    return;
  }
  if (flag === '--note') {
    parsed.note = value;
    return;
  }
  if (flag === '--ui') {
    parsed.notifyUi = value;
    return;
  }
  if (flag === '--context') {
    parsed.notifyContext = value;
    return;
  }
  if (flag === '--choices') {
    parsed.notifyChoices = value;
    return;
  }
  if (flag === '--headline') {
    parsed.notifyHeadline = value;
    return;
  }
  if (flag === '--subhead') {
    parsed.notifySubhead = value;
    return;
  }
  if (flag === '--act-in') {
    parsed.reportActIn = value;
    return;
  }
  if (flag === '--keep') {
    parsed.reportKeep = value;
    return;
  }
  if (flag === '--detail') {
    parsed.notifyDetail = value;
    return;
  }
  if (flag === '--detail-label') {
    parsed.notifyDetailLabel = value;
    return;
  }
  if (flag === '--suggestions') {
    parsed.notifySuggestions = value;
    return;
  }
  if (flag === '--action') {
    parsed.notifyAction = value;
    return;
  }
  if (flag === '--links') {
    parsed.notifyLinks = value;
    return;
  }
  if (flag === '--relays') {
    parsed.notifyRelays = value;
    return;
  }
  if (flag === '--questions') {
    parsed.notifyQuestions = value;
    return;
  }
  if (flag === '--took-as') {
    setNotifyTookAs(parsed, value);
    return;
  }
  if (flag === '--close') {
    parsed.notifyClose = value;
    return;
  }
  if (flag === '--status') {
    parsed.notifyStatus = value;
    return;
  }
  if (flag === '--update') {
    parsed.notifyUpdate = value;
    return;
  }
  if (flag === '--asked') {
    parsed.notifyAsked = value;
    return;
  }
  if (flag === '--what-changed') {
    parsed.notifyWhatChanged = value;
    return;
  }
  if (flag === '--decision') {
    parsed.inboxDecision = value;
    return;
  }
  if (flag === '--cron') {
    parsed.cron = value;
    return;
  }

  throw new Error(`Unknown option for ${parsed.command}: ${flag}`);
}

function setNotifyTookAs(parsed: ParsedArgs, value: string): void {
  if (parsed.notifyTookAs !== undefined) throw new Error('Say answer or question once: after --took <id|Q-n>, or as --took-as.');
  parsed.notifyTookAs = value;
}

/** A JSON array of strings (what an MCP tool sends for a repeatable flag) as its items; any other text as itself. */
function jsonLines(value: string): string[] {
  if (!value.trimStart().startsWith('[')) return [value];
  try {
    return decodeBoundary(JSON.parse(value), boundary.array(boundary.string));
  } catch {
    return [value];
  }
}

/** `--check 1,3`: 1-based done-when line numbers. */
function parseDoneWhenLines(flag: string, value: string): number[] {
  const items = splitList(value);
  if (items.length === 0 || items.some((item) => !/^[0-9]+$/.test(item) || Number(item) < 1)) {
    throw new Error(`${flag} takes done-when line numbers from 1, such as 2 or 1,3.`);
  }
  return items.map(Number);
}

function splitList(value: string): string[] {
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

/** A lock TTL such as 90s, 30m, or 2h; a bare number is milliseconds. */
function parseLockTtl(value: string): number {
  const match = LOCK_DURATION_PATTERN.exec(value.trim());
  if (!match) throw new Error('--ttl must be a duration such as 90s, 30m, or 2h (a bare number is milliseconds).');
  const unit = match[2] === 'ms' || match[2] === 's' || match[2] === 'm' || match[2] === 'h' ? match[2] : 'ms';
  const ttlMs = Number(match[1]) * LOCK_DURATION_UNIT_MS[unit];
  if (ttlMs < 1_000 || ttlMs > MAX_LOCK_DURATION_MS) throw new Error('--ttl must be between 1s and 24h.');
  return ttlMs;
}

function parseNonNegativeIntegerFlag(flag: string, value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${flag} must be a non-negative integer.`);
  }
  return parsed;
}

/** True when any cadence flag that needs a named daemon cursor was given. */
export function hasCadenceValueFlag(parsed: ParsedArgs): boolean {
  return [parsed.settleMs, parsed.blockedSettleMs, parsed.minIntervalMs].some(value => value !== undefined);
}

const LOCAL_COMMANDS = new Set<string>(RUNPANE_CONTRACT.commands.filter(command => command.localControl).map(command => command.name));

function isRunpaneLocalCommand(command: RunpaneCommand): boolean {
  return LOCAL_COMMANDS.has(command);
}

function appendRemoteArg(parsed: ParsedArgs, flag: string, value?: string): void {
  if (parsed.command === 'install' && parsed.target === 'daemon') {
    parsed.remoteSetupArgs.push(flag);
    if (value !== undefined) {
      parsed.remoteSetupArgs.push(value);
    }
    return;
  }

  if (REMOTE_VALUE_FLAGS.has(flag) || REMOTE_BOOLEAN_FLAGS.has(flag)) {
    throw new Error(`${flag} is only valid with "runpane install daemon".`);
  }
}

function appendUnknownRemoteArg(args: string[], index: number, parsed: ParsedArgs, arg: string): number {
  parsed.remoteSetupArgs.push(arg);
  const next = args[index + 1];
  if (arg.startsWith('-') && next && !next.startsWith('-')) {
    parsed.remoteSetupArgs.push(next);
    return index + 1;
  }
  return index;
}

/**
 * Splits `--flag=value` for the value flags runpane parses itself. A value given this way is taken
 * literally, even when it starts with "-" (for example `--text=- [ ] item`).
 */
interface SplitArgs {
  args: string[];
  /** Indexes of values given as `--flag=value`, which are taken literally. */
  literalValues: Set<number>;
}

function splitInlineValues(rawArgs: string[]): SplitArgs {
  const args: string[] = [];
  const literalValues = new Set<number>();
  for (const arg of rawArgs) {
    const separator = arg.indexOf('=');
    const flag = separator === -1 ? '' : arg.slice(0, separator);
    if (INLINE_VALUE_FLAGS.has(flag)) {
      args.push(flag);
      literalValues.add(args.length);
      args.push(arg.slice(separator + 1));
    } else {
      args.push(arg);
    }
  }
  return { args, literalValues };
}

const REPO_SETTING_FLAGS = ['--build-script', '--run-script', '--archive-script', '--worktree-folder', '--open-ide-command', '--system-prompt', '--extra-directories'];

function readValue(args: string[], index: number, flag: string, literalValues: Set<number>): string {
  const value = args[index];
  if (literalValues.has(index)) return value;
  // --site "" clears the saved website.
  if (flag === '--site' && value === '') return value;
  // repos update settings take any text, and an empty value clears the setting.
  // A bare long flag (--json) means the value was left out; --flag=value passes one literally.
  const clearable = REPO_SETTING_FLAGS.includes(flag);
  if (clearable && value === '') return value;
  const freeText = (clearable && !/^--[a-z][a-z-]*$/.test(value ?? ''))
    || ['--text', '--content', '--prompt', '--initial-input', '--title', '--name', '--name-contains', '--reason', '--asked', '--what-changed', '--done-when', '--no-attachments', '--person-said'].includes(flag);
  if (!value || (!freeText && value.startsWith('-') && value !== '-')) {
    throw new Error(`${flag} requires a value.`);
  }
  return value;
}

/** The help for a topic, or the overview. With To-dos off (`todos: false`) it carries no to-do text, and a `todos` topic refuses. */
export function helpText(topic?: string, todos = true): string {
  if (!todos && topic !== undefined && isTodoCommand(topic)) throw todosDisabledError();
  const helpTopics = RUNPANE_CONTRACT.help.npm;
  const topicLines = topic
    ? Object.entries(helpTopics).find(([key]) => key === topic)?.[1]
    : undefined;
  const lines = [...(topicLines ?? helpTopics.default), ...helpNotes(topic)];
  if (topic === 'report' || topic === 'reply') {
    lines.push('', 'If your runpane report answers a pending message from your orchestrator, reply with one line.',
      'Use its message id, for example `runpane reply M-12 "Done; see my report."`');
  }
  return (todos ? lines : withoutTodoLines(lines)).join('\n');
}

/** The command's agent notes, for a command whose help carries them (the notify tool description's rules). */
function helpNotes(topic?: string): string[] {
  const command = Object.values(RUNPANE_CONTRACT.agentContext.commands).find((candidate) => candidate.name === topic);
  if (!command || !('helpIncludesNotes' in command) || !command.helpIncludesNotes) return [];
  return ['', 'Notes:', ...command.notes.map((note) => `  ${note}`)];
}
