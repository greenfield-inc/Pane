import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyCommand, type NotifyItem, type NotifySnapshot } from '../../shared/types/notify';
import { DEFAULT_APPEARANCE } from '../../shared/types/appearance';
import { createDefaultRemoteDaemonConfig } from '../../shared/types/remoteDaemon';
import { ThemeProvider } from '../src/contexts/ThemeProvider';
import { ApprovalColumn } from '../src/components/approvals/ApprovalColumn';
import { SessionApprovalColumn } from '../src/components/approvals/SessionApprovals';
import { ApprovalSentToast } from '../src/components/approvals/ApprovalSentToast';
import { openSessionApproval, useApprovalColumnStore } from '../src/stores/approvalColumnStore';
import { useConfigStore } from '../src/stores/configStore';
import { useNotifyStore } from '../src/stores/notifyStore';
import { useErrorStore } from '../src/stores/errorStore';
import type { AppConfig } from '../../shared/types/config';
import '../src/index.css';

// Approvals polish (T-151): the real column with a review card and a worker's question. Only the
// Electron transport is faked: it records each command, each invoke, and copies files instantly.
const commands: NotifyCommand[] = [];
const invokes: Array<{ channel: string; args: unknown[]; machineId?: string }> = [];
const uploads = new Map<string, { name: string; size: number }>();
const heldCopies: Array<() => void> = [];
const UPLOADS = '/Users/you/repos/app/worktrees/approvals/.pane/uploads';
const invoke = async (channel: string, ...args: unknown[]) => {
  invokes.push({ channel, args });
  return answer(channel, args);
};
async function answer(channel: string, args: unknown[]) {
  if (channel === 'terminal:upload-start') {
    // SAFETY: chunkedUpload's start request.
    const request = args[0] as { uploadId: string; fileName: string; size: number };
    uploads.set(request.uploadId, { name: request.fileName, size: request.size });
    return { receivedBytes: 0 };
  }
  // ?revealfails: the file moved, and main says so in its result rather than by throwing (F-3).
  if (channel === 'app:showItemInFolder' && params.has('revealfails')) return { success: false, error: 'plan.md is no longer at that path.' };
  if (channel === 'terminal:upload-chunk') return { receivedBytes: uploads.get(String(args[0]))?.size ?? 0 };
  if (channel === 'terminal:upload-commit') {
    // ?slowcopy holds each copy's last step until the test lets it finish (F-1).
    if (params.has('slowcopy')) await new Promise<void>((release) => { heldCopies.push(release); });
    return { filePath: `${UPLOADS}/${uploads.get(String(args[0]))?.name ?? 'file'}` };
  }
  return null;
}
const unsubscribe = () => undefined;
const api = {
  appearanceSnapshot: undefined,
  events: new Proxy({}, { get: () => () => unsubscribe }),
  notify: {
    run: async (command: NotifyCommand) => {
      commands.push(command);
      // The host's answer, as main would push it: held as sent (Undo works), with what was sent.
      if (command.type === 'answer') markSent(command.id);
      if (command.type === 'undo') markWaiting(command.id);
    },
  },
  invoke,
  // A reply's files go to the machine that asked, through All machines' connection.
  machines: {
    run: async (machineId: string, command: { type: string; channel: string; args: unknown[] }) => {
      invokes.push({ channel: command.channel, args: command.args, machineId });
      return { machineId, data: await answer(command.channel, command.args) };
    },
    read: async (machineId: string) => ({ machineId, data: null }),
    retry: async () => undefined,
  },
  // A linked file reads as a short markdown page.
  documents: { readDoc: async (path: string) => ({ kind: 'text', path, text: `# ${path.split('/').pop() ?? path}\n\nThe plan: ship the reply box as the chat composer.` }) },
  customTheme: { get: async () => null },
  openExternal: async (url: string) => { invokes.push({ channel: 'openExternal', args: [url] }); },
};
// SAFETY: The fixture implements the Electron methods the column calls; any other resolves empty.
Object.defineProperty(window, 'electronAPI', { configurable: true, value: new Proxy(api, { get: (target, key) => (key in target ? target[key as keyof typeof target] : () => Promise.resolve(null)) }) });

