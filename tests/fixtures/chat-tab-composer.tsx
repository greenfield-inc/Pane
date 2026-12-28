import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import ChatTabPanel from '../../frontend/src/components/chatTab/ChatTabPanel';
import { copyConversation } from '../../frontend/src/components/chatTab/copyConversation';
import { CreateOrchestrationSessionDialog, type SessionCreateRequest } from '../../frontend/src/components/CreateOrchestrationSessionDialog';
import { useAllMachinesStore } from '../../frontend/src/stores/allMachinesStore';
import type { OrchestrationSessionSummary } from '../../shared/types/orchestrationSession';
import { LinkPopoverHost } from '../../frontend/src/components/links/LinkPopover';
import { RealDictation } from './real-dictation';
import { useDictationStore } from '../../frontend/src/stores/dictationStore';
import type { AgentChatConfigOption, AgentChatMessage } from '../../shared/types/agentChat';
import { SessionApprovalCards } from '../../frontend/src/components/approvals/SessionApprovalCards';
import { useNotifyStore } from '../../frontend/src/stores/notifyStore';
import { setHostAccess } from '../../frontend/src/stores/readOnlyHostStore';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyItem } from '../../shared/types/notify';
import type { ChatTabAnswer, ChatTabClient, ChatTabConversation, ChatTabEvent, ChatTabFile, ChatTabSend, ChatTabSwitchBanner, ChatTabView } from '../../shared/types/chatTab';
import { answerLine, wordsLine } from '../../shared/notifyTabLines';
import '../../frontend/src/index.css';

