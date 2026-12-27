/**
 * The command catalog: every Pane key binding, its default on each platform,
 * and how the terminal and browser tabs treat it. The hotkey store, the
 * terminal, main's browser-tab forwarding, the palette, Help and Settings ›
 * Keyboard Shortcuts all read their keys from here (plus the person's
 * overrides), so a command registered with `useHotkey` must have a row.
 *
 * Defaults follow VS Code (D-236). `defaultChord` is the macOS key and, unless
 * `defaultChordOther` says otherwise, Windows and Linux use the same key with
 * `ctrl` folded into `mod` (see keyboardChords.ts).
 */
import { chordForPlatform, parseChord, type KeyPlatform } from '../utils/keyboardChords';
import { CONFIGURED_AGENT_IDS, configuredAgent, type ConfiguredAgentId } from '../agents';

/**
 * `terminal` is a focused terminal: its actions are run by the terminal key
 * policy (shared/terminal/terminalKeyPolicy.ts), not the hotkey registry.
 */
export type ShortcutScope = 'app' | 'session' | 'session-panels' | 'usage' | 'terminal';
export type ShortcutCategory =
  | 'navigation'
  | 'session'
  | 'tabs'
  | 'view'
  | 'tools'
  | 'machines'
  | 'debug'
  | 'shortcuts'
  | 'approvals'
  | 'controller'
  | 'terminal';

type Digit1to9 = '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
type CustomSlot = '0' | '1' | '2' | '3';

export type PanelTabId = `panel-tab-${Digit1to9}`;
export type SwitchSessionId = `switch-session-${Digit1to9}`;
/** Picks a Session Group by its place in the tiles; `all` is the first tile, All or No group. */
export type SwitchGroupId = `switch-group-${'all' | Digit1to9}`;
export type CustomCommandId = `add-tool-custom-${CustomSlot}`;
/** Opens a configured agent's terminal tab; its default key lives in the agents config. */
export type AgentTerminalShortcutId = `add-tool-terminal-${ConfiguredAgentId}`;
export type ScrollSurfaceId =
  | 'scroll-focused-surface-up'
  | 'scroll-focused-surface-down'
  | 'page-focused-surface-up'
  | 'page-focused-surface-down';

export function agentTerminalShortcutId(id: ConfiguredAgentId): AgentTerminalShortcutId {
  return `add-tool-terminal-${id}`;
}

/**
 * What a focused terminal does itself with a key, instead of sending it to
 * the program. Rows in the catalog like any command, so each can be rebound
 * or unassigned (the key then goes to the program).
 */
export const TERMINAL_ACTION_IDS = [
  'terminal-copy', 'terminal-paste', 'terminal-paste-alternate', 'terminal-clear', 'terminal-newline',
] as const;
export type TerminalActionId = typeof TERMINAL_ACTION_IDS[number];

const STATIC_SHORTCUT_IDS = [
  'open-command-palette', 'toggle-sidebar', 'open-settings', 'focus-sidebar',
  'open-shortcut-settings', 'new-session', 'new-orchestration-session', 'new-project',
  'create-start-link',
  'cycle-tab-prev-a', 'cycle-tab-next-d', 'add-tool-terminal', 'add-tool-explorer',
  'close-active-tab', 'archive-active-session', 'split-right', 'split-down',
  'focus-group-left', 'focus-group-right', 'focus-group-up', 'focus-group-down',
  'focus-next-region', 'focus-previous-region',
  'zoom-toggle', 'minimize-region', 'toggle-expand-tab',
  'git-commit', 'git-push', 'git-soft-reset', 'git-pull',
  'git-rebase-from-main', 'git-merge-to-main', 'cycle-session-next-0',
  'cycle-session-prev-0', 'cycle-sidebar-session-next', 'cycle-sidebar-session-prev',
  'toggle-terminal', 'toggle-split', 'toggle-detail-panel', 'open-add-tool', 'run-dev-server',
  'usage-download', 'usage-share', 'scroll-focused-surface-up',
  'scroll-focused-surface-down', 'page-focused-surface-up',
  'page-focused-surface-down',
  'focus-session-tile-left', 'focus-session-tile-right', 'focus-session-tile-up',
  'focus-session-tile-down', 'close-session-tile',
  'find-in-tab', 'find-next', 'find-previous',
  'switch-to-chat-pane', 'switch-to-chat-session',
  'open-machine-switcher', 'next-machine', 'previous-machine', 'toggle-all-machines',
  'show-keyboard-shortcuts', 'toggle-approvals', 'open-session-approval',
  'next-approval', 'previous-approval', 'approvals-group-by', 'send-approval',
  'controller-focus-up', 'controller-focus-down', 'controller-focus-left', 'controller-focus-right',
  'controller-activate', 'controller-back', 'controller-switch-column', 'dictate-hold', 'send-draft',
  'open-key-pad', 'jump-to-bottom', 'next-needs-you', 'open-recent', 'show-controller-help',
  ...TERMINAL_ACTION_IDS,
] as const;