const params = new URLSearchParams(location.search);
const now = Date.now();
const REVIEW_LINKS = [
  { label: 'T-116-plan.html', path: '/Users/you/.pane/todos/116/T-116-plan.html' },
  { label: '#1781 Engage another machine’s mirrored Session', url: 'https://github.com/greenfield-inc/Pane/pull/1781' },
  { label: 'cross-machine-switching-explained.html', path: '/Users/you/.pane/todos/116/cross-machine-switching-explained.html' },
  { label: '#1780 Arrow keys show your other machines’ chat Sessions', url: 'https://github.com/greenfield-inc/Pane/pull/1780' },
  { label: 'build.md', path: '/Users/you/.pane/todos/116/build.md' },
];
// What main sent before T-154: every attachment in the subtitle (the person's screenshot).
const DUMP = `Attachments: ${Array.from({ length: 90 }, (_, at) => ['doc · index.html', 'pr · PR #1767', 'findings · review-1770.md', 'plan · T-116-plan.html', 'doc · QA record'][at % 5]).join('; ')}`;
const review: NotifyItem = {
  id: 'r116', ui: 'options', title: 'Review T-116: Plan: instant switching for Sessions on any machine (All machines)',
  context: params.has('dump') ? DUMP : [
    'Switching to another Mac’s chat Sessions is now instant, and you can type into them from here.',
    'Try it: on build 13 on both Macs, open All machines, arrow over the other Mac’s chats (they show at once), then rest on one or type to switch there.',
    'Accept means: the last three PRs merge in order: the arrow keys for this Mac, the read-only mirror of the other Mac, then typing into it. They wait only on the base switching PR you approved yesterday; four of the eight are already merged.',
  ].join('\n'),
  choices: [{ label: 'Accept', recommended: true }, { label: 'Ask for changes' }],
  links: REVIEW_LINKS,
  todo: { number: 116, title: 'Plan: instant switching for Sessions on any machine (All machines)', kind: 'review', moreAttachments: 84 },
  source: { name: 'T-116', agent: 'Pane' }, state: 'waiting', createdAt: now - 60_000,
};
const question: NotifyItem = {
  id: 'q30', ui: 'options', title: 'Q-30: Ship the reply box as the chat composer, or keep the plain box for now?',
  context: 'The person asked for the same look as the chat input, with attachments.',
  choices: [{ label: 'Ship the composer', recommended: true, detail: 'Same look, bullets and attachments as the chat.' }, { label: 'Keep the plain box' }],
  links: [
    { label: 'plan.md', path: '/Users/you/repos/app/worktrees/approvals/plan.md' },
    { label: 'PR #1800', url: 'https://github.com/greenfield-inc/Pane/pull/1800' },
  ],
  source: { name: 'approvals-polish', agent: 'Claude', paneId: 'pane-approvals', panelId: 'tab-1' }, state: 'waiting', createdAt: now - 120_000,
};
// ?remote: the question came from another of the person's machines, shown here through All machines.
if (params.has('remote')) Object.assign(question, { machineId: 'studio-mac', machine: 'Parsas-MacBook-Pro' });
// ?surface=session: the last waiting approval of a Session, in its column beside a file tab.
const SESSION = { id: 'omni', name: 'Omni Chat + MMS', paneId: 'omni-pane' };
const last: NotifyItem = {
  id: 'q41', ui: 'options', title: 'Q-41: Write the scrolling explainer as an HTML page?',
  choices: [{ label: 'Write it', recommended: true }, { label: 'Not now' }],
  source: { name: 'Session: Omni Chat + MMS', agent: 'Claude', paneId: 'omni-pane', panelId: 'omni-orch', session: { ...SESSION, orchestrator: true } },
  state: 'waiting', createdAt: now - 30_000,
};
const items = params.get('surface') === 'session' ? [last] : [question, review];
function markSent(id: string) {
  const current = useNotifyStore.getState().snapshot;
  if (!current) return;
  useNotifyStore.setState({ snapshot: { ...current, items: current.items.map((item) => (item.id === id ? { ...item, state: 'sent', answerSummary: 'Write it' } : item)) } });
}
function markWaiting(id: string) {
  const current = useNotifyStore.getState().snapshot;
  if (!current) return;
  useNotifyStore.setState({ snapshot: { ...current, items: current.items.map((item) => (item.id === id ? { ...item, state: 'waiting', answerSummary: undefined } : item)) } });
}
const snapshot: NotifySnapshot = {
  settings: DEFAULT_NOTIFY_SETTINGS, items, queue: items.map((item) => item.id), hidden: [], strip: null, stripSurface: null, pausedUntil: null,
  shortcutRegistered: true, showOutsideSupported: true, firstRun: false, instructionFiles: [], cardsOn: { kind: 'any' }, thisMachine: null,
};
useNotifyStore.setState({ snapshot });
// SAFETY: a fixture config with the fields the column reads.
useConfigStore.setState({ config: {
  appearance: DEFAULT_APPEARANCE, theme: DEFAULT_APPEARANCE.theme, remoteDaemon: createDefaultRemoteDaemonConfig(),
  analytics: { enabled: false }, customCommands: [], defaultOrchestratorAgent: 'claude',
} as AppConfig });

// SAFETY: tests/renderer/approval-polish.renderer.ts declares this hook's shape.
Object.assign(window, { approvalPolishTest: { commands: () => commands, invokes: () => invokes, finishCopies: () => { for (const release of heldCopies.splice(0)) release(); }, error: () => useErrorStore.getState().currentError } });

function Column() {
  const order = items.map((item) => item.id);
  const [itemId, setItemId] = useState(params.get('card') === 'review' ? 'r116' : 'q30');
  return (
    <div className="flex h-screen bg-bg-primary">
      <div className="flex min-w-0 flex-1" data-focus-region="approvals">
        <ApprovalColumn surface="approvals" itemId={itemId} order={order} onSelect={setItemId} groupLabel="Approvals polish approvals" items={items} />
      </div>
    </div>
  );
}

/** A Session's column over a file tab, as SessionWorkspacePanels shows it: ✕ is "Back to cover-sheet.html". */
function SessionColumn() {
  const open = useApprovalColumnStore((state) => state.open[`session:${SESSION.id}`]);
  return (
    <div className="flex h-screen bg-bg-primary">
      <div className="flex min-w-0 flex-1 flex-col p-6 text-text-primary" data-testid="file-tab">cover-sheet.html</div>
      {open && (
        <div className="flex w-1/2 min-w-0 border-l border-border-primary">
          <SessionApprovalColumn sessionId={SESSION.id} sessionName={SESSION.name} closeLabel="Back to cover-sheet.html" onClose={() => useApprovalColumnStore.getState().close(`session:${SESSION.id}`)} />
        </div>
      )}
    </div>
  );
}

if (params.get('surface') === 'session') openSessionApproval(SESSION.id, last.id);
createRoot(document.getElementById('root')!).render(<ThemeProvider>{params.get('surface') === 'session' ? <SessionColumn /> : <Column />}<ApprovalSentToast /></ThemeProvider>);