// A chat tab's composer in a column of a chosen width (?width=360), with Claude's settings.
// ?labels=default uses the "Default (recommended)" model (D-120); ?labels=long a very long one.
// ?labels=codex names the settings as Codex does; ?labels=claude has Claude's five.
const params = new URLSearchParams(location.search);
const theme = params.get('theme') === 'dark' ? ['dark', 'dusk', 'dusk-oled'] : ['light', 'folio'];
document.documentElement.classList.add(...theme);
document.documentElement.style.colorScheme = theme[0];
const labels = params.get('labels');
const longLabels = labels === 'default';
const option = (value: string, name: string) => ({ value, name });
const controls: AgentChatConfigOption[] = [
  { id: 'mode', name: 'Mode', category: 'mode', currentValue: params.get('mode') ?? 'bypassPermissions', options: [option('default', 'Default'), option('acceptEdits', 'Accept edits'), option('plan', 'Plan mode'), option('bypassPermissions', 'Bypass permissions'), option('agent-full-access', 'Full access')] },
  { id: 'model', name: 'Model', category: 'model', currentValue: longLabels ? 'default' : labels === 'long' ? 'long' : 'opus', options: [option('default', 'Default (recommended)'), option('opus', 'Opus 5.5'), option('sonnet', 'Sonnet 5.5'), option('long', 'Claude Opus 5.5 with the extended one-million-token context window')] },
  { id: 'effort', name: labels === 'codex' ? 'Reasoning effort' : 'Effort', category: 'thought_level', currentValue: longLabels ? 'default' : 'medium', options: [option('default', 'Default'), option('low', 'Low'), option('medium', 'Medium'), option('high', 'High')] },
  { id: 'fast_mode', name: 'Fast mode', category: 'model_config', currentValue: 'off', options: [option('on', 'On'), option('off', 'Off')] },
  ...(labels === 'codex' ? [{ id: 'collaboration_mode', name: 'Collaboration mode', category: 'collaboration_mode', currentValue: 'default', options: [option('default', 'Default'), option('plan', 'Plan')] }] : []),
  ...(labels === 'claude' ? [
    { id: 'ultracode', name: 'Ultracode', category: 'model_config', currentValue: 'off', options: [option('on', 'On'), option('off', 'Off')] },
    { id: 'agent', name: 'Agent', category: 'model_config', currentValue: 'default', options: [option('default', 'Default'), option('explorer', 'explorer')] },
  ] : []),
];
const view: ChatTabView = {
  panelId: 'composer', agent: 'claude', generation: 1, status: params.has('working') ? 'working' : 'idle', canAttachImages: true, commands: [], permissions: [], questions: [], queue: [], messageCount: 1, controls,
  // ?conversation=1: a turn with steps and a code block, for copying (D-140).
  transcript: { panelId: 'composer', generation: 1, revision: 0, start: 0, messages: params.has('conversation') ? [
    { id: 'user:1', role: 'user', parts: [{ type: 'text', text: 'Why does pnpm test fail?' }] },
    { id: 'a1', role: 'assistant', parts: [
      { type: 'tool', id: 't1', title: 'Read package.json', kind: 'read', status: 'completed', locations: [{ path: '/repo/package.json' }] },
      { type: 'tool', id: 't2', title: 'pnpm test', kind: 'execute', status: 'failed', input: { command: 'pnpm test' }, terminal: 'FAIL src/a.test.ts\n' },
      { type: 'text', text: 'The `a.test.ts` suite imports a file that moved. Change the import:\n\n```ts\nimport { a } from "./lib/a";\n```' },
    ] },
    { id: 'user:2', role: 'user', parts: [{ type: 'text', text: 'Thanks, fix it please.' }] },
    { id: 'a2', role: 'assistant', parts: [{ type: 'text', text: `Done: the import now points at \`./lib/a\`, and the suite passes.${params.has('links') ? ' I opened [pull request #1272](https://github.com/greenfield-inc/Pane/pull/1272).' : ''}` }] },
  ] : [
    { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Nothing is waiting on you right now.' }] },
  ] },
};
// ?pending=1: the latest message is yours and the agent's reply has not started (with ?working, only the Working row shows).
if (params.has('pending') && params.has('conversation')) view.transcript!.messages.pop();
// ?long=1: enough turns to scroll, for what shows above the composer at the bottom.
if (params.has('long')) {
  const messages = view.transcript!.messages;
  view.transcript!.messages = [...Array.from({ length: 4 }, (_, round) => messages.map(message => ({ ...message, id: `${message.id}:${round}` }))).flat(), ...messages];
}
// ?turns=N: a long conversation of N turns (a request, then a markdown reply naming "Reply n", every fifth after reading a file); ?window=M
// mounts only its newest M messages, the rest paged in with Earlier messages (chat-tab:history).
const turnCount = Number(params.get('turns') ?? 0);
const everyMessage: AgentChatMessage[] = Array.from({ length: turnCount }, (_, turn) => [
  { id: `user:t${turn}`, role: 'user' as const, parts: [{ type: 'text' as const, text: `Request ${turn}: look at module ${turn % 7}.` }] },
  { id: `a:t${turn}`, role: 'assistant' as const, parts: [...(turn % 5 === 0 ? [{ type: 'tool' as const, id: `tool:t${turn}`, title: `Read src/module${turn}.ts`, kind: 'read' as const, status: 'completed' as const, locations: [{ path: `/repo/src/module${turn}.ts` }] }] : []), { type: 'text' as const, text: `Reply ${turn}: the **module** is fine.\n\n- one\n- two\n\n\`\`\`ts\nconst value${turn} = ${turn};\n\`\`\`\n\n${turn % 3 === 0 ? 'A longer paragraph that wraps across a couple of lines in a narrow column, so turns differ in height. '.repeat(3) : 'Short.'}` }] },
]).flat();
if (turnCount) {
  const windowSize = Number(params.get('window') ?? everyMessage.length);
  view.transcript = { panelId: 'composer', generation: 1, revision: 0, start: everyMessage.length - windowSize, messages: everyMessage.slice(-windowSize) };
  view.messageCount = everyMessage.length;
}
// ?pictures=N: your latest message carries N pictures, wide, tall and square in turn, each numbered; ?text=0 sends them with no words.
const pictureCount = Number(params.get('pictures') ?? 0);
if (pictureCount) {
  const pictures = Array.from({ length: pictureCount }, (_, index) => {
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [[1600, 900], [900, 1950], [1000, 1000]][index % 3];
    const draw = canvas.getContext('2d')!;
    draw.fillStyle = `hsl(${index * 67 % 360} 45% 55%)`;
    draw.fillRect(0, 0, canvas.width, canvas.height);
    draw.fillStyle = 'white';
    draw.font = '600 400px "Geist Mono", monospace';
    draw.textAlign = 'center';
    draw.textBaseline = 'middle';
    draw.fillText(String(index + 1), canvas.width / 2, canvas.height / 2);
    return { type: 'content' as const, content: { type: 'image', mimeType: 'image/png', data: canvas.toDataURL('image/png').split(',')[1] } };
  });
  view.transcript!.messages.push({ id: 'user:pictures', role: 'user', parts: [...(params.get('text') === '0' ? [] : [{ type: 'text' as const, text: 'Here is how the settings screen looks today on each size. Can you line up the spacing?' }]), ...pictures] });
}
// ?times=1: each agent turn ends with Pane's turn marker, a few minutes apart, so turns show their finish time (T-138).
if (params.has('times')) {
  const assistants = view.transcript!.messages.filter(message => message.role === 'assistant');
  const at = (index: number) => new Date(Date.now() - (assistants.length - index) * 7 * 60_000);
  view.transcript!.messages = view.transcript!.messages.map(message => {
    const index = assistants.indexOf(message);
    if (index < 0) return message;
    const end = at(index);
    return { ...message, parts: [...message.parts, { type: 'content', content: { type: 'pane_turn', stopReason: 'end_turn', startedAt: new Date(end.getTime() - 60_000).toISOString(), endedAt: end.toISOString() } }] };
  });
}
// ?permission=1: an approval docked above the composer.
if (params.has('permission')) {
  view.permissions = [{ id: 'perm', generation: 1, title: 'Run pnpm test', toolCall: { kind: 'execute', title: 'pnpm test', rawInput: { command: 'pnpm test' } }, options: [option('allow', 'Allow once'), option('always', 'Always allow'), option('reject', 'Reject')].map(({ value, name }) => ({ optionId: value, name, kind: value === 'reject' ? 'reject_once' : value === 'always' ? 'allow_always' : 'allow_once' })) }];
  view.status = 'blocked';
}
// ?banner=most-recent|none|known-empty|list-failed: what Switch to chat did (D-282); ✕ closes it.
const bannerParam = params.get('banner');
const banner: ChatTabSwitchBanner | undefined = bannerParam === 'most-recent' || bannerParam === 'none' || bannerParam === 'known-empty' ? { kind: bannerParam }
  : bannerParam === 'list-failed' ? { kind: 'list-failed', reason: 'Codex is signed out' } : undefined;
if (banner) view.banner = banner;
// The folder's conversations for the picker (/resume, Pick another); ?conversations=none lists none, ?busy=1 refuses a pick mid-turn.
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const conversations: ChatTabConversation[] = params.get('conversations') === 'none' ? [] : [
  { sessionId: 'c-1', title: 'Orchestrate Pane UI/UX improvements', updatedAt: minutesAgo(2), current: true },
  { sessionId: 'c-2', title: 'Plan the approvals inbox', updatedAt: minutesAgo(60 * 24 + 30) },
  { sessionId: 'c-3', title: 'Session orchestrator', updatedAt: minutesAgo(60 * 24 * 5) },
  { sessionId: 'c-4', title: 'Review PR #1274', updatedAt: minutesAgo(12), openIn: { panelId: 'p-review', title: 'Review' } },
];
declare global { interface Window { qaResumed: string[]; qaDismissed: number } }
window.qaResumed = [];
window.qaDismissed = 0;
const stateListeners = new Set<(next: ChatTabView) => void>();
const eventListeners = new Set<(event: ChatTabEvent) => void>();
// A live prediction can arrive separately from the end of a turn.
declare global { interface Window { qaPrediction: (status: ChatTabView['status'], text?: string) => void } }
window.qaPrediction = (status, text) => {
  view.status = status;
  view.promptSuggestion = text;
  stateListeners.forEach(listener => listener(structuredClone(view)));
};
// window.qaStream(text): the agent writes `text` at the end of the conversation, as a new reply or onto the one it is writing.
declare global { interface Window { qaStream: (text: string, fresh?: boolean) => void } }
let revision = 0;
window.qaStream = (text, fresh = false) => {
  const transcript = view.transcript!;
  if (fresh) {
    const id = `stream:${revision}`;
    everyMessage.push({ id, role: 'assistant', parts: [] });
  }
  const message = everyMessage.at(-1)!;
  message.parts = [{ type: 'text', text: (message.parts[0]?.type === 'text' ? message.parts[0].text : '') + text }];
  transcript.messages = everyMessage.slice(transcript.start);
  revision += 1;
  transcript.revision = revision;
  const event: ChatTabEvent = { panelId: 'composer', generation: 1, revision, index: everyMessage.length - 1, change: { type: 'append', id: message.id, role: 'assistant', part: { type: 'text', text } } };
  eventListeners.forEach(listener => listener(event));
};
// ?queue=2: messages waiting behind a running turn (D-211); ?cleared=1: the conversation started fresh with /clear.
const queued = Number(params.get('queue') ?? 0);
view.queue = Array.from({ length: queued }, (_, index) => ({ operationId: `q${index + 1}`, text: ['Also run the linter before you push', 'Then open a draft PR'][index] ?? `Queued ${index + 1}`, queuedAt: '2026-11-08T10:00:00.000Z', stored: true }));
// ?questions=2: Claude's AskUserQuestion with two questions, taken one at a time (D-230); ?questions=1 asks one.
const asked = Number(params.get('questions') ?? 0);
// ?questions=text: a form with no choices, a project name then a retention period (review F-4).
if (params.get('questions') === 'text') {
  view.questions = [{ id: 'q', generation: 1, message: 'Set up the project', schema: { type: 'object', required: ['name', 'days'], properties: { name: { type: 'string', title: 'Project name' }, days: { type: 'integer', title: 'Keep logs for (days)' } } } }];
  view.status = 'blocked';
}
if (asked) {
  const first = {
    question_0: { type: 'string', title: '#1491 P1', description: 'Workspaces P1 is validated. Start the agent review? (Nothing merges.)', oneOf: [{ const: 'Ready', title: 'Ready: start agent review (Recommended)', description: 'A reviewer posts findings on #1491.' }, { const: 'Wait', title: 'Wait for plan v9' }, { const: 'Changes', title: 'I have changes first' }] },
    question_0_custom: { type: 'string', title: 'Other', description: 'Type your own answer, or add a note to the option you chose above (optional).' },
  };
  const second = {
    question_1: { type: 'string', title: 'Versioning', description: "Take the planner's four revised recommendations?", oneOf: [{ const: 'All', title: 'Take all four (Recommended)' }, { const: 'Some', title: 'Change some' }] },
    question_1_custom: { type: 'string', title: 'Other', description: 'Type your own answer, or add a note to the option you chose above (optional).' },
  };
  const properties = asked > 1 ? { ...first, ...second } : first;
  view.questions = [{ id: 'q', generation: 1, message: asked > 1 ? 'Please answer the following questions.' : '#1491 P1', schema: { type: 'object', properties } }];
  view.status = 'blocked';
}
// ?status=1: what the status bar reads (D-222): context used, background tasks and the Pane's PR; ?ctx=low nears the limit.
if (params.has('status')) {
  view.context = { used: params.get('ctx') === 'low' ? 172_000 : 118_000, size: 200_000 };
  const started = new Date(Date.now() - 95_000).toISOString();
  view.tasks = [{ id: 't1', kind: 'bash', title: 'pnpm --filter frontend test --watch', startedAt: started }, { id: 't2', kind: 'subagent', title: 'Explore: find the queue code', startedAt: started, canStop: false }];
}
// ?agents=3: a Session orchestrator's chat with 3 workers working, plus one waiting and one idle, which don't count (D-276).
const agentCount = Number(params.get('agents') ?? 0);
const workingNames = ['csv-export', 'switch-to-chat', 'onboarding-copy', 'docs-pass'];
const workers = params.has('agents') ? [
  ...workingNames.slice(0, agentCount).map((name, index) => ({ paneId: `p${index + 1}`, name, state: 'running' as const, label: 'Running', working: [{ panelId: `t${index + 1}`, title: index === 1 ? 'Codex' : 'Claude Code' }] })),
  { paneId: 'pw', name: 'approvals-global', state: 'waiting' as const, label: 'Waiting' },
  { paneId: 'pi', name: 'release-notes', state: 'idle' as const, label: 'Idle' },
] : undefined;
const actions = { onOpenFile: async (path: string) => { window.qaCalls.push(`file:${path}`); return !path.includes('gone'); }, onOpenWorker: (paneId: string, panelId?: string) => { window.qaCalls.push(`open:${paneId}:${panelId ?? ''}`); } };
const pr = params.has('status') ? { number: 1272, url: 'https://github.com/greenfield-inc/Pane/pull/1272', state: 'OPEN' } : undefined;
if (params.has('cleared')) view.clearedAt = '2026-11-08T14:04:00.000Z';
// ?files=1 copies dropped files "to the host" (D-139); what was copied and sent is kept for the test.
declare global { interface Window { qaCopied: string[]; qaSent: ChatTabSend[]; qaCalls: string[]; qaAnswers: ChatTabAnswer[]; qaReleaseCopies?: () => void; qaReleaseSend?: () => void } }
window.qaCopied = [];
window.qaSent = [];
window.qaCalls = [];
window.qaAnswers = [];
const holdCopies = params.has('holdCopies');
let release: Promise<void> = Promise.resolve();
if (holdCopies) release = new Promise(resolve => { window.qaReleaseCopies = resolve; });
const saveFile = params.get('files') === '1' ? async ({ name }: File) => {
  await release;
  if (name.startsWith('fail')) throw new Error('the host is offline');
  window.qaCopied.push(name);
  return `/repo/.pane/files/${name}`;
} : undefined;
// ?mentions=all|files: what the composer can mention; an older host sends none. ?files=fail|hang: the host's file search.
const mentions = params.get('mentions');
if (mentions) view.mentions = mentions === 'all' ? { files: true, skills: true } : { files: true };
if (params.has('skills')) view.commands = [
  { name: 'simplify', description: 'Review the changed code for reuse and cleanups', skill: true },
  { name: 'ui-options', description: 'Build three real design options for a screen', skill: true },
  { name: 'rewrite-simply', description: 'Rewrite or audit human-facing prose for clarity', skill: true },
  { name: 'compact', description: 'Summarize the conversation so far' },
  { name: 'review', description: 'Review a pull request' },
];
const file = (path: string): ChatTabFile => ({ path, isDirectory: false });
const folder = (path: string): ChatTabFile => ({ path, isDirectory: true });
const changed = (path: string): ChatTabFile => ({ path, isDirectory: false, changed: true });
const FILES: ChatTabFile[] = [file('frontend/src/components/chatTab/ChatComposerControls.tsx'), file('native/src/features/chatTab/ChatTabComposer.tsx'), file('native/src/features/chatTab/chatComposer.ts'), file('shared/chatComposerControls.ts'), folder('native/src/features/composer'), file('frontend/src/components/chatTab/composerControls.test.ts'), file('tests/chat-composer-layout.spec.ts'), file('docs/my notes.md')];
const EMPTY_FILES: ChatTabFile[] = params.get('placeholder') === 'session' ? [folder('plans'), folder('reports'), file('decisions.md'), file('AGENTS.md')]
  : [changed('frontend/src/components/chatTab/ChatTabPanel.tsx'), changed('frontend/src/components/chatTab/chatTab.css'), folder('docs'), folder('frontend'), folder('main'), folder('native'), file('README.md')];
declare global { interface Window { qaQueries: string[] } }
window.qaQueries = [];
// ?sent=<text>: a message already sent, with the ID ?sentId= when it matters who sent it.
// ?send=slow: the host's answer waits for window.qaReleaseSend(). ?send=lost: the connection drops, so the send and its receipt check both fail.
// Taking a message off the queue waits, or fails, in the same way.
const sendParam = params.get('send');
const sentText = params.get('sent');
if (sentText) view.transcript!.messages.push({ id: params.get('sentId') ?? 'user:sent', role: 'user', parts: [{ type: 'text', text: sentText }] });
declare global { interface Window { qaHoldGet: () => void; qaReleaseGet: () => void } }
let getGate: Promise<void> | undefined;
let releaseGet: (() => void) | undefined;
window.qaHoldGet = () => { getGate = new Promise<void>(resolve => { releaseGet = resolve; }); };
window.qaReleaseGet = () => {
  const release = releaseGet;
  releaseGet = undefined;
  getGate = undefined;
  release?.();
};
const client: ChatTabClient = {
  get: async () => {
    const gate = getGate;
    if (gate) await gate;
    return structuredClone(view);
  }, history: async (_panel, before, limit) => structuredClone(everyMessage.slice(Math.max(0, before - limit), before)), send: async (_panel, request) => {
    window.qaSent.push(request);
    if (sendParam === 'slow') await new Promise<void>(resolve => { window.qaReleaseSend = resolve; });
    if (sendParam === 'lost') throw new Error('The connection to the host dropped.');
    return { operationId: request.operationId, state: 'accepted' };
  },
  receipt: async () => { if (sendParam === 'lost') throw new Error('The connection to the host dropped.'); return undefined; },
  unqueue: async (_panel, id) => {
    window.qaCalls.push(`unqueue:${id}`);
    if (sendParam === 'slow') await new Promise<void>(resolve => { window.qaReleaseSend = resolve; });
    if (sendParam === 'lost') throw new Error('The connection to the host dropped.');
  }, sendNow: async (_panel, id) => { window.qaCalls.push(`sendNow:${id}`); },
  editQueued: async (_panel, id, text) => { window.qaCalls.push(`edit:${id}:${text}`); }, clear: async () => { window.qaCalls.push('clear'); }, stopTask: async (_panel, id) => { window.qaCalls.push(`stopTask:${id}`); }, cancel: async () => {}, permission: async () => {}, answer: async (_panel, _id, response) => { window.qaAnswers.push(response); }, restart: async () => {}, signIn: async () => ({ panelId: 'composer' }),
  configure: async (_panel, id, value) => { window.qaCalls.push(`configure:${id}:${value}`); }, onEvent: callback => { eventListeners.add(callback); return () => eventListeners.delete(callback); },
  onState: callback => { stateListeners.add(callback); return () => stateListeners.delete(callback); },
  files: async (_panel, query) => {
    window.qaQueries.push(query);
    if (params.get('files') === 'fail') throw new Error('git failed');
    if (params.get('files') === 'hang') return new Promise(() => {});
    if (!query) return structuredClone(EMPTY_FILES);
    return structuredClone(FILES.filter(file => file.path.toLowerCase().includes(query.toLowerCase())));
  },
  conversations: async () => structuredClone(conversations),
  resume: async (_panel, sessionId) => {
    if (params.has('busy')) throw new Error("Error invoking remote method 'daemon:invoke': Error [CHAT_RESUME_BUSY]: Claude is in the middle of a turn, so the chat stayed on this conversation. Next: Stop the turn or wait for it to finish, then pick again.");
    window.qaResumed.push(sessionId);
    delete view.banner;
    stateListeners.forEach(listener => listener(structuredClone(view)));
  },
  dismissBanner: async () => { window.qaDismissed++; delete view.banner; stateListeners.forEach(listener => listener(structuredClone(view))); },
};
const width = Number(params.get('width') ?? 360);
// ?links=1: the chat belongs to Pane pane-1, so its links open there (LinkPopover); what opened is kept for the test.
const rendering = params.has('links') ? { paneId: 'pane-1' } : undefined;
declare global { interface Window { qaOpened: string[] } }
window.qaOpened = [];
if (params.has('links')) {
  Object.assign(window, { electronAPI: {
    invoke: async (channel: string, request: { paneId: string; url: string }) => { window.qaOpened.push(`${channel} ${request.paneId} ${request.url}`); },
    openExternal: async (url: string) => { window.qaOpened.push(`external ${url}`); return { success: true }; },
  } });
}
// ?approval=ready|reading|late|taken: a Session chat's dock with an approval and the status line
// above it: "Updated · ready again" (info), your reply with the agent (muted), for 20 minutes
// (warning), or taken as your answer (success; the card itself is gone).
const approvalKind = params.get('approval');
const REPLY_STATES = { reading: 'reading', late: 'reading', taken: 'answer' } as const;
const replyState = Object.entries(REPLY_STATES).find(([kind]) => kind === approvalKind)?.[1];
let approval: NotifyItem | undefined;
if (approvalKind) {
  approval = {
    id: 'ready', ui: 'options', title: 'Sprint 3 tracker: move 3 overdue security fixes to Mon 11/30?',
    context: 'Due Tue 11/24 and untouched since 11/22. Yes changes only the due dates, no code.',
    questions: [{ title: 'Move them?', choices: [{ label: 'Yes' }, { label: 'No' }] }],
    source: { name: 'orchestrator', agent: 'Claude', paneId: 'sp', panelId: 'o1', session: { id: 's1', name: 'Sprint Planner', paneId: 'sp', orchestrator: true } },
    state: approvalKind === 'taken' ? 'answered' : 'waiting', createdAt: Date.now() - 2 * 86_400_000, originKind: 'orchestrator', version: 2,
    links: [{ label: 'Tracker', url: 'https://example.com/tracker' }, { label: 'Plan', url: 'https://example.com/plan' }],
  };
  if (approvalKind === 'ready') approval.readyAgain = Date.now() - 60_000;
  if (replyState) approval.reply = { id: 'r1', text: 'Yes, move them', at: Date.now() - (approvalKind === 'late' ? 20 : 1) * 60_000, state: replyState, reader: { kind: 'orchestrator', name: 'the Sprint Planner orchestrator' } };
}
if (approval) {
  useNotifyStore.setState({ snapshot: {
    settings: DEFAULT_NOTIFY_SETTINGS, items: [approval], queue: [approval.id], hidden: [], strip: null, stripSurface: null, pausedUntil: null,
    shortcutRegistered: true, showOutsideSupported: true, firstRun: false, instructionFiles: [], cardsOn: { kind: 'any' }, thisMachine: null,
  } });
}
// ?commented=1: your comment on an approval, with its files, as Pane typed it into this chat. ?commented=answer: your answer.
if (params.has('commented')) {
  const files = '/home/mara/.pane/files/pane-1_1766850000000_ab12cd';
  const said = { id: 't1', at: Date.now(), state: 'delivered' as const, text: ['Like these two.', `${files}/one.png`, `${files}/brief.pdf`, `${files}/two.png`].join('\n') };
  const card: NotifyItem = { id: 'look', ui: 'approve', title: 'Which header?', source: { name: 'orchestrator', agent: 'Claude', panelId: 'composer' }, state: 'waiting', createdAt: Date.now(), takesComments: true, talk: [said] };
  const answers = params.get('commented') === 'answer';
  if (answers) Object.assign(card, { state: 'answered', talk: undefined, answerSummary: `Approved — "${said.text}"`, answeredBy: { by: 'you' } });
  view.transcript!.messages.push({ id: 'user:pane:said', role: 'user', parts: [{ type: 'text', text: (answers ? answerLine(card) : wordsLine(card, said)).replace(/\p{Cc}+/gu, ' ') }] });
  useNotifyStore.setState({ snapshot: {
    settings: DEFAULT_NOTIFY_SETTINGS, items: [card], queue: [card.id], hidden: [], strip: null, stripSurface: null, pausedUntil: null,
    shortcutRegistered: true, showOutsideSupported: true, firstRun: false, instructionFiles: [], cardsOn: { kind: 'any' }, thisMachine: null,
  } });
  Object.assign(window, { electronAPI: { machines: { read: async (machineId: string, _channel: string, [, path]: string[]) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: path.endsWith('one.png') ? 101 : 102, height: 60 });
    const drawing = canvas.getContext('2d')!;
    drawing.fillStyle = path.endsWith('one.png') ? 'steelblue' : 'seagreen';
    drawing.fillRect(0, 0, 102, 60);
    return { machineId, data: { kind: 'image', dataUrl: canvas.toDataURL('image/png') } };
  } } } });
}
// ?approvals=3: that many approvals, which the test then changes as the host would.
const askedCount = Number(params.get('approvals') ?? 0);
if (askedCount > 0) {
  const items = ['Q-20: Which gift card page do we build first?', 'Q-21: Merge #824, the one-page checkout?', 'Q-19: Ask for a phone number at checkout?'].slice(0, askedCount).map((title, at): NotifyItem => ({
    id: title.slice(0, 4), ui: 'options', title, context: 'Both are drawn and priced.', choices: [{ label: 'Grid, two across', recommended: true }, { label: 'One big card' }], takesComments: true,
    source: { name: 'orchestrator', agent: 'Claude', paneId: 'sp', panelId: 'o1', session: { id: 's1', name: 'Checkout redesign', paneId: 'sp', orchestrator: true } },
    state: 'waiting', createdAt: Date.now() - (at + 1) * 600_000, originKind: 'orchestrator',
  }));
  useNotifyStore.setState({ snapshot: {
    settings: DEFAULT_NOTIFY_SETTINGS, items, queue: items.map(item => item.id), hidden: [], strip: null, stripSurface: null, pausedUntil: null,
    shortcutRegistered: true, showOutsideSupported: true, firstRun: false, instructionFiles: [], cardsOn: { kind: 'any' }, thisMachine: null,
  } });
  Object.assign(window, { qaApproval: (id: string, next: Partial<NotifyItem>) => {
    const now = useNotifyStore.getState().snapshot!;
    useNotifyStore.setState({ snapshot: { ...now, items: now.items.map(item => (item.id === id ? { ...item, ...next } : item)) } });
  } });
}
const dock = approval || askedCount > 0 ? <SessionApprovalCards sessionId="s1" chatPanelId="composer" /> : undefined;
// ?dictation=<state>: the composer's mic as the desktop draws it, in one state of a recording; window.qaDictation(state)
// moves it to another. A press on the mic, or Esc while listening, is kept in qaCalls as "dictate:<panel>".
type DictationState = Partial<ReturnType<typeof useDictationStore.getState>>;
const HEARD = { heard: 'run the tests again and show me', hearing: 'only the failures' };
const IDLE: DictationState = {};
const DICTATION = new Map<string, DictationState>([
  ['key', {}],
  ['no-key', { host: { availableModes: [], defaultMode: 'streaming' } }],
  ['loading', { host: null }],
  ['starting', { phase: 'starting', panelId: 'composer' }],
  ['listening', { phase: 'listening', panelId: 'composer', ...HEARD }],
  ['finishing', { phase: 'transcribing', panelId: 'composer', ...HEARD }],
  ['elsewhere', { phase: 'listening', panelId: 'another-tab' }],
  ['error', { problem: { text: 'The voice connection dropped. Kept what was heard.', action: null, panelId: 'composer' } }],
  ['no-permission', { problem: { text: 'Windows is blocking the microphone. Turn on "Microphone access" and "Let desktop apps access your microphone" in Settings › Privacy & security › Microphone, then try again.', action: { kind: 'system-settings', label: 'Open microphone settings', page: 'privacy' }, panelId: 'composer' } }],
  ['try-again', { problem: { text: 'Windows is blocking the microphone. Turn on "Microphone access" and "Let desktop apps access your microphone" in Settings › Privacy & security › Microphone, then try again.', action: { kind: 'retry', label: 'Try again' }, panelId: 'composer' } }],
]);
declare global { interface Window { qaDictation: (state: string) => void } }
window.qaDictation = state => {
  // An unknown name leaves the mic idle with a key. A recording in progress began seven seconds ago.
  const named = DICTATION.get(state) ?? IDLE;
  useDictationStore.setState({
  ready: true, phase: 'idle', panelId: null, heard: '', hearing: '', problem: null,
  host: { availableModes: ['streaming'], defaultMode: 'streaming' },
  toggle: panelId => { window.qaCalls.push(`dictate:${panelId ?? ''}`); },
  act: () => { window.qaCalls.push('act'); },
  dismiss: () => useDictationStore.setState({ problem: null }),
    ...named,
    startedAt: named.phase === 'listening' || named.phase === 'transcribing' ? Date.now() - 7000 : 0,
  });
};
const dictationParam = params.get('dictation');
// ?dictation=real: the desktop's own dictation layer runs over the panel, so the mic records for real
// (the test supplies the microphone, the voice service and window.electronAPI).
const realDictation = dictationParam === 'real';
if (dictationParam && !realDictation) window.qaDictation(dictationParam);
declare global { interface Window { qaCreatedSession?: SessionCreateRequest } }
if (params.has('sessions')) {
  const omni: OrchestrationSessionSummary = {
    id: 'omni', name: 'Omni Chat + MMS', agent: 'claude', internalSessionId: 'omni-pane',
    panelIds: { claude: 'omni-chat', codex: 'omni-codex', cursor: 'omni-cursor', opencode: 'omni-opencode', agy: 'omni-agy' },
    goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [],
    associations: [], revision: 1, createdAt: minutesAgo(10), updatedAt: minutesAgo(2),
  };
  useAllMachinesStore.setState({
    machines: [{ id: 'studio', label: 'Studio', kind: 'remote', status: 'online', offlineSince: null }],
    snapshots: { studio: { sessions: [omni], projects: [], statuses: [], activity: [], notify: null, permissions: [] } },
  });
}
// ?host=read: this window has read-only access to the chat's computer, so the composer is hidden.
if (params.get('host') === 'read') setHostAccess('read');
// ?watch=note|placeholder: a chat you only watch, with a note in place of the composer, or a composer that takes no text.
const watchParam = params.get('watch');
const watchOnly = watchParam === 'note' ? { note: 'Build box is offline. This is what it last sent.' } : watchParam === 'placeholder' ? { placeholder: 'Watching Build box' } : undefined;
const root = createRoot(document.getElementById('root')!);
// window.qaSwitchAway(): unmounts the panel and mounts it again, as leaving its Pane and coming back does.
// In StrictMode, as the desktop app's development build renders it.
const render = (mounted: boolean) => root.render(<StrictMode>
  <div className="bg-bg-secondary" style={{ height: '100vh', display: 'flex' }}>
    <div data-testid="column" className="bg-bg-primary" style={{ width, height: '100%', borderRight: '1px solid var(--color-border-primary)' }}>
      {mounted && <ChatTabPanel rendering={rendering} panelId="composer" client={client} saveFile={saveFile} placeholder={mentions ? undefined : params.get('placeholder') ?? 'Message the agent…'} session={params.get('placeholder') === 'session'} pr={pr} workers={workers} actions={actions} dock={dock} watchOnly={watchOnly} />}
    </div>
  </div>
  <LinkPopoverHost />
  {realDictation && <RealDictation />}
</StrictMode>);
declare global { interface Window { qaSwitchAway: () => Promise<void> } }
// window.qaCopyConversation(): Copy conversation, as the tab's right-click menu runs it.
declare global { interface Window { qaCopyConversation: () => Promise<void> } }
window.qaCopyConversation = () => copyConversation(client, 'composer', 'Claude');
window.qaSwitchAway = async () => {
  render(false);
  await new Promise(resolve => setTimeout(resolve, 50));
  render(true);
};
if (params.has('newSession')) {
  root.render(<CreateOrchestrationSessionDialog isOpen onClose={() => {}} onCreate={async request => { window.qaCreatedSession = request; }} />);
} else render(true);
