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
import type { CommentImageRead } from '../../shared/types/approvalPage';
import type { AppConfig } from '../../shared/types/config';
import type { ProfilePhotos } from '../../shared/types/profileEditor';
import '../src/index.css';

// Comment and Submit on the real Approvals screen. The transport is faked: it records each command,
// and the test plays the host by setting what the card says next.
const commands: NotifyCommand[] = [];
let refuse = false;
let held = false;
/** What the approval's computer answers for a comment's picture, by path; an Error for a read that fails. */
const pictures = new Map<string, CommentImageRead | { error: string }>();
const reads: unknown[][] = [];
const params = new URLSearchParams(location.search);
// ?theme= fixes the theme, for pictures; without it the theme follows the system.
const theme = params.get('theme');
const appearance = isTheme(theme) ? { ...DEFAULT_APPEARANCE, appearanceMode: 'fixed' as const, theme } : DEFAULT_APPEARANCE;
/** This computer's own picture for the profile, which another computer's card must not show. */
const photos: ProfilePhotos = {
  profiles: { 'garden/lead': `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#2f7d4f"/><path d="M12 19V10M12 12C7 12 6 8 6 6c4 0 6 2 6 6Zm0-2c0-4 2-5 6-5 0 4-2 6-6 6Z" fill="#cfe8b4" stroke="#fff"/></svg>')}` },
  sources: { 'garden/lead': 'yours' }, titles: {},
};
const api = {
  appearanceSnapshot: appearance,
  profiles: { photos: async () => ({ success: true, data: photos }) },
  events: new Proxy({}, { get: () => () => () => undefined }),
  notify: { run: async (command: NotifyCommand) => {
    commands.push(command);
    if (held) await new Promise(() => undefined);
    if (!refuse) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
    throw new Error('studio-mac is offline. Nothing was sent.');
  } },
  machines: { read: async (machineId: string, channel: string, args: unknown[]) => {
    reads.push([channel, ...args]);
    const data = pictures.get(String(args[1])) ?? { kind: 'missing', message: 'Not sent with a comment.' };
    if ('error' in data) throw new Error(data.error);
    return { machineId, data };
  }, run: async (machineId: string, { channel }: { channel: string }) => ({
    machineId, data: channel === 'terminal:upload-commit' ? { filePath: '/home/mara/.pane/files/pane-1_1766850000000_ab12cd/sent.png' } : { receivedBytes: channel === 'terminal:upload-chunk' ? 1_000_000 : 0 },
  }) },
};
// SAFETY: the fixture implements the Electron methods this screen calls; any other resolves a benign empty reply.
Object.defineProperty(window, 'electronAPI', { configurable: true, value: new Proxy(api, { get: (target, key) => (key in target ? target[key as keyof typeof target] : () => Promise.resolve({ success: true, data: null })) }) });

const source = { name: 'Session: Checkout redesign', agent: 'Claude', panelId: 'orch', session: { id: 's1', name: 'Checkout redesign', paneId: 'sp', orchestrator: true }, ...(params.has('profile') && { profile: 'garden/lead' }) };
const base = { ui: 'options' as const, source, state: 'waiting' as const, ...(params.get('host') !== 'older' && { takesComments: true as const }), ...(params.has('machine') && { machine: 'studio-mac', machineId: 'm2' }) };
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
useConfigStore.setState({ config: { ...appearance, remoteDaemon: createDefaultRemoteDaemonConfig(), analytics: { enabled: false, ...(params.get('git') !== 'none' && { gitUserName: 'Mara Ruiz' }) }, customCommands: [], defaultOrchestratorAgent: 'claude', sessionProfilesEnabled: true } as AppConfig });

const change = (id: string, next: Partial<NotifyItem>) => {
  const now = useNotifyStore.getState().snapshot!;
  useNotifyStore.setState({ snapshot: { ...now, items: now.items.map((item) => (item.id === id ? { ...item, ...next } : item)) } });
};
const talk = {
  commands: () => commands,
  refuse: (on: boolean) => { refuse = on; },
  /** Every command from here on stays on its way. */
  hold: () => { held = true; },
  reads: () => reads,
  pictures: (answers: Record<string, CommentImageRead | { error: string }>) => { for (const [path, answer] of Object.entries(answers)) pictures.set(path, answer); },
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
  <ThemeProvider><Hotkeys /><div className="flex h-screen"><ApprovalsView /></div></ThemeProvider>,
);