export type StaticKeyboardShortcutId = typeof STATIC_SHORTCUT_IDS[number];
export type KeyboardShortcutId = StaticKeyboardShortcutId | PanelTabId | SwitchSessionId | SwitchGroupId | CustomCommandId | AgentTerminalShortcutId;
export type HotkeyId = KeyboardShortcutId | `terminal-shortcut-${string}`;

export interface ShortcutCatalogEntry {
  id: KeyboardShortcutId;
  label: string;
  category: ShortcutCategory;
  scope: ShortcutScope;
  /** macOS default; also Windows and Linux unless `defaultChordOther` is set. */
  defaultChord: string | null;
  /** Windows and Linux default when it differs from the macOS one. */
  defaultChordOther?: string | null;
  platforms?: readonly string[];
  /** Offered only while its custom command exists, or while Session Groups is on. */
  dynamicSlot?: 'custom-command' | 'session-group';
  /** In a plain shell, the key leaves the terminal for Pane while its command is enabled. */
  releaseFromTerminal: boolean;
  /**
   * The key leaves a full-screen terminal program (vim, an agent's interface) for Pane;
   * `agents`: only an agent's interface, so vim, tmux and the rest keep it.
   */
  releaseInTui: boolean | 'agents';
  /** The key is taken from a focused browser-tab page and sent to Pane. */
  forwardFromWebview: boolean;
}

type InterceptionFlag = 'releaseFromTerminal' | 'releaseInTui' | 'forwardFromWebview';
type EntryInput = Omit<ShortcutCatalogEntry, InterceptionFlag>
  & Partial<Pick<ShortcutCatalogEntry, InterceptionFlag>>;

function entry(input: EntryInput): ShortcutCatalogEntry {
  return {
    ...input,
    releaseFromTerminal: input.releaseFromTerminal ?? true,
    releaseInTui: input.releaseInTui ?? false,
    forwardFromWebview: input.forwardFromWebview ?? true,
  };
}

/** A navigation key: it reaches Pane from a full-screen terminal program and from browser pages. */
function nav(input: EntryInput): ShortcutCatalogEntry {
  return entry({ releaseInTui: true, forwardFromWebview: true, ...input });
}

