import type { SessionInstructionMode } from './sessionProfile';
import type { DeviceSettings } from './devices';
import type { TerminalOptionAsMeta } from '../terminal/terminalKeyPolicy';
import type { BrowserSettings } from './browser';
import type { MachineHealthSettings } from './machineHealth';
import type { NotifySettings } from './notify';
import type { CustomCommandResume } from './customCommandResume';
import type { CustomLink } from './customLinks';
import type { MachineMarkOverrides } from '../utils/machineMarks';
import type { RemoteDaemonConfig } from './remoteDaemon';
import type { PaneChatAgent } from './paneChat';
import type { VoiceDictationLanguage, VoiceTranscriptionMode } from './voiceTranscription';
import type { BackgroundActivityProfile } from './backgroundActivity';
import type { WorktreeFileSyncEntry } from './worktreeFileSync';
import type { ApnsCredentialConfig, SharedCredentialId, SharedCredentialMeta } from './sharedCredentials';
import type { AppearanceMode, ThemeChoice } from './appearance';
import type { AnalyticsEnvironment } from './analyticsEnvironment';
import type { KeyboardShortcutOverrides } from '../utils/keyboardBindings';
import type { SessionRetention } from './orchestrationSession';

export const PERMISSION_MODES = ['ignore', 'auto', 'approve'] as const;
export type PermissionMode = typeof PERMISSION_MODES[number];

export interface TerminalShortcut {
  id: string;
  label: string;
  key: string;
  text: string;
  enabled: boolean;
}

export interface CustomCommand {
  resume?: CustomCommandResume | null;
  name: string;
  command: string;
}

type TerminalPowerMode = 'performance' | 'batterySaver';

/**
 * What Pane's environment says about analytics. 'opted-out': DO_NOT_TRACK or RUNPANE_TELEMETRY_DISABLED is set.
 * 'development': Pane runs from source or with CI set, so it is a test launch.
 * 'asking': the login shell, which may set them, hasn't answered yet; 'unanswered': it never did. Only 'allowed' sends.
 */
export type EnvironmentOptOut = 'opted-out' | 'development' | 'allowed' | 'asking' | 'unanswered';

export interface AnalyticsIdentity {
  distinctId: string;
  // The desktop id stored before this launch, when one was stored.
  previousDistinctId?: string;
  identitySource: 'email' | 'github' | 'git_name' | 'posthog' | 'anonymous';
  installId?: string;
  appVersion?: string;
  platform?: string;
  electronVersion?: string;
  /** Where Pane runs (CI, container, display); sent as event context, never saved. */
  environment?: AnalyticsEnvironment;
  webDistinctId?: string;
  webAttributionPresent?: boolean;
  isFirstLaunch?: boolean;
  previousVersion?: string | null;
  githubUsername?: string;
  githubEmail?: string;
  gitEmail?: string;
  gitEmailHash?: string;
  gitUserName?: string;
}

export type HtmlFileOpenMode = 'preview' | 'source';

/** Settings > General > When I quit Pane. */
export type QuitBehavior = 'ask' | 'keep-running' | 'stop-agents';

/** Why config.json can't be read now. */
export interface SettingsFileProblem {
  path: string;
  /** The error text, such as where the JSON stops making sense. */
  reason: string;
  /** Pane has not read the file since it started, so it runs with default settings. */
  neverRead: boolean;
}

export type UsageLimitMode = 'ask' | 'auto' | 'off';

/**
 * The settings both processes read: the renderer's whole view of the config.
 * Main adds the fields only it reads in main/src/types/config.ts.
 */
