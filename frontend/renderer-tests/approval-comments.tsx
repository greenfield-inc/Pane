import { createRoot } from 'react-dom/client';
import { DEFAULT_NOTIFY_SETTINGS, type NotifyCommand, type NotifyItem, type NotifySnapshot, type NotifyTalkEntry } from '../../shared/types/notify';
import { DEFAULT_APPEARANCE, isTheme } from '../../shared/types/appearance';
import { createDefaultRemoteDaemonConfig } from '../../shared/types/remoteDaemon';
import { ThemeProvider } from '../src/contexts/ThemeProvider';
import { ApprovalsView } from '../src/components/approvals/ApprovalsView';
import { useApprovalHotkeys } from '../src/hooks/useApprovalHotkeys';
import { useConfigStore } from '../src/stores/configStore';
import { useNavigationStore } from '../src/stores/navigationStore';
import { useNotifyStore } from '../src/stores/notifyStore';
import type { AppConfig } from '../../shared/types/config';
import '../src/index.css';

// Comment and Submit on the real Approvals screen. The transport is faked: it records each command,
// and the test plays the host by setting what the card says next.
const commands: NotifyCommand[] = [];
let refuse = false;
const params = new URLSearchParams(location.search);
// ?theme= fixes the theme, for pictures; without it the theme follows the system.
const theme = params.get('theme');
const appearance = isTheme(theme) ? { ...DEFAULT_APPEARANCE, appearanceMode: 'fixed' as const, theme } : DEFAULT_APPEARANCE;
const api = {
  appearanceSnapshot: appearance,
  events: new Proxy({}, { get: () => () => () => undefined }),
  notify: { run: async (command: NotifyCommand) => {
    commands.push(command);
    if (!refuse) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
    throw new Error('studio-mac is offline. Nothing was sent.');
  } },
};
// SAFETY: the fixture implements the Electron methods this screen calls; any other resolves a benign empty reply.
Object.defineProperty(window, 'electronAPI', { configurable: true, value: new Proxy(api, { get: (target, key) => (key in target ? target[key as keyof typeof target] : () => Promise.resolve({ success: true, data: null })) }) });

const source = { name: 'Session: Checkout redesign', agent: 'Claude', panelId: 'orch', session: { id: 's1', name: 'Checkout redesign', paneId: 'sp', orchestrator: true } };
const base = { ui: 'options' as const, source, state: 'waiting' as const, ...(params.get('host') !== 'older' && { takesComments: true as const }) };
const items: NotifyItem[] = [
  { ...base, id: 'looks', title: 'Q-20: Two looks for the gift card page', context: 'I can build the page once I have both.', createdAt: Date.now() - 60_000, questions: [
    { title: 'Which design comes first?', choices: [{ label: 'Plain color', recommended: true }, { label: 'Product photo' }] },
    { title: 'How are the designs laid out?', choices: [{ label: 'One big card', detail: 'Swipe for the rest.' }, { label: 'Grid, three across', recommended: true }, { label: 'List', detail: 'Names beside pictures.' }] },
  ] },
  { ...base, id: 'merge', title: 'Q-21: Merge #824, the one-page checkout?', context: 'Reviewed, and every check passed.', createdAt: Date.now() - 360_000, choices: [{ label: 'Merge it', recommended: true }, { label: 'Not yet' }] },
  { ...base, id: 'zoom', title: 'Q-22: Zoom product photos on hover, or on click?', createdAt: Date.now() - 720_000, choices: [{ label: 'On hover' }, { label: 'On click', recommended: true }] },
];
const snapshot: NotifySnapshot = {
  settings: DEFAULT_NOTIFY_SETTINGS, items, queue: items.map((item) => item.id), hidden: [], strip: null, stripSurface: null, pausedUntil: null,
  shortcutRegistered: true, showOutsideSupported: true, firstRun: false, instructionFiles: [], cardsOn: { kind: 'any' }, thisMachine: null,
};
useNotifyStore.setState({ snapshot });
// SAFETY: a fixture config with the fields this screen reads.
useConfigStore.setState({ config: { ...appearance, remoteDaemon: createDefaultRemoteDaemonConfig(), analytics: { enabled: false, ...(params.get('git') !== 'none' && { gitUserName: 'Mara Ruiz' }) }, customCommands: [], defaultOrchestratorAgent: 'claude' } as AppConfig });

const change = (id: string, next: Partial<NotifyItem>) => {
  const now = useNotifyStore.getState().snapshot!;
  useNotifyStore.setState({ snapshot: { ...now, items: now.items.map((item) => (item.id === id ? { ...item, ...next } : item)) } });
};
const talk = {
  commands: () => commands,
  refuse: (on: boolean) => { refuse = on; },
  change,
  say: (id: string, said: Partial<NotifyTalkEntry> & { text: string }, next: Partial<NotifyItem> = {}) => {
    const item = useNotifyStore.getState().snapshot!.items.find((candidate) => candidate.id === id)!;
    const past = said.by ? (item.talk ?? []).map((entry) => ({ ...entry, ended: entry.by ? entry.ended : 'answered' as const })) : item.talk ?? [];
    change(id, { talk: [...past, { id: `t${past.length}`, at: Date.now(), ...said }], ...next });
  },
};
export type ApprovalTalkTest = typeof talk;
Object.assign(window, { approvalTalkTest: talk });

function Hotkeys() {
  useApprovalHotkeys();
  return null;
}
useNavigationStore.setState({ activeView: 'notify' });
createRoot(document.getElementById('root')!).render(
  <ThemeProvider><Hotkeys /><div className="flex h-screen"><ApprovalsView paneView={null} /></div></ThemeProvider>,
);