const APP_ENTRIES: readonly ShortcutCatalogEntry[] = [
  nav({ id: 'open-command-palette', label: 'Open Search', category: 'navigation', scope: 'app', defaultChord: 'mod+shift+p' }),
  entry({ id: 'toggle-sidebar', label: 'Toggle Sidebar', category: 'view', scope: 'app', defaultChord: 'mod+b' }),
  entry({ id: 'open-settings', label: 'Open Settings', category: 'navigation', scope: 'app', defaultChord: 'mod+,' }),
  nav({ id: 'focus-sidebar', label: 'Focus Sidebar', category: 'navigation', scope: 'app', defaultChord: 'mod+0' }),
  nav({ id: 'open-shortcut-settings', label: 'Open Keyboard Shortcuts', category: 'shortcuts', scope: 'app', defaultChord: 'mod+k mod+s' }),
  entry({ id: 'new-session', label: 'New Pane', category: 'session', scope: 'app', defaultChord: 'mod+n' }),
  entry({ id: 'new-orchestration-session', label: 'New Session', category: 'session', scope: 'app', defaultChord: null }),
  entry({ id: 'new-project', label: 'New Project', category: 'navigation', scope: 'app', defaultChord: 'mod+shift+n' }),
  entry({ id: 'create-start-link', label: 'Create Open in Pane link…', category: 'tools', scope: 'app', defaultChord: null }),
  entry({ id: 'focus-session-tile-left', label: 'Focus Session Left', category: 'view', scope: 'app', defaultChord: null }),
  entry({ id: 'focus-session-tile-right', label: 'Focus Session Right', category: 'view', scope: 'app', defaultChord: null }),
  entry({ id: 'focus-session-tile-up', label: 'Focus Session Up', category: 'view', scope: 'app', defaultChord: null }),
  entry({ id: 'focus-session-tile-down', label: 'Focus Session Down', category: 'view', scope: 'app', defaultChord: null }),
  entry({ id: 'close-session-tile', label: 'Stop tiling this Session', category: 'view', scope: 'app', defaultChord: null }),
  nav({ id: 'focus-group-left', label: 'Focus Left', category: 'navigation', scope: 'app', defaultChord: 'mod+alt+ArrowLeft' }),
  nav({ id: 'focus-group-right', label: 'Focus Right', category: 'navigation', scope: 'app', defaultChord: 'mod+alt+ArrowRight' }),
  nav({ id: 'focus-group-up', label: 'Focus Up', category: 'navigation', scope: 'app', defaultChord: 'mod+alt+ArrowUp' }),
  nav({ id: 'focus-group-down', label: 'Focus Down', category: 'navigation', scope: 'app', defaultChord: 'mod+alt+ArrowDown' }),
  nav({ id: 'focus-next-region', label: 'Focus Next Region', category: 'navigation', scope: 'app', defaultChord: 'F6' }),
  nav({ id: 'focus-previous-region', label: 'Focus Previous Region', category: 'navigation', scope: 'app', defaultChord: 'shift+F6' }),
  nav({ id: 'zoom-toggle', label: 'Maximize or Restore Focused Region', category: 'view', scope: 'app', defaultChord: 'mod+k mod+m' }),
  nav({ id: 'minimize-region', label: 'Minimize Focused Side Region', category: 'view', scope: 'app', defaultChord: 'mod+shift+m' }),
  // A browser tab, or a page in an approval, fills the window and back (T-161). It reaches Pane from the page itself;
  // terminals keep Ctrl+Shift+Enter (full-screen programs and agents bind it), so it never leaves a terminal.
  entry({ id: 'toggle-expand-tab', label: 'Expand or Collapse Tab', category: 'view', scope: 'app', defaultChord: 'mod+shift+Enter', releaseFromTerminal: false }),
  nav({ id: 'open-machine-switcher', label: 'Open Machine Switcher', category: 'machines', scope: 'app', defaultChord: 'mod+alt+o' }),
  nav({ id: 'next-machine', label: 'Next Machine', category: 'machines', scope: 'app', defaultChord: 'mod+ctrl+]', defaultChordOther: 'mod+alt+shift+]' }),
  nav({ id: 'previous-machine', label: 'Previous Machine', category: 'machines', scope: 'app', defaultChord: 'mod+ctrl+[', defaultChordOther: 'mod+alt+shift+[' }),
  nav({ id: 'toggle-all-machines', label: 'Toggle All Machines and Last Machine', category: 'machines', scope: 'app', defaultChord: 'mod+ctrl+0', defaultChordOther: 'mod+alt+shift+0' }),
  // Find keys reach Pane from browser tabs through their own rule
  // (webviewKeyForwarding.ts), and from the terminal through the terminal key policy.
  entry({ id: 'find-in-tab', label: 'Find', category: 'tabs', scope: 'app', defaultChord: 'mod+f', forwardFromWebview: false }),
  entry({ id: 'find-next', label: 'Find Next', category: 'tabs', scope: 'app', defaultChord: 'mod+g', forwardFromWebview: false }),
  entry({ id: 'find-previous', label: 'Find Previous', category: 'tabs', scope: 'app', defaultChord: 'mod+shift+g', forwardFromWebview: false }),
  entry({ id: 'switch-to-chat-pane', label: 'Switch to chat', category: 'tabs', scope: 'app', defaultChord: null }),
  entry({ id: 'switch-to-chat-session', label: 'Switch to chat (Session)', category: 'tabs', scope: 'app', defaultChord: null }),
  // ⌘/ works while typing; a focused, writable file editor keeps it for comments, and browser
  // pages keep it. Ctrl+/ is a terminal key (^_, undo in readline, Emacs and many full-screen
  // programs), so Windows and Linux get a two-step key instead.
  nav({ id: 'show-keyboard-shortcuts', label: 'Show Keyboard Shortcuts', category: 'shortcuts', scope: 'app', defaultChord: 'mod+/', defaultChordOther: 'mod+k mod+/', forwardFromWebview: false }),
  // In-app only: the system-wide answer-all key (notifyService.ts) is a separate setting.
  nav({ id: 'toggle-approvals', label: 'Open or Close Approvals', category: 'approvals', scope: 'app', defaultChord: 'mod+shift+a' }),
  // Ctrl+Alt+<letter> is AltGr on many layouts, so Windows and Linux get a two-step key.
  nav({ id: 'open-session-approval', label: 'Open This Session\'s Approval', category: 'approvals', scope: 'app', defaultChord: 'mod+alt+a', defaultChordOther: 'mod+k mod+a' }),
  nav({ id: 'next-approval', label: 'Next Approval', category: 'approvals', scope: 'app', defaultChord: null }),
  nav({ id: 'previous-approval', label: 'Previous Approval', category: 'approvals', scope: 'app', defaultChord: null }),
  entry({ id: 'approvals-group-by', label: 'Approvals: Group By', category: 'approvals', scope: 'app', defaultChord: null }),
  // Only inside an open approval; the terminal and browser pages keep ⌘↩.
  entry({ id: 'send-approval', label: 'Send Approval Answer', category: 'approvals', scope: 'app', defaultChord: 'mod+Enter', releaseFromTerminal: false, forwardFromWebview: false }),
];

