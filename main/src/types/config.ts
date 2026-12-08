import type { DeviceSettings } from '../../../shared/types/devices';
import type { TerminalOptionAsMeta } from '../../../shared/terminal/terminalKeyPolicy';
import type { BrowserSettings } from '../../../shared/types/browser';
import type { MachineHealthSettings } from '../../../shared/types/machineHealth';
import type { PaneLoginMeta, PaneSecretMeta, PaneSecretReferenceMeta } from '../services/paneSecrets';
import type { NotifySettings } from '../../../shared/types/notify';
import type { CustomCommandResume } from '../../../shared/types/customCommandResume';
import type { CustomLink } from '../../../shared/types/customLinks';
import type { LeaderboardConfig } from '../../../shared/types/leaderboard';
import type { MachineMarkOverrides } from '../../../shared/utils/machineMarks';
import type { RemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import type { WorkspaceAccessConfig } from '../../../shared/types/workspaceAccess';
import type { PaneChatAgent } from '../../../shared/types/paneChat';
import type { VoiceDictationLanguage, VoiceTranscriptionMode } from '../../../shared/types/voiceTranscription';
import type { BackgroundActivityProfile } from '../../../shared/types/backgroundActivity';
import type { WorktreeFileSyncEntry } from '../../../shared/types/worktreeFileSync';
import type { ApnsCredentialConfig, SharedCredentialId, SharedCredentialMeta } from '../../../shared/types/sharedCredentials';
import type { AppearanceMode, ThemeChoice } from '../../../shared/types/appearance';
import type { AnalyticsEnvironment } from '../../../shared/types/analyticsEnvironment';
import type { KeyboardShortcutOverrides } from '../../../shared/utils/keyboardBindings';
import type { SessionRetention } from '../../../shared/types/orchestrationSession';

interface TerminalShortcut {
  id: string;
  label: string;
  key: string;
  text: string;
  enabled: boolean;
}

interface CustomCommand {
  resume?: CustomCommandResume | null;
  name: string;
  command: string;
}

type TerminalPowerMode = 'performance' | 'batterySaver';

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

type HtmlFileOpenMode = 'preview' | 'source';

export interface AppConfig {
  // Chat tabs (Claude and Codex over ACP, no terminal). On for a fresh install; see ConfigManager.
  chatTabsEnabled?: boolean;
  /** Settings > Devices (docs/DEVICES.md). */
  devices?: Partial<DeviceSettings>;
  /** Settings > Browser. */
  browser?: Partial<BrowserSettings>;
  /** Experimental: Autopilot, one always-running agent above every Session (needs chat tabs). */
  autopilotEnabled?: boolean;
  verbose?: boolean;
  anthropicApiKey?: string;
  openaiApiKey?: string;
  falApiKey?: string;
  openRouterApiKey?: string;
  deepgramApiKey?: string;
  apns?: ApnsCredentialConfig;
  /** When and where each shared key was last set or cleared. A record without a value means cleared. */
  sharedCredentials?: Partial<Record<SharedCredentialId, SharedCredentialMeta>>;
  /** Pane secrets index by `<project>/<NAME>`: when and where each was set or deleted. Values live in the OS store, never here. */
  paneSecrets?: Record<string, PaneSecretMeta>;
  /** 1Password references by `<project>/<NAME>`. Addresses only: their values exist only in leases. */
  paneSecretReferences?: Record<string, PaneSecretReferenceMeta>;
  /** Typed logins by `<project>/<NAME>` and their sites. The stored value holds the sites too, and a fill needs both to agree. */
  paneLogins?: Record<string, PaneLoginMeta>;
  /** Lease length per secret project, in ms (default 24 h). */
  secretLeaseLengths?: Record<string, number>;
  /** The 1Password vault "Move to 1Password" writes into. */
  onePasswordMoveVault?: string;
  voiceTranscriptionMode?: VoiceTranscriptionMode;
  /** Live dictation's language; absent means Multilingual. */
  voiceDictationLanguage?: VoiceDictationLanguage;
  // Legacy fields for backward compatibility
  gitRepoPath?: string;
  systemPromptAppend?: string;
  runScript?: string[];
  // Custom claude executable path (for when it's not in PATH)
  claudeExecutablePath?: string;
  // Permission mode for all sessions
  defaultPermissionMode?: 'approve' | 'ignore';
  // Default model for new sessions
  defaultModel?: string;
  // Default agent used by the global Pane Chat orchestrator terminal
  defaultOrchestratorAgent?: PaneChatAgent;
  // Open IDE command for every project without its own, e.g. `idea .`
  defaultIdeCommand?: string;
  defaultSessionCommand?: string;
  defaultSessionResume?: CustomCommandResume | null;
  defaultSessionProfile?: string;
  defaultSessionPinned?: boolean;
  // Auto-check for updates
  autoCheckUpdates?: boolean;
  // Start Pane automatically when the user logs in
  autoStartOnBoot?: boolean;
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
  /** Epoch ms `machineHealth.notifications` last changed, on the machine where the person changed it; shared with it. Absent: 0. */
  machineHealthNotificationsChangedAt?: number;
  // Pause Panes nobody has used for autoPauseAfterHours (default on, 48 hours; whole hours 1 to 720)
  autoPauseEnabled?: boolean;
  autoPauseAfterHours?: number;
  // Days Pane keeps archived Session folders and Pane-owned scratch before deleting them (default ARCHIVE_RETENTION_DAYS)
  archiveRetentionDays?: number;
  // Under the same switch: stop a chat tab's agent after this many idle minutes (default 30; whole minutes 5 to 1440)
  chatIdleReleaseMinutes?: number;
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
  /** Epoch ms `notify.enabled` last changed, on the machine where the person changed it; shared with it. Absent: 0. */
  notifyEnabledChangedAt?: number;
  /** Epoch ms `notify.cardsOn` last changed, on the machine where the person changed it; shared with it. Absent: 0. */
  notifyCardsOnChangedAt?: number;
  /** This Pane install's id, which other machines know it by (as "Show cards on" names it). Created on first start. */
  machineId?: string;
  // Dev mode for debugging
  devMode?: boolean;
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
      permissionMode?: 'ignore' | 'approve';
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
  // Entries each Session keeps before the oldest are dropped; a missing value uses the default
  retention?: Partial<SessionRetention>;
  // Experimental: show Mission Control, the grid of every agent pane (off by default).
  missionControlEnabled?: boolean;
  // Experimental: show Notes tabs and give agents their scoped notes (off by default).
  notesEnabled?: boolean;
  // Experimental: To-dos (docs/TODOS.md), every screen, `runpane todos`, the supervisor and the agents' To-dos instructions (off by default).
  todosEnabled?: boolean;
  // Experimental: Profiles (T-63, docs/CHAT_TABS.md#profiles-switch): Pane's own Agent Farm everywhere and its telemetry switch (off by default). Not the removed engine's profilesEnabled.
  sessionProfilesEnabled?: boolean;
  // Claude tabs Pane starts ask their permission and plan prompts in Notify and on the phone too (on when absent).
  answerPromptsFromPane?: boolean;
  // Settings › AI & Agents: Pane's Agent Farm saves launch telemetry under <PANE_DIR>/agent-farm/telemetry on this computer (off when absent).
  agentFarmTelemetry?: boolean;
  // Profiles pinned in the Profiles tab (`plugin/profile`), shown first there and in New Session (T-63).
  pinnedProfiles?: string[];
  // Set once Notify has shown the one-time note about Claude prompts.
  claudePromptsNoteShown?: boolean;
  // What a click on an .html file in Explorer opens: the browser preview (default when absent) or its source
  htmlFileOpenMode?: HtmlFileOpenMode;
  // PostHog analytics settings
  analytics?: {
    enabled: boolean;
    // Set only on config sent to the renderer: DO_NOT_TRACK or RUNPANE_TELEMETRY_DISABLED turned analytics off. Never saved.
    disabledByEnvironment?: boolean;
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
  // Codeless remote access over Tailscale (runpane workspace and desktop remote mode)
  workspaces?: WorkspaceAccessConfig;
  terminalFontFamily?: string;
  terminalFontSize?: number;
  // Leaderboard opt-in and cached state
  leaderboard?: LeaderboardConfig;
}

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
  defaultPermissionMode?: 'approve' | 'ignore';
  defaultModel?: string;
  defaultOrchestratorAgent?: PaneChatAgent;
  defaultIdeCommand?: string;
  defaultSessionCommand?: string;
  defaultSessionResume?: CustomCommandResume | null;
  defaultSessionProfile?: string;
  defaultSessionPinned?: boolean;
  autoCheckUpdates?: boolean;
  autoStartOnBoot?: boolean;
  keepAwakeWhileSessionsActive?: boolean;
  keepAwakeWhilePluggedIn?: boolean;
  keepAwakeOnBattery?: boolean;
  backgroundActivity?: BackgroundActivityProfile;
  portProbesEnabled?: boolean;
  portProbeExcludedPorts?: string;
  resumePausedOnOpen?: boolean;
  machineHealth?: MachineHealthSettings;
  autoPauseEnabled?: boolean;
  autoPauseAfterHours?: number;
  archiveRetentionDays?: number;
  chatIdleReleaseMinutes?: number;
  appearanceMode?: AppearanceMode;
  theme?: ThemeChoice;
  systemLightTheme?: ThemeChoice;
  systemDarkTheme?: ThemeChoice;
  highContrast?: boolean;
  reduceTransparency?: boolean;
  uiScale?: number;
  notifications?: {
    playSound: boolean;
    enabled: boolean;
  };
  // Pane Notify settings; absent fields take DEFAULT_NOTIFY_SETTINGS
  notify?: Partial<NotifySettings>;
  devMode?: boolean;
  additionalPaths?: string[];
  sessionCreationPreferences?: {
    sessionCount?: number;
    toolType?: 'claude' | 'none';
    selectedTools?: {
      claude?: boolean;
    };
    claudeConfig?: {
      model?: 'auto' | 'sonnet' | 'opus' | 'haiku';
      permissionMode?: 'ignore' | 'approve';
      ultrathink?: boolean;
    };
    showAdvanced?: boolean;
    startPinned?: boolean;
    baseBranch?: string;
  };
  enableCommitFooter?: boolean;
  gitAttributionEnabled?: boolean;
  agentContext?: AppConfig['agentContext'];
  // Use interactive mode for Claude CLI (persistent process with stdin instead of spawn-per-message)
  useInteractiveMode?: boolean;
  // Route PTY spawns through an isolated ptyHost UtilityProcess for crash isolation.
  // On by default on Windows. Requires app restart to take effect.
  usePtyHost?: boolean;
  // Experimental: show Mission Control, the grid of every agent pane (off by default).
  missionControlEnabled?: boolean;
  // Experimental: show Notes tabs and give agents their scoped notes (off by default).
  notesEnabled?: boolean;
  // Experimental: To-dos (docs/TODOS.md), every screen, `runpane todos`, the supervisor and the agents' To-dos instructions (off by default).
  todosEnabled?: boolean;
  // Experimental: Profiles (T-63, docs/CHAT_TABS.md#profiles-switch): Pane's own Agent Farm everywhere and its telemetry switch (off by default). Not the removed engine's profilesEnabled.
  sessionProfilesEnabled?: boolean;
  // Claude tabs Pane starts ask their permission and plan prompts in Notify and on the phone too (on when absent).
  answerPromptsFromPane?: boolean;
  // Settings › AI & Agents: Pane's Agent Farm saves launch telemetry under <PANE_DIR>/agent-farm/telemetry on this computer (off when absent).
  agentFarmTelemetry?: boolean;
  // Profiles pinned in the Profiles tab (`plugin/profile`), shown first there and in New Session (T-63).
  pinnedProfiles?: string[];
  // What a click on an .html file in Explorer opens: the browser preview (default when absent) or its source
  htmlFileOpenMode?: HtmlFileOpenMode;
  // PostHog analytics settings
  analytics?: AppConfig['analytics'];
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
  terminalOptionAsMeta?: TerminalOptionAsMeta;
  terminalCtrlCCopiesSelection?: boolean;
  terminalCopyOnSelect?: boolean;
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