export interface AppConfig {
  // Chat tabs (Claude and Codex over ACP, no terminal). On for a fresh install; see ConfigManager.
  chatTabsEnabled?: boolean;
  /** Offer the agent's predicted follow-up in an empty chat box. On by default. */
  chatPromptSuggestions?: boolean;
  /** Settings > Devices (docs/DEVICES.md). */
  devices?: Partial<DeviceSettings>;
  /** Settings > Browser. */
  browser?: Partial<BrowserSettings>;
  verbose?: boolean;
  anthropicApiKey?: string;
  openaiApiKey?: string;
  falApiKey?: string;
  openRouterApiKey?: string;
  deepgramApiKey?: string;
  apns?: ApnsCredentialConfig;
  /** When and where each shared key was last set or cleared. A record without a value means cleared. */
  sharedCredentials?: Partial<Record<SharedCredentialId, SharedCredentialMeta>>;
  voiceTranscriptionMode?: VoiceTranscriptionMode;
  /** Live dictation's language; absent means Multilingual. */
  voiceDictationLanguage?: VoiceDictationLanguage;
  // Legacy fields for backward compatibility
  gitRepoPath?: string;
  systemPromptAppend?: string;
  // Custom claude executable path (for when it's not in PATH)
  claudeExecutablePath?: string;
  // Permission mode for all sessions
  defaultPermissionMode?: PermissionMode;
  // Default model for new sessions
  defaultModel?: string;
  // Default agent used by the global Pane Chat orchestrator terminal
  defaultOrchestratorAgent?: PaneChatAgent;
  // Open IDE command for every project without its own, e.g. `idea .`
  defaultIdeCommand?: string;
  defaultSessionCommand?: string;
  defaultSessionResume?: CustomCommandResume | null;
  defaultSessionProfile?: string;
  defaultSessionInstructionMode?: SessionInstructionMode;
  defaultSessionPinned?: boolean;
  // Auto-check for updates
  autoCheckUpdates?: boolean;
  // Start Pane automatically when the user logs in
  autoStartOnBoot?: boolean;
  /** What quitting does, and closing the last window on Windows and Linux (default ask). */
  quitBehavior?: QuitBehavior;
  // Master toggle: prevent idle sleep while Pane sessions are active
  keepAwakeWhileSessionsActive?: boolean;
  // Under the master toggle: hold keep-awake on AC power (default on) and on battery (default off)
  keepAwakeWhilePluggedIn?: boolean;
  keepAwakeOnBattery?: boolean;
  // When Pane pauses its own background checks (ports, usage) while nobody is looking (default balanced)
  backgroundActivity?: BackgroundActivityProfile;
  // Ports list: send HEAD / to each listener to tell web servers apart (default on), except on
  // these ports and ranges, e.g. "5173, 9000-9100" (parsePortRanges, shared/types/portProbes.ts)
  portProbesEnabled?: boolean;
  portProbeExcludedPorts?: string;
  // Pause: selecting a paused Pane or Session chat resumes it (default off)
  resumePausedOnOpen?: boolean;
  // Machine health thresholds and switches (defaults in MACHINE_HEALTH_DEFAULTS, shared/types/machineHealth.ts)
  machineHealth?: MachineHealthSettings;
  // Pause Panes nobody has used for autoPauseAfterHours (default on, 48 hours; whole hours 1 to 720)
  autoPauseEnabled?: boolean;
  autoPauseAfterHours?: number;
  // Days Pane keeps archived Session folders and Pane-owned scratch before deleting them (default ARCHIVE_RETENTION_DAYS)
  archiveRetentionDays?: number;
  // Under the same switch: stop a chat tab's agent after this many idle minutes (default 30; whole minutes 5 to 1440)
  chatIdleReleaseMinutes?: number;
  // Snooze and one-time triggers: the time a day lands on ("tomorrow", "fri"), in minutes after midnight (default 540, 9:00 AM)
  snoozeMorningMinutes?: number;
  // Theme preference
  appearanceMode?: AppearanceMode;
  theme?: ThemeChoice;
  systemLightTheme?: ThemeChoice;
  systemDarkTheme?: ThemeChoice;
  // Opt-in high contrast mode: raises muted chrome text to AAA and the terminal's
  // minimumContrastRatio so dim CLI output stays legible
  highContrast?: boolean;
  // Floating glass (palette, menus, dialogs, toasts) draws solid; the system's
  // Reduce transparency setting does the same where Chromium reports it
  reduceTransparency?: boolean;
  // UI scale factor (0.75 to 1.5, default 1.0)
  uiScale?: number;
  // Notification settings
  notifications?: {
    playSound: boolean;
    enabled: boolean;
  };
  // Pane Notify settings; absent fields take DEFAULT_NOTIFY_SETTINGS
  notify?: Partial<NotifySettings>;
  // Additional paths to add to PATH environment variable
  additionalPaths?: string[];
  // Session creation preferences
  sessionCreationPreferences?: {
    sessionCount?: number;
    toolType?: 'claude' | 'none';
    selectedTools?: {
      claude?: boolean;
    };
    claudeConfig?: {
      model?: 'auto' | 'sonnet' | 'opus' | 'haiku';
      permissionMode?: PermissionMode;
      ultrathink?: boolean;
    };
    showAdvanced?: boolean;
    startPinned?: boolean;
    baseBranch?: string;
  };
  // Pane commit footer setting (enabled by default)
  enableCommitFooter?: boolean;
  // Inject Pane's git committer identity (GIT_COMMITTER_NAME/EMAIL) into commits
  // made through Pane (enabled by default). Applies to newly spawned terminals
  // and commands only — already-running processes keep their launch-time env.
  gitAttributionEnabled?: boolean;
  // Agent-facing Pane context
  agentContext?: {
    /** Publish Pane instructions and scoped Notes into repository instruction files (off by default; edits the repo). */
    managedAgentsMd?: boolean;
    /** Register Pane's MCP server with the user-level Claude Code, Codex, and Cursor configs. */
    registerMcp?: boolean;
    /** Toolsets the registered server serves (`runpane mcp --toolsets`); core when absent. */
    mcpToolsets?: string[];
    /** Install Pane's managed skill in the user's home skill folders (default on). */
    homeSkill?: boolean;
    /** Agent-context defaults already applied to this config; see configManager migrations. */
    defaultsVersion?: number;
    /** Retry removal of Pane's old AGENTS.md blocks until saved repositories are available. */
    cleanupPending?: boolean;
  };
  // Use interactive mode for Claude CLI (persistent process with stdin instead of spawn-per-message)
  useInteractiveMode?: boolean;
  // Route PTY spawns through an isolated ptyHost UtilityProcess for crash isolation.
  // On by default on Windows. Requires app restart; the supervisor is forked once at `app.whenReady`.
  usePtyHost?: boolean;
  // Experimental: show Mission Control, the grid of every agent pane (off by default).
  missionControlEnabled?: boolean;
  // Experimental: show Notes tabs and give agents their scoped notes (off by default).
  notesEnabled?: boolean;
  // Experimental: Session Groups' tiles, pages and drag (off by default, D-673). Stored groups stay when it is off.
  sessionGroupsEnabled?: boolean;
  // Experimental: save Sessions to an organization (off by default). Only for this computer, since it publishes what is on it.
  paneCloudEnabled?: boolean;
  // The service Pane Cloud signs in to; empty until someone enters one.
  paneCloudService?: string;
  // Experimental: Sessions run their workers with Pane's own commands (off by default, D-807).
  sessionWorkersEnabled?: boolean;
  // Experimental: the same in the Sessions created before it was turned on (off by default). Counts only while sessionWorkersEnabled is on.
  sessionWorkersInExistingEnabled?: boolean;
  // Experimental, Mac only: a phone linked with Full access may show and use this Mac's screen (off by default, D-758).
  remoteScreenEnabled?: boolean;
  // Experimental, Mac only: the person's own linked computers may do the same (off by default).
  remoteScreenComputersEnabled?: boolean;
  // To-dos is removed (docs/TODOS.md), so this turns nothing on. Kept as saved, so an older Pane opens as it was left.
  todosEnabled?: boolean;
  // Experimental: Auto-continue Sessions (docs/SESSIONS.md#auto-continue): Pane starts an orchestrator's next turn. Absent follows AUTO_CONTINUE_DEFAULT.
  autoContinueSessions?: boolean;
  // Experimental: Profiles (T-63, docs/CHAT_TABS.md#profiles-switch): Pane's own Agent Farm everywhere and its telemetry switch. Turned on once for every install; see ConfigManager. Not the removed engine's profilesEnabled.
  sessionProfilesEnabled?: boolean;
  // Claude tabs Pane starts ask their permission and plan prompts in Notify and on the phone too (on when absent).
  answerPromptsFromPane?: boolean;
  usageLimitMode?: UsageLimitMode;
  usageLimitFallbacks?: PaneChatAgent[];
  usageLimitReturn?: UsageLimitMode;
  // Settings › AI & Agents: Pane's Agent Farm saves launch telemetry under <PANE_DIR>/agent-farm/telemetry on this computer (off when absent).
  agentFarmTelemetry?: boolean;
  // Profiles pinned in the Profiles tab (`plugin/profile`), shown first there and in New Session (T-63).
  pinnedProfiles?: string[];
  // What a click on an .html file in Explorer opens: the browser preview (default when absent) or its source
  htmlFileOpenMode?: HtmlFileOpenMode;
  // Set only on config sent to the renderer: config.json can't be read. Never saved.
  settingsFileProblem?: SettingsFileProblem;
  // PostHog analytics settings
  analytics?: {
    enabled: boolean;
    // Set only on config sent to the renderer: the environment holds analytics off. Never saved.
    disabledByEnvironment?: Exclude<EnvironmentOptOut, 'allowed'>;
    posthogApiKey?: string;
    posthogHost?: string;
    installId?: string;
    distinctId?: string;
    identitySource?: AnalyticsIdentity['identitySource'];
    githubUsername?: string;
    githubEmail?: string;
    gitEmail?: string;
    gitEmailHash?: string;
    gitUserName?: string;
  };
  // User-defined custom commands for the Add Tool picker
  customCommands?: CustomCommand[];
  // Terminal text matching a pattern opens a link, e.g. issue keys opening the issue tracker
  customLinks?: CustomLink[];
  // Terminal shortcuts — hotkey-triggered clipboard paste snippets
  terminalShortcuts?: TerminalShortcut[];
  // Whether Pane intercepts application keyboard shortcuts
  keyboardShortcutsEnabled?: boolean;
  // Changed keys, by catalog id (shared/constants/keyboardShortcuts.ts). A missing id
  // follows the default, null unassigns it, and an update replaces the whole map ({} resets all).
  keyboardShortcutOverrides?: KeyboardShortcutOverrides;
  // 'pending' until the person dismisses the one-time notice of keys the VS Code keymap moved.
  keymapNotice?: 'pending' | 'seen';
  // Whether the Search shortcut (open-command-palette) remains active when other shortcuts are disabled
  commandPaletteShortcutEnabled?: boolean;
  // ↑/↓ on a chat Session row in the sidebar shows that Session at once (default on, T-87)
  arrowKeysOpenSessions?: boolean;
  // Whether the terminal answers kitty keyboard protocol requests (CSI = | ? | > | < u)
  kittyKeyboardEnabled?: boolean;
  // Which Option keys act as Meta in a terminal on macOS ('off' when absent; ignored on other platforms)
  terminalOptionAsMeta?: TerminalOptionAsMeta;
  // Whether Ctrl+C copies selected terminal text on Windows instead of interrupting (on when absent; ignored on other platforms)
  terminalCtrlCCopiesSelection?: boolean;
  // Whether selecting terminal text copies it at once instead of offering the selection popover (off when absent)
  terminalCopyOnSelect?: boolean;
  // Ask before closing a terminal tab with running programs (on when absent).
  terminalConfirmClose?: boolean;
  // Whether typing @ in a terminal opens the picker for another terminal's scrollback (on when absent)
  terminalReferencesEnabled?: boolean;
  // Worktree file sync — files/dirs to copy from main repo into new worktrees
  worktreeFileSync?: WorktreeFileSyncEntry[];
  // Preferred shell for Windows terminals
  preferredShell?: 'auto' | 'gitbash' | 'powershell' | 'pwsh' | 'cmd';
  // Terminal rendering/power behavior
  terminalPowerMode?: TerminalPowerMode;
  // Self-hosted remote daemon settings and saved client profiles
  remoteDaemon?: RemoteDaemonConfig;
  /** Machine marks chosen on this computer only (D-252), keyed by `machineMarkKey`. Absent: automatic. */
  machineMarks?: MachineMarkOverrides;
  terminalFontFamily?: string;
  terminalFontSize?: number;
}