const SESSION_ENTRIES: readonly ShortcutCatalogEntry[] = [
  nav({ id: 'cycle-tab-prev-a', label: 'Previous Tab', category: 'tabs', scope: 'app', defaultChord: 'mod+shift+[', defaultChordOther: 'mod+PageUp' }),
  nav({ id: 'cycle-tab-next-d', label: 'Next Tab', category: 'tabs', scope: 'app', defaultChord: 'mod+shift+]', defaultChordOther: 'mod+PageDown' }),
  entry({ id: 'add-tool-terminal', label: 'Add Terminal', category: 'tools', scope: 'session', defaultChord: 'mod+alt+1', releaseInTui: true }),
  entry({ id: 'add-tool-explorer', label: 'Show Files', category: 'tools', scope: 'session', defaultChord: 'mod+alt+2', releaseInTui: true }),
  ...CONFIGURED_AGENT_IDS.map(id => {
    const { title, terminal } = configuredAgent(id);
    return entry({ id: agentTerminalShortcutId(id), label: `Add ${title}`, category: 'tools', scope: 'session', defaultChord: terminal.hotkey, platforms: terminal.platforms, releaseInTui: true });
  }),
  entry({ id: 'close-active-tab', label: 'Close active tab', category: 'tabs', scope: 'session', defaultChord: 'mod+w' }),
  entry({ id: 'archive-active-session', label: 'Archive Pane', category: 'session', scope: 'session', defaultChord: 'mod+shift+w' }),
  entry({ id: 'split-right', label: 'Split Right', category: 'tabs', scope: 'session', defaultChord: 'mod+\\', releaseInTui: true, forwardFromWebview: false }),
  entry({ id: 'split-down', label: 'Split Down', category: 'tabs', scope: 'session', defaultChord: 'mod+shift+\\', releaseInTui: true, forwardFromWebview: false }),
  entry({ id: 'git-commit', label: 'Git: Commit', category: 'session', scope: 'session', defaultChord: 'mod+shift+k' }),
  entry({ id: 'git-push', label: 'Git: Push', category: 'session', scope: 'session', defaultChord: 'mod+shift+u' }),
  entry({ id: 'git-soft-reset', label: 'Git: Undo Last Commit', category: 'session', scope: 'session', defaultChord: 'mod+alt+z' }),
  entry({ id: 'git-pull', label: 'Git: Pull', category: 'session', scope: 'session', defaultChord: 'mod+shift+l' }),
  entry({ id: 'git-rebase-from-main', label: 'Git: Rebase from Main', category: 'session', scope: 'session', defaultChord: 'mod+shift+r' }),
  entry({ id: 'git-merge-to-main', label: 'Git: Merge to Main', category: 'session', scope: 'session', defaultChord: 'mod+alt+shift+m' }),
  entry({ id: 'cycle-session-next-0', label: 'Next Pane', category: 'session', scope: 'app', defaultChord: 'mod+Tab', releaseInTui: true }),
  entry({ id: 'cycle-session-prev-0', label: 'Previous Pane', category: 'session', scope: 'app', defaultChord: 'mod+shift+Tab', releaseInTui: true }),
  nav({ id: 'cycle-sidebar-session-next', label: 'Next Pane in Sidebar', category: 'session', scope: 'app', defaultChord: 'mod+ArrowDown' }),
  nav({ id: 'cycle-sidebar-session-prev', label: 'Previous Pane in Sidebar', category: 'session', scope: 'app', defaultChord: 'mod+ArrowUp' }),
  nav({ id: 'toggle-terminal', label: 'Toggle Terminal', category: 'view', scope: 'app', defaultChord: 'ctrl+`' }),
  nav({ id: 'toggle-split', label: 'Open or Close Split', category: 'view', scope: 'app', defaultChord: null }),
  nav({ id: 'toggle-detail-panel', label: 'Toggle Right Panel', category: 'view', scope: 'app', defaultChord: 'mod+alt+b' }),
];

