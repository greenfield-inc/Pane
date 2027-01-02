import { SESSION_INSTRUCTION_MODES } from '../../../shared/types/sessionProfile';
import { validateCustomCommandResume } from '../../../shared/types/customCommandResume';
import { EventEmitter } from 'events';
import type { AppConfig } from '../types/config';
import type { AnalyticsIdentity, SettingsFileProblem } from '../../../shared/types/config';
import { DEFAULT_PANE_CHAT_AGENT, normalizePaneChatAgent, type PaneChatAgent } from '../../../shared/types/paneChat';
import { DEFAULT_TERMINAL_FONT_SIZE } from '../../../shared/types/appearance';
import { DEFAULT_AUTO_PAUSE_HOURS, DEFAULT_CHAT_RELEASE_MINUTES } from '../../../shared/types/autoPause';
import { DEFAULT_BACKGROUND_ACTIVITY } from '../../../shared/types/backgroundActivity';
import { DEFAULT_PORT_PROBES_ENABLED, parsePortRanges } from '../../../shared/types/portProbes';
import { createDefaultRemoteDaemonConfig, needsComputersConversion, normalizeRemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import { customLinkSchema, type CustomLink } from '../../../shared/types/customLinks';
import type { WorktreeFileSyncEntry } from '../../../shared/types/worktreeFileSync';
import { DEFAULT_WORKTREE_FILE_SYNC_ENTRIES } from '../../../shared/types/worktreeFileSync';
import fs from 'fs/promises';
import { watch, type FSWatcher } from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { isDeepStrictEqual } from 'util';
import { HOME_GIT_SCAN_WARNING, isHomeDirectory } from '../utils/gitScanSafety';
import { getAppDirectory } from '../utils/appDirectory';
import { environmentOptOut } from '../utils/environmentOptOut';
import { PaneError } from '../../../shared/paneError';
import { CustomThemeManager } from './customThemeManager';
import { makeSettingsFilesPrivate } from './privateSettingsFiles';
import { CUSTOM_THEME_FILE } from '../../../shared/types/customTheme';
import { clearShellPathCache } from '../utils/shellPath';
import { restampCardsOn, restampExperimentalSwitches, restampHealthNotifications, restampNotifySwitch, restampSharedCredentials } from './sharedCredentials';
import { sessionCommandAgent } from './agents/agentIdentity';
import {
  boundary,
  decodeBoundary,
  decodeOptionalBoundary,
  type JsonValue,
} from '../../../shared/validation/boundaryDecoder';
import {
  type KeyboardShortcutOverrides,
  collectActiveBindings,
  findChordConflicts,
  normalizeKeyboardShortcutOverrides,
} from '../../../shared/utils/keyboardBindings';
import { keyPlatformFor } from '../../../shared/utils/keyboardChords';
import { MACHINE_COLOR_NAMES } from '../../../shared/utils/machineColor';
import type { MachineMarkOverride, MachineMarkOverrides } from '../../../shared/utils/machineMarks';
import {
  AppearanceValidationError,
  DEFAULT_APPEARANCE,
  isThemeChoice,
  normalizeAppearance,
} from '../../../shared/types/appearance';

const DEFAULT_POSTHOG_API_KEY = 'phc_wir25CCsjr2NsZGEdlWNdvwcNG1XDjhxc9RyL5KDCf1';
const LEGACY_POSTHOG_HOST = 'https://us.i.posthog.com';
const DEFAULT_POSTHOG_HOST = 'https://runpane.com/api/c';
/** Bump when agentContext defaults change for existing configs (2: repo AGENTS.md off). */
export const AGENT_CONTEXT_DEFAULTS_VERSION = 2;

function defaultAnalyticsConfig(): NonNullable<AppConfig['analytics']> {
  return {
    enabled: true,
    posthogApiKey: DEFAULT_POSTHOG_API_KEY,
    posthogHost: DEFAULT_POSTHOG_HOST
  };
}

const machineMarksSchema = boundary.record(boundary.object({
  letters: boundary.optional(boundary.string),
  color: boundary.optional(boundary.enumeration(...MACHINE_COLOR_NAMES)),
}));

const sessionCommandsSchema = boundary.record(boundary.string);

/**
 * The per-agent Session launch commands a config holds (#2023): malformed hand-edited entries
 * dropped, and a legacy global command read into the agent it runs, so Settings and New Session
 * offer it to that agent alone. A command no agent can be named for (an Agent Farm profile) stays
 * a global default, applied as before when it fits. Returns whether the saved form changed.
 */
function normalizeSessionCommands(config: AppConfig): boolean {
  const saved = config.defaultSessionCommands;
  const commands: Partial<Record<PaneChatAgent, string>> = {};
  let changed = false;
  if (saved !== undefined) {
    const decoded = decodeOptionalBoundary(saved, sessionCommandsSchema);
    if (decoded === undefined) {
      console.warn('[ConfigManager] defaultSessionCommands: ignored a malformed value in config.json. Per-agent launch commands are saved from Settings › AI & Agents › Session defaults.');
      changed = true;
    } else {
      Object.assign(commands, decoded);
    }
  }
  const legacyValue = config.defaultSessionCommand;
  const legacy = decodeOptionalBoundary(legacyValue, boundary.string);
  if (legacyValue !== undefined && legacy === undefined) {
    console.warn('[ConfigManager] defaultSessionCommand: ignored a malformed value in config.json. The Session launch command is saved from Settings › AI & Agents › Session defaults.');
    delete config.defaultSessionCommand;
    changed = true;
  }
  const legacyAgent = legacy !== undefined ? sessionCommandAgent(legacy, config.defaultSessionResume) : undefined;
  if (legacyAgent) {
    if (commands[legacyAgent] === undefined) commands[legacyAgent] = legacy;
    delete config.defaultSessionCommand;
    changed = true;
  }
  if (Object.keys(commands).length > 0) config.defaultSessionCommands = commands;
  else delete config.defaultSessionCommands;
  return changed;
}

/**
 * An update still naming a legacy global Session command saves it for the agent the command
 * runs, into the per-agent defaults (#2023). A command no agent can be named for stays global.
 */
function legacySessionCommandUpdate(updates: Partial<AppConfig>, current: AppConfig): Partial<AppConfig> {
  // A blank one clears the saved wrapper; it is no agent's command.
  if (updates.defaultSessionCommand === undefined || updates.defaultSessionCommand === '') return updates;
  const legacy = decodeOptionalBoundary(updates.defaultSessionCommand, boundary.string);
  if (legacy === undefined) {
    const withoutMalformed = { ...updates };
    delete withoutMalformed.defaultSessionCommand;
    return withoutMalformed;
  }
  // An explicit null clears the saved resume; only an omitted key falls back to the current one.
  const resume = 'defaultSessionResume' in updates ? updates.defaultSessionResume : current.defaultSessionResume;
  const agent = sessionCommandAgent(legacy, resume);
  if (!agent) return updates;
  const commands = { ...current.defaultSessionCommands, ...updates.defaultSessionCommands, [agent]: legacy };
  const translated: Partial<AppConfig> = { ...updates, defaultSessionCommands: commands };
  delete translated.defaultSessionCommand;
  return translated;
}

/** customLinks as Settings › Links can show them: hand-edited entries missing a field are dropped and logged. */
function decodeCustomLinks(saved: CustomLink[]): CustomLink[] {
  const entries: readonly unknown[] = Array.isArray(saved) ? saved : [saved];
  const links = entries.flatMap((entry) => decodeOptionalBoundary(entry, customLinkSchema) ?? []);
  const dropped = entries.length - links.length;
  if (dropped > 0) {
    console.warn(`[ConfigManager] customLinks: ignored ${dropped} malformed entries in config.json. Each needs enabled, id, label, pattern and urlTemplate; add them again in Settings › Links.`);
  }
  return links;
}

/** Machine marks as saved: only the known parts, and no entry left with nothing in it. */
function decodeMachineMarks(update: MachineMarkOverrides): MachineMarkOverrides {
  const marks: MachineMarkOverrides = {};
  for (const [key, { letters, color }] of Object.entries(decodeBoundary(update, machineMarksSchema))) {
    const mark: MachineMarkOverride = {};
    if (letters) mark.letters = letters;
    if (color) mark.color = color;
    if (mark.letters || mark.color) marks[key] = mark;
  }
  return marks;
}

const MAX_COMMIT_ATTEMPTS = 5;
const WATCH_DEBOUNCE_MS = 150;
const INVALID_CONFIG_RETRY_MS = 2_000;

type DiskRead = { kind: 'missing' } | { kind: 'invalid'; reason: string } | { kind: 'ok'; text: string };
type ConfigKey = keyof AppConfig;

/**
 * The lists and maps that may change before config.json was ever read: applyUpdates merges them entry by
 * entry, except the last choices in the create dialog, which Pane saves by itself. Not agentContext: Pane's
 * copy has a default for each of its fields, and those would replace the ones in the file.
 */
const CHANGEABLE_UNREAD: ReadonlySet<string> = new Set<ConfigKey>([
  'analytics', 'keyboardShortcutOverrides', 'machineHealth', 'notify', 'sessionCreationPreferences',
]);

/**
 * Where `text` stops being JSON. The error quotes the text around the mistake, which can hold an API key,
 * so the line it is on stands in for that.
 */
function jsonProblem(text: string, message: string): string {
  const [, problem, snippet] = /^([^,]*(?:',')?[^,]*), (?:\.\.\.)?"([\s\S]*)"(?:\.\.\.)? is not valid JSON$/u.exec(message) ?? [];
  if (problem === undefined) return message;
  const at = text.indexOf(snippet);
  return at < 0 ? `${problem} in JSON` : `${problem} in JSON near line ${text.slice(0, at + snippet.length / 2).split('\n').length}`;
}

/** The updates whose value differs from `known`: what the caller is changing. */
function pickChanged(known: AppConfig, updates: Partial<AppConfig>): Partial<AppConfig> {
  const changed: Partial<AppConfig> = {};
  // SAFETY: Object.keys of a Partial<AppConfig> are AppConfig keys.
  for (const key of Object.keys(updates) as ConfigKey[]) {
    if (!isDeepStrictEqual(updates[key], known[key])) Object.assign(changed, { [key]: updates[key] });
  }
  return changed;
}

/** `current` with the override ids that `update` sets or removes relative to `known`. */
function mergeChangedOverrides(
  known: KeyboardShortcutOverrides | undefined,
  current: KeyboardShortcutOverrides | undefined,
  update: KeyboardShortcutOverrides | undefined,
): KeyboardShortcutOverrides | undefined {
  const updateIds = decodeOptionalBoundary(update, boundary.jsonObject);
  if (!updateIds || !update) return update;
  const knownIds = { ...decodeOptionalBoundary(known, boundary.jsonObject) };
  const merged = { ...decodeOptionalBoundary(current, boundary.jsonObject) };
  for (const [id, value] of Object.entries(updateIds)) {
    if (!isDeepStrictEqual(value, knownIds[id])) merged[id] = value;
  }
  for (const id of Object.keys(knownIds)) {
    if (!(id in updateIds)) delete merged[id];
  }
  // SAFETY: every value came from one of the three override maps; the map is normalized again at runtime and kept verbatim like a hand edit.
  return merged as KeyboardShortcutOverrides;
}

/**
 * The keymap notice (D-236) for a config.json without `keymapNotice`. Only a
 * config the Pane app saved before the VS Code keymap gets it: every save by
 * the app since v0.0.1 carries `sessionCreationPreferences`. A file made
 * before Pane's first launch, such as the one remote host setup writes, has no
 * old keys to be told about.
 */
function keymapNoticeForUnmarkedConfig(loaded: Partial<AppConfig>): 'pending' | 'seen' {
  return loaded.sessionCreationPreferences === undefined ? 'seen' : 'pending';
}

/**
 * Profiles goes on once for every install, whatever its config.json said (D-718). The marker is
 * saved in the same write, so turning Profiles off afterwards sticks.
 */
const PROFILES_TURNED_ON = { sessionProfilesEnabled: true, profilesTurnedOnOnce: true } satisfies Partial<AppConfig>;

const cliOnlyConfigSchema = boundary.object({ analytics: boundary.object({ installId: boundary.string }) });

/**
 * The install id from a config.json holding only what the runpane CLI writes before Pane's first
 * start, `{ analytics: { installId } }`. Pane saves every setting, so such a file is a fresh install.
 */
function cliOnlyInstallId(text: string): string | undefined {
  const saved: unknown = JSON.parse(text);
  const installId = decodeOptionalBoundary(saved, cliOnlyConfigSchema)?.analytics.installId;
  return installId && isDeepStrictEqual(saved, { analytics: { installId } }) ? installId : undefined;
}

export class ConfigManager extends EventEmitter {
  private lastLoggedShortcutDiagnostics = '';
  private config: AppConfig;
  private configPath: string;
  private configDir: string;
  private fileWatcher: FSWatcher | null = null;
  /** custom-theme.json, which lives beside config.json and rides the same folder watch. */
  readonly customTheme: CustomThemeManager;
  private configStamp?: string;
  private lastConfigJson: string = '';
  private saveConfigQueue: Promise<void> = Promise.resolve();
  private hasReadConfigFile = false;
  /** config.json exists but Pane has never read it, so its analytics settings are unknown. */
  private configUnreadSinceLaunch = false;
  /** Why config.json can't be read now; the window shows it (ipc/config.ts). */
  private fileProblem: SettingsFileProblem | undefined;
  private diskCheckTimer: ReturnType<typeof setTimeout> | null = null;
  /** Keys changed in memory while config.json did not parse; saved once it does. */
  private pendingKeys = new Set<ConfigKey>();
  /** Pane's copy before the first change held back while config.json did not parse. */
  private heldBase: AppConfig | null = null;

  constructor(defaultGitPath?: string) {
    super();
    this.configDir = getAppDirectory();
    this.configPath = path.join(this.configDir, 'config.json');
    this.customTheme = new CustomThemeManager(this.configDir, this);
    this.config = {
      machineId: randomUUID(),
      gitRepoPath: defaultGitPath || '',
      usePtyHost: process.platform === 'win32',
      verbose: false,
      anthropicApiKey: undefined,
      falApiKey: undefined,
      openRouterApiKey: undefined,
      deepgramApiKey: undefined,
      voiceTranscriptionMode: 'streaming',
      systemPromptAppend: undefined,
      ...DEFAULT_APPEARANCE,
      highContrast: false,
      reduceTransparency: false,
      terminalFontFamily: 'Geist Mono',
      terminalFontSize: DEFAULT_TERMINAL_FONT_SIZE,
      terminalPowerMode: 'performance',
      defaultPermissionMode: 'ignore',
      defaultModel: 'sonnet',
      defaultOrchestratorAgent: DEFAULT_PANE_CHAT_AGENT,
      // A fresh install opens agents as chat tabs (D-329).
      chatTabsEnabled: true,
      notesEnabled: false,
      sessionGroupsEnabled: false,
      remoteScreenEnabled: false,
      todosEnabled: false,
      // Startup turns it on (PROFILES_TURNED_ON); off here, so a config.json Pane can't read leaves it off.
      sessionProfilesEnabled: false,
      autoStartOnBoot: true,
      keepAwakeWhileSessionsActive: true,
      keepAwakeWhilePluggedIn: true,
      keepAwakeOnBattery: false,
      backgroundActivity: DEFAULT_BACKGROUND_ACTIVITY,
      portProbesEnabled: DEFAULT_PORT_PROBES_ENABLED,
      portProbeExcludedPorts: '',
      resumePausedOnOpen: false,
      autoPauseEnabled: true,
      autoPauseAfterHours: DEFAULT_AUTO_PAUSE_HOURS,
      chatIdleReleaseMinutes: DEFAULT_CHAT_RELEASE_MINUTES,
      notifications: {
        playSound: false,
        enabled: true
      },
      sessionCreationPreferences: {
        sessionCount: 1,
        toolType: 'none',
        selectedTools: {
          claude: false
        },
        claudeConfig: {
          model: 'auto',
          permissionMode: 'ignore',
          ultrathink: false
        },
        showAdvanced: false
      },
      analytics: defaultAnalyticsConfig(),
      agentContext: {
        managedAgentsMd: false,
        homeSkill: true,
        defaultsVersion: AGENT_CONTEXT_DEFAULTS_VERSION,
        registerMcp: true,
        cleanupPending: false,
      },
      remoteDaemon: createDefaultRemoteDaemonConfig(),
      keyboardShortcutsEnabled: true,
      commandPaletteShortcutEnabled: true,
      arrowKeysOpenSessions: true,
      // A fresh install starts on the VS Code keymap, so it has nothing to be told.
      keymapNotice: 'seen',
      terminalShortcuts: [
        {
          id: 'default-root-cause',
          label: 'Root cause or symptom?',
          key: 'e',
          text: 'Think hard: is this the root cause or a symptom? How might we solve this at the root?',
          enabled: true
        },
        {
          id: 'default-plan-first',
          label: 'Plan before editing',
          key: 'p',
          text: 'Before you change any code, explain your plan in a few short steps and wait for my go-ahead.',
          enabled: true
        },
        {
          id: 'default-review-diff',
          label: 'Review your own diff',
          key: 'r',
          text: "Before you say you're done, review your own diff. Fix any bugs, leftover debug code, or missed edge cases.",
          enabled: true
        },
        {
          id: 'default-show-it-works',
          label: 'Show it works',
          key: 't',
          text: 'Show me it works: run the relevant tests or the app and share the real output.',
          enabled: true
        }
      ],
      worktreeFileSync: DEFAULT_WORKTREE_FILE_SYNC_ENTRIES
    };
  }

  async initialize(): Promise<void> {
    const { restamped } = await this.enqueueConfigWrite(async () => {
      await makeSettingsFilesPrivate(this.configDir);
      return this.initializeFromDisk('startup');
    });
    // Lets key sharing pick up a key edited by hand.
    if (restamped) this.emit('config-updated', this.config);
    this.customTheme.loadSync();
    await this.customTheme.deselectIfSelected();
  }

  private async fileStamp(path: string): Promise<string | undefined> {
    const stat = await fs.stat(path).catch(() => undefined);
    return stat && `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  }

  /**
   * Reads config.json and loads it if it changed since Pane last saw it. Only
   * startup persists a migration here: a reload writes nothing, so it can never
   * race an outside edit, and its migration is saved with the next update.
   */
  private async initializeFromDisk(reason: 'startup' | 'reload' | 'watch'): Promise<{ changed: boolean; restamped: boolean }> {
    const persistMigration = reason === 'startup';
    const unchanged = { changed: false, restamped: false };
    for (let attempt = 0; ; attempt++) {
      // Stamp before the read so a concurrent edit forces another check. Watcher
      // events always read the contents, even on filesystems with coarse timestamps.
      const stamp = await this.fileStamp(this.configPath);
      if (reason === 'reload' && stamp && stamp === this.configStamp && !this.fileProblem) return unchanged;
      const disk = await this.readConfigFile();
      const installId = persistMigration && disk.kind === 'ok' ? cliOnlyInstallId(disk.text) : undefined;
      if (disk.kind === 'missing' || installId) {
        // A fresh install — create with defaults, keeping the CLI's install id
        if (persistMigration) this.config = { ...this.config, ...PROFILES_TURNED_ON };
        if (installId) this.config.analytics = { ...this.config.analytics!, installId };
        if (await this.commitConfig(this.config, disk) === 'conflict' && attempt < MAX_COMMIT_ATTEMPTS) continue;
        return unchanged;
      }
      if (disk.kind === 'invalid') {
        // Do NOT overwrite the file (user might want to recover it)
        this.logInvalidConfig(disk.reason);
        this.configUnreadSinceLaunch = true;
        return unchanged;
      }
      if (this.hasReadConfigFile && disk.text === this.lastConfigJson) {
        this.configStamp = stamp;
        this.setFileProblem(undefined);
        return unchanged;
      }
      const loaded = this.tryLoadConfigText(disk.text, persistMigration);
      if (!loaded) {
        this.configUnreadSinceLaunch = true;
        return unchanged;
      }
      this.configStamp = stamp;
      const { persist, emit } = loaded;
      if (persistMigration && persist && await this.commitConfig(this.config, disk) === 'conflict' && attempt < MAX_COMMIT_ATTEMPTS) continue;
      return { changed: true, restamped: emit };
    }
  }

  /** loadConfigText, logging instead of throwing when the file cannot be decoded. */
  private tryLoadConfigText(data: string, startup = false) {
    try {
      return this.loadConfigText(data, startup);
    } catch (error) {
      this.logInvalidConfig(error instanceof Error ? error.message : 'could not be decoded');
      return null;
    }
  }

  /** Normalizes config.json's text onto the in-memory config. Throws when a field cannot be decoded. */
  private loadConfigText(data: string, startup: boolean) {
    const lastRead = this.hasReadConfigFile ? this.config : null;
    // SAFETY: initialize immediately normalizes boundary-sensitive fields before assigning the parsed config.
    const loadedConfig = JSON.parse(data) as AppConfig;
    // Drop keys from the removed Stravu integration so they leave the file on the next save.
    for (const legacyKey of ['stravuApiKey', 'stravuServerUrl']) {
      Reflect.deleteProperty(loadedConfig, legacyKey);
    }
    const normalizedAppearance = normalizeAppearance(loadedConfig);
    for (const diagnostic of normalizedAppearance.diagnostics) {
      console.error(`[ConfigManager] appearance: ${diagnostic}`);
    }
    
    // Migrate legacy notification fields from older config files.
    // notifyWhenBackgrounded -> enabled (if enabled is not explicitly set)
    // notifyWhenViewingOtherPanel is dropped silently.
    const incomingNotifications = decodeBoundary(
      loadedConfig.notifications,
      boundary.optional(boundary.object({
        playSound: boundary.optional(boundary.boolean),
        enabled: boundary.optional(boundary.boolean),
        notifyWhenBackgrounded: boundary.optional(boundary.boolean),
        notifyWhenViewingOtherPanel: boundary.optional(boundary.boolean),
      })),
    );
    const migratedNotifications = incomingNotifications
      ? {
          playSound: incomingNotifications.playSound ?? this.config.notifications!.playSound,
          enabled: incomingNotifications.enabled ?? incomingNotifications.notifyWhenBackgrounded ?? this.config.notifications!.enabled,
        }
      : this.config.notifications!;

    // Merge loaded config with defaults, ensuring nested settings exist
    this.config = {
      ...this.config,
      ...loadedConfig,
      ...normalizedAppearance.appearance,
      notifications: migratedNotifications,
      sessionCreationPreferences: {
        ...this.config.sessionCreationPreferences,
        ...loadedConfig.sessionCreationPreferences,
        selectedTools: {
          ...this.config.sessionCreationPreferences?.selectedTools,
          ...loadedConfig.sessionCreationPreferences?.selectedTools
        },
        claudeConfig: {
          ...this.config.sessionCreationPreferences?.claudeConfig,
          ...loadedConfig.sessionCreationPreferences?.claudeConfig
        }
      },
      analytics: {
        ...this.config.analytics!,
        ...loadedConfig.analytics
      },
      agentContext: {
        ...this.config.agentContext!,
        ...loadedConfig.agentContext
      },
      defaultSessionInstructionMode: SESSION_INSTRUCTION_MODES.find(mode => mode === loadedConfig.defaultSessionInstructionMode),
      defaultOrchestratorAgent: normalizePaneChatAgent(
        loadedConfig.defaultOrchestratorAgent ?? this.config.defaultOrchestratorAgent,
      ),
      // A config saved without the key had chat tabs off; only a fresh install starts with them on (D-329).
      chatTabsEnabled: loadedConfig.chatTabsEnabled ?? false,
      keymapNotice: loadedConfig.keymapNotice ?? keymapNoticeForUnmarkedConfig(loadedConfig),
      remoteDaemon: normalizeRemoteDaemonConfig(loadedConfig.remoteDaemon),
      ...(loadedConfig.customLinks !== undefined && { customLinks: decodeCustomLinks(loadedConfig.customLinks) }),
      // Use !== undefined to distinguish "user cleared all entries" (empty array → preserve)
      // from "field absent in config file" (→ use defaults)
      worktreeFileSync: loadedConfig.worktreeFileSync !== undefined
        ? loadedConfig.worktreeFileSync
        : DEFAULT_WORKTREE_FILE_SYNC_ENTRIES
    };

    let shouldPersistMigration = normalizedAppearance.migrated;
    if (normalizeSessionCommands(this.config)) shouldPersistMigration = true;
    // While Pane runs, a file that lost the marker (an old copy put back) doesn't turn Profiles on again.
    if ((startup ? loadedConfig : this.config).profilesTurnedOnOnce !== true) {
      Object.assign(this.config, PROFILES_TURNED_ON);
      shouldPersistMigration = true;
    }
    if (loadedConfig.agentContext?.registerMcp === undefined) {
      this.config.agentContext = { ...this.config.agentContext, registerMcp: true };
      shouldPersistMigration = true;
      console.log('[ConfigManager] Pane now registers its MCP server with Claude Code, Codex, and Cursor.');
    }
    if ((loadedConfig.agentContext?.defaultsVersion ?? 0) < AGENT_CONTEXT_DEFAULTS_VERSION) {
      // Version 2 stopped editing repositories by default. Configs saved under
      // the old default carry managedAgentsMd: true without the user choosing
      // it, so turn it off once; the caller then removes Pane's section from
      // repos exactly as the settings toggle does. A later opt-in sticks.
      this.config.agentContext = {
        ...this.config.agentContext,
        managedAgentsMd: false,
        defaultsVersion: AGENT_CONTEXT_DEFAULTS_VERSION,
        cleanupPending: true,
      };
      shouldPersistMigration = true;
    }
    if (this.config.analytics?.posthogHost === LEGACY_POSTHOG_HOST) {
      this.config.analytics.posthogHost = DEFAULT_POSTHOG_HOST;
      shouldPersistMigration = true;
    }
    const restamped = restampSharedCredentials(this.config, 'untimed');
    if (restamped) {
      this.config.sharedCredentials = restamped;
      shouldPersistMigration = true;
    }
    // A switch that changed on disk since the last read here was edited by hand.
    const switchRestamped = lastRead ? restampNotifySwitch(lastRead, this.config) : null;
    if (switchRestamped !== null) {
      this.config.notifyEnabledChangedAt = switchRestamped;
      shouldPersistMigration = true;
    }
    const cardsOnRestamped = lastRead ? restampCardsOn(lastRead, this.config) : null;
    if (cardsOnRestamped !== null) {
      this.config.notifyCardsOnChangedAt = cardsOnRestamped;
      shouldPersistMigration = true;
    }
    const healthRestamped = lastRead ? restampHealthNotifications(lastRead, this.config) : null;
    if (healthRestamped !== null) {
      this.config.machineHealthNotificationsChangedAt = healthRestamped;
      shouldPersistMigration = true;
    }
    // A config from before install ids keeps the id this run created (the defaults' or the last read's).
    if (!loadedConfig.machineId) shouldPersistMigration = true;
    // A config from before computers (D-51) saves its converted computers; the old entries stay beside them.
    if (needsComputersConversion(loadedConfig.remoteDaemon)) shouldPersistMigration = true;
    if (!this.applyKeyboardShortcutOverrides(loadedConfig.keyboardShortcutOverrides)) {
      delete this.config.keyboardShortcutOverrides;
    }
    this.hasReadConfigFile = true;
    this.configStamp = undefined;
    this.lastConfigJson = data;
    this.fileProblem = undefined;
    return { persist: shouldPersistMigration, emit: restamped !== null || switchRestamped !== null || cardsOnRestamped !== null };
  }

  private async readConfigFile(): Promise<DiskRead> {
    let text: string;
    try {
      // Windows PowerShell starts a UTF-8 file with a byte order mark, which JSON.parse refuses.
      text = (await fs.readFile(this.configPath, 'utf-8')).replace(/^\uFEFF/u, '');
    } catch (error) {
      const { code, message } = decodeBoundary(error, boundary.object({
        code: boundary.optional(boundary.string),
        message: boundary.optional(boundary.string),
      }));
      if (code === 'ENOENT') return { kind: 'missing' };
      return { kind: 'invalid', reason: message ?? 'unreadable' };
    }
    try {
      JSON.parse(text);
    } catch (error) {
      return { kind: 'invalid', reason: error instanceof Error ? jsonProblem(text, error.message) : 'not JSON' };
    }
    return { kind: 'ok', text };
  }

  private logInvalidConfig(reason: string): void {
    // The watcher sees an edit, not the end of a short read error (another program held the file).
    if (this.fileWatcher) this.scheduleDiskCheck(INVALID_CONFIG_RETRY_MS);
    const problem: SettingsFileProblem = { path: this.configPath, reason, neverRead: !this.hasReadConfigFile };
    if (isDeepStrictEqual(problem, this.fileProblem)) return;
    console.error(
      `[ConfigManager] ${this.configPath} could not be read or is not valid JSON, so Pane is not saving over it. ` +
      'Settings changed meanwhile stay in memory and are saved once the file parses again.',
      reason,
    );
    this.setFileProblem(problem);
  }

  /** Why Pane runs without config.json, for the window to show; undefined while the file is fine. */
  getFileProblem(): SettingsFileProblem | undefined {
    return this.fileProblem;
  }

  private setFileProblem(problem: SettingsFileProblem | undefined): void {
    if (isDeepStrictEqual(problem, this.fileProblem)) return;
    this.fileProblem = problem;
    this.emit('config-updated', this.config);
  }

  /**
   * Atomically replaces config.json with `config`, unless the file changed since
   * `basis` was read: then nothing is written and the caller re-reads and retries.
   */
  private async commitConfig(config: AppConfig, basis: DiskRead): Promise<'written' | 'conflict'> {
    const configJson = JSON.stringify(config, null, 2);
    await fs.mkdir(this.configDir, { recursive: true });
    const tmpPath = `${this.configPath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    try {
      await fs.writeFile(tmpPath, configJson, { mode: 0o600 });
      const stamp = await this.fileStamp(tmpPath);
      const now = await this.readConfigFile();
      const unchanged = now.kind === basis.kind && (now.kind !== 'ok' || (basis.kind === 'ok' && now.text === basis.text));
      if (!unchanged) {
        await fs.unlink(tmpPath).catch(() => {});
        return 'conflict';
      }
      await fs.rename(tmpPath, this.configPath);
      // What Pane wrote is what it has read: the watcher and the next write skip reloading it.
      this.configStamp = stamp;
      this.lastConfigJson = configJson;
      this.hasReadConfigFile = true;
      this.setFileProblem(undefined);
      return 'written';
    } catch (error) {
      await fs.unlink(tmpPath).catch(() => {});
      throw error;
    }
  }

  private async enqueueConfigWrite<T>(work: () => Promise<T>): Promise<T> {
    const queuedWrite = this.saveConfigQueue.then(work, work);
    this.saveConfigQueue = queuedWrite.then(() => undefined, () => undefined);
    return queuedWrite;
  }

  getConfig(): AppConfig {
    return this.config;
  }

  /**
   * Reload config from disk. Use this when external processes (like setup scripts)
   * may have modified the config file. Emits 'config-updated' when it changed.
   */
  async reloadFromDisk(): Promise<AppConfig> {
    // Changes held while the file did not parse go into it now, before it replaces Pane's copy.
    if (this.pendingKeys.size > 0) return this.updateConfigWith(() => ({}));
    const { changed } = await this.enqueueConfigWrite(() => this.initializeFromDisk('reload'));
    if (changed) {
      console.log('[ConfigManager] Reloaded config from disk');
      this.emit('config-updated', this.config);
    }
    return this.config;
  }

  /**
   * Watch config.json for outside edits (by hand, a script, another agent):
   * each settles for a moment, then reloads and emits 'config-updated'. Pane's
   * own writes are recognised by their content and ignored.
   */
  startWatching(): void {
    if (this.fileWatcher) return;
    const fileName = path.basename(this.configPath);
    try {
      // The directory, not the file: an atomic replace (tmp + rename) swaps the file's inode.
      this.fileWatcher = watch(this.configDir, { persistent: false }, (_eventType, changed) => {
        if (changed === null || changed === CUSTOM_THEME_FILE) this.customTheme.scheduleReload();
        if (changed !== null && changed !== fileName) return;
        this.scheduleDiskCheck(WATCH_DEBOUNCE_MS);
      });
      this.fileWatcher.on('error', (error) => console.error('[ConfigManager] Config file watcher failed:', error));
      if (this.fileProblem) this.scheduleDiskCheck(INVALID_CONFIG_RETRY_MS);
      console.log('[ConfigManager] Watching config file for external changes');
    } catch (err) {
      console.error('[ConfigManager] Failed to start file watcher:', err);
    }
  }

  stopWatching(): void {
    this.customTheme.dispose();
    if (this.diskCheckTimer) clearTimeout(this.diskCheckTimer);
    this.diskCheckTimer = null;
    if (this.fileWatcher) {
      this.fileWatcher.close();
      this.fileWatcher = null;
      console.log('[ConfigManager] Stopped watching config file');
    }
  }

  /** Reloads after an outside edit, and saves settings held back while the file did not parse. */
  private scheduleDiskCheck(delayMs: number): void {
    if (this.diskCheckTimer) clearTimeout(this.diskCheckTimer);
    this.diskCheckTimer = setTimeout(() => {
      this.diskCheckTimer = null;
      void this.checkDisk();
    }, delayMs);
    this.diskCheckTimer.unref?.();
  }

  private async checkDisk(): Promise<void> {
    try {
      if (this.pendingKeys.size > 0) {
        await this.updateConfigWith(() => ({}));
        return;
      }
      if ((await this.enqueueConfigWrite(() => this.initializeFromDisk('watch'))).changed) {
        console.log('[ConfigManager] Config file changed externally, reloaded');
        this.emit('config-updated', this.config);
      }
    } catch (err) {
      console.error('[ConfigManager] Error reloading config after file change:', err);
    }
  }

  async updateConfig(updates: Partial<AppConfig>, options?: { durable?: boolean }): Promise<AppConfig> {
    if (updates.defaultSessionResume) validateCustomCommandResume(updates.defaultSessionResume);
    // Throws a PaneError naming the entry Settings cannot read, before anything is saved.
    if (updates.portProbeExcludedPorts !== undefined) parsePortRanges(updates.portProbeExcludedPorts);
    for (const command of updates.customCommands ?? []) {
      if (command.resume) validateCustomCommandResume(command.resume);
    }
    return this.updateConfigWith(() => updates, options);
  }

  /**
   * Applies `update` to config.json as it is on disk now, not to Pane's last
   * copy: the file is re-read first, only the keys `update` changes are
   * applied, and the write is retried if the file changes before it lands.
   * Edits made outside Pane to other keys survive. If the file does not parse,
   * it is left alone: the change is kept in memory and saved once it does, or,
   * with `durable`, refused, for a caller that acts on the change being on disk.
   * A change to a list or map (CHANGEABLE_UNREAD aside) is refused too while the file was never read.
   */
  async updateConfigWith(update: (current: AppConfig) => Partial<AppConfig>, { durable = false }: { durable?: boolean } = {}): Promise<AppConfig> {
    return this.enqueueConfigWrite(async () => {
      const known = this.config;
      let reloaded = false;
      try {
        for (let attempt = 0; ; attempt++) {
          const disk = await this.readConfigFile();
          if (disk.kind === 'ok' && (!this.hasReadConfigFile || disk.text !== this.lastConfigJson)) {
            if (!this.tryLoadConfigText(disk.text)) {
              if (durable) throw this.configUnsaved();
              return this.holdUpdate(known, update(this.config));
            }
            reloaded = true;
          }
          if (disk.kind === 'invalid') {
            this.logInvalidConfig(disk.reason);
            if (durable) throw this.configUnsaved();
            return this.holdUpdate(known, update(this.config));
          }
          // Held changes apply against the copy they changed, so a fixed file still holding the old value doesn't undo them.
          const current = this.heldBase ? this.applyUpdates(this.heldBase, this.config, this.pendingUpdates(known)) : this.config;
          const updates = update(current);
          const next = this.applyUpdates(known, current, updates);
          const result = await this.commitConfig(next, disk);
          if (result === 'conflict' && attempt < MAX_COMMIT_ATTEMPTS) continue;
          if (result === 'conflict') {
            throw new Error(`[ConfigManager] ${this.configPath} kept changing while Pane saved; nothing was written`);
          }
          this.pendingKeys.clear();
          this.heldBase = null;
          this.config = next;
          if ('additionalPaths' in updates) {
            clearShellPathCache();
            console.log('[ConfigManager] Additional paths updated, cleared PATH cache');
          }
          this.emit('config-updated', this.config);
          return this.getConfig();
        }
      } catch (error) {
        // The save failed, but an outside edit it loaded is already Pane's copy: say so.
        if (reloaded) this.emit('config-updated', this.config);
        throw error;
      }
    });
  }

  private configUnsaved(): PaneError {
    return new PaneError('CONFIG_INVALID', `Pane can't read its settings file, ${this.configPath}, so it can't save to it. Nothing was changed.`, 'Fix the file so it is valid JSON, then try again.');
  }

  /** The file does not parse: apply the change in memory only, and save it once the file is fixed. */
  private holdUpdate(known: AppConfig, rawUpdates: Partial<AppConfig>): AppConfig {
    // Before the file was ever read, what its lists hold (paired phones, custom commands, shortcuts) is unknown:
    // a changed list would replace the one in the file once that is fixed.
    if (!this.hasReadConfigFile && Object.entries(pickChanged(known, rawUpdates)).some(([key, value]) =>
      value instanceof Object && !CHANGEABLE_UNREAD.has(key))) throw this.configUnsaved();
    // Before the file was ever read, an analytics write builds on defaults, not the person's settings: drop it.
    const updates = this.hasReadConfigFile ? rawUpdates : { ...rawUpdates, analytics: known.analytics };
    // SAFETY: Object.keys of a Partial<AppConfig> are AppConfig keys.
    const changedKeys = Object.keys(pickChanged(known, updates)) as ConfigKey[];
    if (changedKeys.length > 0) {
      this.heldBase ??= known;
      for (const key of changedKeys) this.pendingKeys.add(key);
      this.config = this.applyUpdates(known, known, updates);
      this.emit('config-updated', this.config);
    }
    if (this.pendingKeys.size > 0) this.scheduleDiskCheck(INVALID_CONFIG_RETRY_MS);
    return this.getConfig();
  }

  /** Settings held back while the file did not parse, as updates against the file now. */
  private pendingUpdates(known: AppConfig): Partial<AppConfig> {
    const held: Partial<AppConfig> = {};
    for (const key of this.pendingKeys) Object.assign(held, { [key]: known[key] });
    return held;
  }

  /**
   * `current` (config.json as just read) with the keys in `updates` that differ
   * from `known` (Pane's copy the caller saw) applied. Partial objects (notify,
   * analytics, agentContext) merge field by field; the shortcut override map
   * applies only the ids that changed from `known`, so an id another writer
   * added survives a save of a map that predates it, and an id removed from
   * `known` is still removed.
   */
  private applyUpdates(known: AppConfig, current: AppConfig, rawUpdates: Partial<AppConfig>): AppConfig {
    const updates = pickChanged(known, legacySessionCommandUpdate(rawUpdates, current));
    const analytics = updates.analytics !== undefined
      ? { ...defaultAnalyticsConfig(), ...current.analytics, ...updates.analytics }
      : current.analytics;
    const agentContext = updates.agentContext !== undefined
      ? { ...current.agentContext, ...updates.agentContext }
      : current.agentContext;
    // Notify settings arrive one field at a time from Settings and the tray menu.
    const notify = updates.notify !== undefined ? { ...current.notify, ...updates.notify } : current.notify;
    // So do machine health settings, from Settings and the Resources page.
    const machineHealth = updates.machineHealth !== undefined ? { ...current.machineHealth, ...updates.machineHealth } : current.machineHealth;
    const next: AppConfig = {
      ...current,
      ...updates,
      analytics,
      agentContext,
      notify,
      machineHealth,
      defaultSessionInstructionMode: 'defaultSessionInstructionMode' in updates
        ? SESSION_INSTRUCTION_MODES.find(mode => mode === updates.defaultSessionInstructionMode)
        : current.defaultSessionInstructionMode,
      defaultOrchestratorAgent: 'defaultOrchestratorAgent' in updates
        ? normalizePaneChatAgent(updates.defaultOrchestratorAgent)
        : current.defaultOrchestratorAgent,
      remoteDaemon: 'remoteDaemon' in updates
        ? normalizeRemoteDaemonConfig(updates.remoteDaemon)
        : current.remoteDaemon,
    };
    if ('keyboardShortcutOverrides' in updates) {
      next.keyboardShortcutOverrides = mergeChangedOverrides(
        known.keyboardShortcutOverrides,
        current.keyboardShortcutOverrides,
        updates.keyboardShortcutOverrides,
      );
    }

    if (updates.machineMarks !== undefined) next.machineMarks = decodeMachineMarks(updates.machineMarks);
    if (updates.agentContext !== undefined) {
      decodeBoundary(updates.agentContext, boundary.object({
        managedAgentsMd: boundary.optional(boundary.boolean),
        homeSkill: boundary.optional(boundary.boolean),
        defaultsVersion: boundary.optional(boundary.number),
      }));
    }
    next.sharedCredentials = restampSharedCredentials(next, 'now') ?? next.sharedCredentials;
    // A value from another machine arrives with that machine's time; anything else is the person, here.
    if (!('notifyEnabledChangedAt' in rawUpdates)) {
      next.notifyEnabledChangedAt = restampNotifySwitch(current, next) ?? next.notifyEnabledChangedAt;
    }
    if (!('notifyCardsOnChangedAt' in rawUpdates)) {
      next.notifyCardsOnChangedAt = restampCardsOn(current, next) ?? next.notifyCardsOnChangedAt;
    }
    if (!('machineHealthNotificationsChangedAt' in rawUpdates)) {
      next.machineHealthNotificationsChangedAt = restampHealthNotifications(current, next) ?? next.machineHealthNotificationsChangedAt;
    }
    if (!('experimentalSwitchesChangedAt' in rawUpdates)) {
      next.experimentalSwitchesChangedAt = restampExperimentalSwitches(current, next) ?? next.experimentalSwitchesChangedAt;
    }
    this.validateAppearanceUpdate(updates);
    if (!this.applyKeyboardShortcutOverrides(next.keyboardShortcutOverrides, next)) {
      delete next.keyboardShortcutOverrides;
    }
    return next;
  }

  /**
   * Logs anything malformed or conflicting in the override map (once per
   * distinct message set) and says whether the map stays in config: any
   * non-empty object is kept verbatim, so unknown ids and malformed values from
   * hand edits or newer versions survive a downgrade and are only ignored at
   * runtime; `{}` and non-objects are dropped.
   */
  private applyKeyboardShortcutOverrides(rawOverrides: JsonValue | undefined, config: AppConfig = this.config): boolean {
    const normalized = normalizeKeyboardShortcutOverrides(rawOverrides);
    const messages = normalized.diagnostics.map(message =>
      `[ConfigManager] keyboardShortcutOverrides: ${message}`
    );
    const conflicts = findChordConflicts(collectActiveBindings({
      overrides: rawOverrides,
      terminalShortcuts: config.terminalShortcuts,
      customCommands: config.customCommands,
      keyPlatform: keyPlatformFor(process.platform),
      // No platform gate: a Windows host can open a WSL project where
      // platform-limited commands (Cursor) are active.
    }));
    for (const conflict of conflicts) {
      messages.push(
        `[ConfigManager] keyboardShortcutOverrides conflict: ${conflict.chord} is bound to ${conflict.ids.join(' and ')}`
      );
    }
    const diagnosticKey = messages.join('\n');
    if (diagnosticKey !== this.lastLoggedShortcutDiagnostics) {
      this.lastLoggedShortcutDiagnostics = diagnosticKey;
      for (const message of messages) console.warn(message);
    }
    const parsed = decodeOptionalBoundary(rawOverrides, boundary.jsonObject);
    return parsed !== undefined && Object.keys(parsed).length > 0;
  }

  private validateAppearanceUpdate(updates: Partial<AppConfig>): void {
    if ('appearanceMode' in updates && updates.appearanceMode !== 'system' && updates.appearanceMode !== 'fixed') {
      throw new AppearanceValidationError('appearanceMode must be system or fixed');
    }
    if ('theme' in updates && !isThemeChoice(updates.theme)) {
      throw new AppearanceValidationError('theme must be a valid palette');
    }
    if ('systemLightTheme' in updates && !isThemeChoice(updates.systemLightTheme)) {
      throw new AppearanceValidationError('systemLightTheme must be a valid palette');
    }
    if ('systemDarkTheme' in updates && !isThemeChoice(updates.systemDarkTheme)) {
      throw new AppearanceValidationError('systemDarkTheme must be a valid palette');
    }
  }

  getGitRepoPath(): string {
    const repoPath = this.config.gitRepoPath || '';
    if (isHomeDirectory(repoPath)) {
      console.warn(`[ConfigManager] ${HOME_GIT_SCAN_WARNING}`);
      return '';
    }
    return repoPath;
  }

  isVerbose(): boolean {
    return this.config.verbose || false;
  }

  /**
   * Whether PTY spawns should be routed through the isolated ptyHost
   * `UtilityProcess`. On by default on Windows. The `PANE_USE_PTY_HOST=1` env var is
   * honored as a dev override so testing doesn't require flipping the config.
   */
  getUsePtyHost(): boolean {
    if (process.env.PANE_USE_PTY_HOST === '1') return true;
    return this.config.usePtyHost === true;
  }

  getDatabasePath(): string {
    return path.join(this.configDir, 'sessions.db');
  }



  getSystemPromptAppend(): string | undefined {
    return this.config.systemPromptAppend;
  }

  getDefaultModel(): string {
    return this.config.defaultModel || 'sonnet';
  }

  getSessionCreationPreferences() {
    return this.config.sessionCreationPreferences || {
      sessionCount: 1,
      toolType: 'none',
      selectedTools: {
        claude: false
      },
      claudeConfig: {
        model: 'auto',
        permissionMode: 'ignore',
        ultrathink: false
      },
      showAdvanced: false,
      startPinned: false
    };
  }

  getAnalyticsSettings() {
    return this.config.analytics || defaultAnalyticsConfig();
  }

  /** Off until the environment is known to allow it, and while a config.json that may hold analytics off has never been read. */
  isAnalyticsEnabled(): boolean {
    return environmentOptOut() === 'allowed' && !this.isConfigUnread() && (this.config.analytics?.enabled ?? true);
  }

  private isConfigUnread(): boolean {
    return this.configUnreadSinceLaunch && !this.hasReadConfigFile;
  }

  /** Throws while Pane runs on defaults beside a config.json it has never read, for a caller to whom they are not an answer. */
  assertConfigRead(): void {
    if (this.isConfigUnread()) {
      throw new PaneError('CONFIG_INVALID', `Pane can't read its settings file, ${this.configPath}, so what is saved in it is not known.`, 'Fix the file so it is valid JSON, then try again.');
    }
  }

  getAnalyticsDistinctId(): string | undefined {
    return this.config.analytics?.distinctId;
  }

  async getOrCreateAnalyticsInstallId(): Promise<string> {
    const existing = this.config.analytics?.installId;
    if (existing) return existing;
    const created = `install_${randomUUID()}`;
    const config = await this.updateConfigWith(current => (
      current.analytics?.installId ? {} : { analytics: { ...current.analytics!, installId: created } }
    ));
    return config.analytics?.installId ?? created;
  }

  async setAnalyticsDistinctId(distinctId: string): Promise<void> {
    await this.updateConfigWith(current => ({ analytics: { ...current.analytics!, distinctId } }));
  }

  /**
   * A lookup that found nothing keeps the stored GitHub name and email hash: `gh`
   * fails while offline, and losing them would move the leaderboard entry to another name.
   */
  async setAnalyticsIdentity(identity: AnalyticsIdentity): Promise<void> {
    await this.updateConfigWith(current => ({
      analytics: {
        ...current.analytics!,
        distinctId: identity.distinctId,
        identitySource: identity.identitySource,
        installId: identity.installId ?? current.analytics?.installId,
        githubUsername: identity.githubUsername || current.analytics?.githubUsername,
        githubEmail: identity.githubEmail,
        gitEmail: identity.gitEmail,
        gitEmailHash: identity.gitEmailHash || current.analytics?.gitEmailHash,
        gitUserName: identity.gitUserName,
      },
    }));
  }

  /**
   * Get the user's preferred shell for terminal sessions.
   * Validates the preference against allowed values and returns 'auto' if invalid.
   * @returns One of: 'auto', 'gitbash', 'powershell', 'pwsh', 'cmd'
   */
  getPreferredShell(): string {
    const pref = this.config.preferredShell || 'auto';
    const validPrefs = ['auto', 'gitbash', 'powershell', 'pwsh', 'cmd'];
    return validPrefs.includes(pref) ? pref : 'auto';
  }

  /**
   * Get the configured worktree file sync entries.
   * Returns defaults if no entries are configured.
   */
  getWorktreeFileSyncEntries(): WorktreeFileSyncEntry[] {
    return this.config.worktreeFileSync ?? DEFAULT_WORKTREE_FILE_SYNC_ENTRIES;
  }
}