export type PreferredShell = NonNullable<AppConfig['preferredShell']>;
export type PreferredTerminalPowerMode = NonNullable<AppConfig['terminalPowerMode']>;

/** `config:update` as the renderer sends it. */
export interface UpdateConfigRequest {
  browser?: Partial<BrowserSettings>;
  verbose?: boolean;
  anthropicApiKey?: string;
  openaiApiKey?: string;
  falApiKey?: string;
  openRouterApiKey?: string;
  deepgramApiKey?: string;
  apns?: ApnsCredentialConfig;
  voiceTranscriptionMode?: VoiceTranscriptionMode;
  /** Live dictation's language; absent means Multilingual. */
  voiceDictationLanguage?: VoiceDictationLanguage;
  claudeExecutablePath?: string;
  systemPromptAppend?: string;
  defaultPermissionMode?: PermissionMode;
  defaultModel?: string;
  defaultOrchestratorAgent?: PaneChatAgent;
  chatTabsEnabled?: boolean;
  chatPromptSuggestions?: boolean;
  autoCheckUpdates?: boolean;
  autoStartOnBoot?: boolean;
  quitBehavior?: QuitBehavior;
  keepAwakeWhileSessionsActive?: boolean;
  keepAwakeWhilePluggedIn?: boolean;
  keepAwakeOnBattery?: boolean;
  backgroundActivity?: AppConfig['backgroundActivity'];
  portProbesEnabled?: AppConfig['portProbesEnabled'];
  portProbeExcludedPorts?: AppConfig['portProbeExcludedPorts'];
  resumePausedOnOpen?: boolean;
  machineHealth?: MachineHealthSettings;
  autoPauseEnabled?: boolean;
  autoPauseAfterHours?: number;
  archiveRetentionDays?: number;
  chatIdleReleaseMinutes?: number;
  snoozeMorningMinutes?: number;
  theme?: AppConfig['theme'];
  appearanceMode?: AppearanceMode;
  systemLightTheme?: ThemeChoice;
  systemDarkTheme?: ThemeChoice;
  highContrast?: boolean;
  reduceTransparency?: boolean;
  uiScale?: number;
  notifications?: AppConfig['notifications'];
  notify?: Partial<NotifySettings>;
  additionalPaths?: string[];
  sessionCreationPreferences?: AppConfig['sessionCreationPreferences'];
  enableCommitFooter?: boolean;
  gitAttributionEnabled?: boolean;
  agentContext?: AppConfig['agentContext'];
  useInteractiveMode?: boolean;
  usePtyHost?: boolean;
  // Experimental: show Mission Control, the grid of every agent pane (off by default).
  missionControlEnabled?: boolean;
  // Experimental: show Notes tabs and give agents their scoped notes (off by default).
  notesEnabled?: boolean;
  // Experimental: Session Groups' tiles, pages and drag (off by default, D-673). Stored groups stay when it is off.
  sessionGroupsEnabled?: boolean;
  paneCloudEnabled?: boolean;
  paneCloudService?: string;
  // Experimental: Sessions run their workers with Pane's own commands (off by default, D-807).
  sessionWorkersEnabled?: boolean;
  // Experimental: the same in the Sessions created before it was turned on (off by default). Counts only while sessionWorkersEnabled is on.
  sessionWorkersInExistingEnabled?: boolean;
  // Experimental, Mac only: a phone linked with Full access may show and use this Mac's screen (off by default, D-758).
  remoteScreenEnabled?: boolean;
  // Experimental, Mac only: the person's own linked computers may do the same (off by default).
  remoteScreenComputersEnabled?: boolean;
  // To-dos is removed (docs/TODOS.md), so this turns nothing on. Kept as saved, so an older Pane opens as it was left.
  todosEnabled?: boolean;
  // Experimental: Auto-continue Sessions (docs/SESSIONS.md#auto-continue): Pane starts an orchestrator's next turn. Absent follows AUTO_CONTINUE_DEFAULT.
  autoContinueSessions?: boolean;
  // Experimental: Profiles (T-63, docs/CHAT_TABS.md#profiles-switch): Pane's own Agent Farm everywhere and its telemetry switch. Turned on once for every install; see ConfigManager. Not the removed engine's profilesEnabled.
  sessionProfilesEnabled?: boolean;
  // Claude tabs Pane starts ask their permission and plan prompts in Notify and on the phone too (on when absent).
  answerPromptsFromPane?: boolean;
  usageLimitMode?: UsageLimitMode;
  usageLimitFallbacks?: PaneChatAgent[];
  usageLimitReturn?: UsageLimitMode;
  // Settings › AI & Agents: Pane's Agent Farm saves launch telemetry under <PANE_DIR>/agent-farm/telemetry on this computer (off when absent).
  agentFarmTelemetry?: boolean;
  // Profiles pinned in the Profiles tab (`plugin/profile`), shown first there and in New Session (T-63).
  pinnedProfiles?: string[];
  // What a click on an .html file in Explorer opens: the browser preview (default when absent) or its source
  htmlFileOpenMode?: HtmlFileOpenMode;
  analytics?: AppConfig['analytics'];
  customCommands?: CustomCommand[];
  customLinks?: CustomLink[];
  defaultIdeCommand?: string;
  defaultSessionCommand?: string;
  defaultSessionResume?: CustomCommandResume | null;
  defaultSessionProfile?: string;
  defaultSessionInstructionMode?: SessionInstructionMode;
  defaultSessionPinned?: boolean;
  terminalShortcuts?: TerminalShortcut[];
  keyboardShortcutsEnabled?: boolean;
  // Changed keys, by catalog id (shared/constants/keyboardShortcuts.ts). A missing id
  // follows the default, null unassigns it, and an update replaces the whole map ({} resets all).
  keyboardShortcutOverrides?: KeyboardShortcutOverrides;
  // 'pending' until the person dismisses the one-time notice of keys the VS Code keymap moved.
  keymapNotice?: 'pending' | 'seen';
  commandPaletteShortcutEnabled?: boolean;
  // ↑/↓ on a chat Session row in the sidebar shows that Session at once (default on, T-87)
  arrowKeysOpenSessions?: boolean;
  kittyKeyboardEnabled?: boolean;
  terminalOptionAsMeta?: TerminalOptionAsMeta;
  terminalCtrlCCopiesSelection?: boolean;
  terminalCopyOnSelect?: boolean;
  terminalConfirmClose?: boolean;
  terminalReferencesEnabled?: boolean;
  worktreeFileSync?: WorktreeFileSyncEntry[];
  preferredShell?: PreferredShell;
  terminalPowerMode?: PreferredTerminalPowerMode;
  // Self-hosted remote daemon settings and saved client profiles
  remoteDaemon?: RemoteDaemonConfig;
  terminalFontFamily?: string;
  terminalFontSize?: number;
  // How many entries each Session keeps before the oldest are dropped
  retention?: Partial<SessionRetention>;
  machineMarks?: MachineMarkOverrides;
}