const SCROLL_ENTRIES: readonly ShortcutCatalogEntry[] = [
  entry({ id: 'scroll-focused-surface-up', label: 'Scroll focused surface up', category: 'view', scope: 'app', defaultChord: 'shift+ArrowUp' }),
  entry({ id: 'scroll-focused-surface-down', label: 'Scroll focused surface down', category: 'view', scope: 'app', defaultChord: 'shift+ArrowDown' }),
  entry({ id: 'page-focused-surface-up', label: 'Page focused surface up', category: 'view', scope: 'app', defaultChord: 'shift+PageUp' }),
  entry({ id: 'page-focused-surface-down', label: 'Page focused surface down', category: 'view', scope: 'app', defaultChord: 'shift+PageDown' }),
];

/**
 * The controller scheme's commands (shared/controller/bindings.ts). All but
 * Dictate have no default key; a keyboard user can bind any of them in
 * Settings › Shortcuts.
 */
function controllerCommand(id: KeyboardShortcutId, label: string): ShortcutCatalogEntry {
  return entry({ id, label, category: 'controller', scope: 'app', defaultChord: null });
}

const CONTROLLER_ENTRIES: readonly ShortcutCatalogEntry[] = [
  controllerCommand('controller-focus-up', 'Move Focus Up'),
  controllerCommand('controller-focus-down', 'Move Focus Down'),
  controllerCommand('controller-focus-left', 'Move Focus Left'),
  controllerCommand('controller-focus-right', 'Move Focus Right'),
  controllerCommand('controller-activate', 'Open or Pick Focused Item'),
  controllerCommand('controller-back', 'Back'),
  controllerCommand('controller-switch-column', 'Switch Split Column'),
  // VS Code's dictation key on macOS. Ctrl+Alt+<letter> is AltGr on many layouts, so Windows and
  // Linux get a two-step key. It reaches Pane from an agent's full-screen terminal, where the mic's
  // words go; a browser page keeps the key, since it has nowhere to put them.
  entry({ id: 'dictate-hold', label: 'Dictate (start or stop)', category: 'controller', scope: 'app', defaultChord: 'mod+alt+v', defaultChordOther: 'mod+k mod+v', releaseInTui: true, forwardFromWebview: false }),
  controllerCommand('send-draft', 'Send Draft'),
  controllerCommand('open-key-pad', 'Open Key Pad'),
  controllerCommand('jump-to-bottom', 'Jump to Bottom'),
  controllerCommand('next-needs-you', 'Next Thing That Needs You'),
  controllerCommand('open-recent', 'Open Recent'),
  controllerCommand('show-controller-help', 'Show Controller Buttons'),
];

/**
 * A terminal action. The terminal key policy reads its key, so it is in none
 * of the interception sets: a browser page keeps Ctrl+C and Ctrl+V, and the
 * hotkey registry never sees these as Pane commands.
 */
function terminalAction(id: TerminalActionId, label: string, defaultChord: string | null, defaultChordOther?: string | null): ShortcutCatalogEntry {
  return entry({
    id, label, category: 'terminal', scope: 'terminal', defaultChord,
    ...(defaultChordOther !== undefined && { defaultChordOther }),
    releaseFromTerminal: false, releaseInTui: false, forwardFromWebview: false,
  });
}

const TERMINAL_ENTRIES: readonly ShortcutCatalogEntry[] = [
  // Ctrl+C stays the interrupt key off macOS, so copy takes Shift there.
  terminalAction('terminal-copy', 'Copy Selection', 'mod+c', 'mod+shift+c'),
  terminalAction('terminal-paste', 'Paste', 'mod+v'),
  // Linux terminals paste with Ctrl+Shift+V; Windows Terminal answers to both.
  terminalAction('terminal-paste-alternate', 'Paste (second key)', null, 'mod+shift+v'),
  // ⌘K on macOS, where Ctrl+K stays readline's kill-line. A two-step key may start with it (D-250).
  terminalAction('terminal-clear', 'Clear Terminal', 'mod+k'),
  // Sends Escape then Return, which agent prompts read as a new line.
  terminalAction('terminal-newline', 'New Line in an Agent Prompt', 'shift+Enter'),
];

const digits = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;
const panelEntries = digits.map(digit => entry({
  id: `panel-tab-${digit}`,
  label: `Switch to tab ${digit}`,
  category: 'tabs',
  scope: 'session',
  defaultChord: `mod+shift+${digit}`,
  releaseInTui: true,
}));
const switchEntries = digits.map(digit => nav({
  id: `switch-session-${digit}`,
  label: `Switch to pane ${digit}`,
  category: 'session',
  scope: 'app',
  defaultChord: `mod+${digit}`,
}));
/**
 * macOS Control+digit and, elsewhere, Alt+digit, as GNOME Terminal switches its tabs. Full-screen
 * programs keep them (vim's Ctrl+6, tmux's and WeeChat's Alt+digit); an agent's prompt gives them up.
 */
const groupEntries = (['all', ...digits] as const).map(slot => nav({
  id: `switch-group-${slot}`,
  label: slot === 'all' ? 'Switch to All or No group' : `Switch to group ${slot}`,
  category: 'navigation',
  scope: 'app',
  defaultChord: `ctrl+${slot === 'all' ? '0' : slot}`,
  defaultChordOther: `alt+${slot === 'all' ? '0' : slot}`,
  dynamicSlot: 'session-group',
  releaseInTui: 'agents',
}));
/** Custom commands take mod+alt+7, 8, 9 and 0; 3 to 6 belong to the built-in agents. */
export const CUSTOM_COMMAND_KEYS = ['7', '8', '9', '0'] as const;
const customSlots: readonly CustomSlot[] = ['0', '1', '2', '3'];
const customEntries = customSlots.map((slot, index) => entry({
  id: `add-tool-custom-${slot}`,
  label: `Add custom tool ${index + 1}`,
  category: 'tools',
  scope: 'session',
  defaultChord: `mod+alt+${CUSTOM_COMMAND_KEYS[index]}`,
  dynamicSlot: 'custom-command',
  releaseInTui: true,
}));

export const KEYBOARD_SHORTCUT_CATALOG = [
  ...APP_ENTRIES,
  ...SESSION_ENTRIES,
  ...SCROLL_ENTRIES,
  ...CONTROLLER_ENTRIES,
  ...TERMINAL_ENTRIES,
  ...panelEntries,
  ...switchEntries,
  ...groupEntries,
  ...customEntries,
  entry({ id: 'open-add-tool', label: 'Open Add Tool menu', category: 'tabs', scope: 'session-panels', defaultChord: 'mod+t' }),
  entry({ id: 'run-dev-server', label: 'Run Dev Server', category: 'tools', scope: 'session-panels', defaultChord: 'mod+shift+d' }),
  entry({ id: 'usage-download', label: 'Download usage image', category: 'tools', scope: 'usage', defaultChord: 'mod+s', forwardFromWebview: false }),
  entry({ id: 'usage-share', label: 'Share usage image', category: 'tools', scope: 'usage', defaultChord: 'mod+shift+s', releaseFromTerminal: false, forwardFromWebview: false }),
] satisfies readonly ShortcutCatalogEntry[];

/**
 * Defaults that changed in the VS Code keymap (D-236), named in the one-time
 * notice existing users see. `before` is the old default (one chord on every
 * platform, since the old keymap had no per-platform keys).
 */
export const MOVED_DEFAULT_KEYS: ReadonlyArray<{ ids: readonly KeyboardShortcutId[]; label: string; before: readonly string[] }> = [
  { ids: ['cycle-tab-prev-a', 'cycle-tab-next-d'], label: 'Previous / next tab', before: ['mod+a', 'mod+d'] },
  { ids: ['toggle-detail-panel'], label: 'Toggle right panel', before: ['mod+shift+b'] },
  { ids: ['zoom-toggle'], label: 'Maximize (was Zoom)', before: ['mod+shift+z'] },
  { ids: ['focus-sidebar'], label: 'Focus sidebar', before: ['mod+shift+e'] },
  { ids: ['open-shortcut-settings'], label: 'Keyboard Shortcuts', before: ['mod+alt+/'] },
  { ids: ['git-merge-to-main'], label: 'Git: Merge to Main', before: ['mod+shift+m'] },
];

const catalogById = new Map<string, ShortcutCatalogEntry>(
  KEYBOARD_SHORTCUT_CATALOG.map(catalogEntry => [catalogEntry.id, catalogEntry]),
);

export function getCatalogEntry(id: string): ShortcutCatalogEntry | undefined {
  return catalogById.get(id);
}

/** The entry's default binding on `platform`, canonical, or null when it has none. */
export function defaultChordFor(
  catalogEntry: Pick<ShortcutCatalogEntry, 'defaultChord' | 'defaultChordOther'>,
  platform: KeyPlatform,
): string | null {
  const raw = platform === 'other' && catalogEntry.defaultChordOther !== undefined
    ? catalogEntry.defaultChordOther
    : catalogEntry.defaultChord;
  if (raw === null) return null;
  const parsed = parseChord(raw);
  return parsed.ok ? chordForPlatform(parsed.chord, platform) : null;
}

/**
 * Maps a project environment (`macos` | `windows` | `linux` | `wsl`) or a
 * Node `process.platform` value onto the platform ids used by `platforms`.
 */
export function normalizeEnvironmentPlatform(platform: string): string {
  if (platform === 'macos') return 'darwin';
  if (platform === 'windows') return 'win32';
  return platform;
}

export function isDynamicShortcutId(id: string): id is `terminal-shortcut-${string}` {
  return id.startsWith('terminal-shortcut-');
}

export function isTerminalActionId(id: string): id is TerminalActionId {
  return TERMINAL_ACTION_IDS.some(actionId => actionId === id);
}

export function scopesOverlap(left: ShortcutScope, right: ShortcutScope): boolean {
  return !(
    (left === 'session-panels' && right === 'usage')
    || (left === 'usage' && right === 'session-panels')
  );
}
