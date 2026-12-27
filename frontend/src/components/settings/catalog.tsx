import type { LucideIcon } from 'lucide-react';
import {
  ArrowUpDown,
  Bell,
  Bot,
  Boxes,
  BrainCircuit,
  Gauge,
  Globe,
  Inbox,
  GitBranch,
  Keyboard,
  KeyRound,
  Smartphone,
  Link,
  Link2,
  Monitor,
  Settings,
  Shield,
  SlidersHorizontal,
  Terminal,
  CircleUser,
  HardDrive,
} from 'lucide-react';
import type { SettingsCategoryId, SettingsSettingId } from '../../types/settings';
import { CONFIGURED_AGENT_IDS, agentLabel } from '../../../../shared/agents';
import type { TerminalPlatform } from '../../../../shared/terminal/terminalKeyPolicy';
import { rendererTerminalPlatform } from '../../utils/platformUtils';

export interface SettingsCategoryDefinition {
  id: SettingsCategoryId;
  label: string;
  description: string;
  icon: LucideIcon;
  settingIds: readonly SettingsSettingId[];
  aliases: readonly string[];
  availability?: { disabled: boolean; reason: string };
}

/**
 * The Terminal category's settings and search words on `platform`. A setting
 * one platform does not have is absent from its catalog and its search too.
 */
export function terminalSettingsFor(platform: TerminalPlatform): Pick<SettingsCategoryDefinition, 'settingIds' | 'aliases'> {
  const isMac = platform === 'mac';
  const isWindows = platform === 'windows';
  return {
    settingIds: [
      'terminal-font-family', 'terminal-font-size', 'terminal-power-mode',
      ...(isMac ? ['terminal-option-as-meta'] as const : []),
      'terminal-confirm-close', 'terminal-taken-keys', 'terminal-copy-on-select',
      ...(isWindows ? ['terminal-ctrl-c-copies-selection'] as const : []),
      'terminal-references-enabled', 'terminal-reference-paste-mode', 'terminal-reference-line-count', 'terminal-shell',
    ],
    aliases: [
      'font', 'shell', 'scrollback', 'gpu', 'battery', 'copy', 'select', 'selection', 'clipboard', 'popover', '@', 'mention', 'picker',
      'keyboard', 'keys', 'shortcuts', 'give back', 'close', 'confirm', 'running processes',
      ...(isMac ? ['option', 'meta', 'alt'] : []),
      ...(isWindows ? ['ctrl+c', 'interrupt'] : []),
    ],
  };
}

export const SETTINGS_CATEGORIES: readonly SettingsCategoryDefinition[] = [
  {
    id: 'general',
    label: 'General',
    description: 'Startup, quitting, application updates, feedback, power, port checks, pausing idle Panes, and opening files.',
    icon: Settings,
    settingIds: ['automatic-updates', 'check-updates-now', 'send-feedback', 'start-on-login', 'when-i-quit', 'keep-awake', 'background-activity', 'port-probes', 'resume-paused-on-open', 'auto-pause', 'html-file-open-mode'],
    aliases: ['startup', 'quit', 'exit', 'close window', 'keep running', 'menu bar', 'tray', 'stop agents', 'updates', 'feedback', 'bug report', 'feature request', 'github issue', 'login', 'sleep', 'caffeinate', 'awake', 'power', 'battery', 'plugged in', 'lid', 'background', 'low power', 'battery saver', 'ports', 'probe', 'listener', 'socket', 'oauth', 'callback', 'exclude', 'usage', 'pause', 'paused', 'resume', 'idle', 'auto-pause', 'html', 'preview', 'open html', 'explorer', 'source'],
  },
  {
    id: 'appearance',
    label: 'Appearance',
    description: 'Theme, scale, and sidebar presentation.',
    icon: Monitor,
    settingIds: ['appearance-mode', 'theme', 'system-light-theme', 'system-dark-theme', 'custom-theme', 'high-contrast', 'reduce-transparency', 'ui-scale', 'sidebar-pane-rows'],
    aliases: ['theme', 'display', 'sidebar', 'zoom', 'contrast', 'accessibility', 'custom theme', 'css', 'restyle', 'colors'],
  },
  {
    id: 'terminal',
    label: 'Terminal',
    description: 'Terminal display, keyboard, selection, references, shell, and power behavior.',
    icon: Terminal,
    ...terminalSettingsFor(rendererTerminalPlatform()),
  },
  {
    id: 'links',
    label: 'Links',
    description: 'Where links open, and your own clickable links in terminal output.',
    icon: Link,
    settingIds: ['links-open-in', 'custom-links'],
    aliases: ['link', 'url', 'regex', 'pattern', 'issue', 'ticket', 'jira', 'linear', 'tracker', 'clickable', 'browser', 'system browser', 'open in', 'BROWSER'],
  },
  {
    id: 'ai-agents',
    label: 'AI & Agents',
    description: 'Agent defaults, context, and CLI installations.',
    icon: Bot,
    settingIds: ['chat-tabs', 'chat-prompt-suggestions', 'chat-tab-keys', 'default-pane-chat-agent', 'mcp-registration', 'mcp-toolsets', 'answer-prompts-from-pane', 'usage-limit-mode', 'usage-limit-fallbacks', 'usage-limit-return', 'agent-farm-telemetry', 'agent-skill', 'agent-context', 'session-import', 'session-defaults', 'snooze-morning', 'claude-permissions', 'claude-executable'],
    aliases: ['usage limit', 'fallback', 'switch back', 'chat tabs', 'chat', 'pane chat', 'suggest next prompt', 'autocomplete', 'permission', 'auto mode', 'bypass', 'prompts', 'hooks', 'agents.md', 'mcp', 'tools', 'skill', 'import', 'migrate', 'conductor', 'agent farm', 'telemetry', 'snooze', 'morning'],
  },
  {
    id: 'agents',
    label: 'Agents',
    description: 'The agents this machine can open as chat tabs, and what each one supports.',
    icon: Boxes,
    settingIds: ['chat-agents'],
    aliases: ['agents', 'acp', 'install', 'chat agents', 'capabilities', 'full access', ...CONFIGURED_AGENT_IDS.map(id => agentLabel(id).toLowerCase())],
  },
  {
    id: 'accounts',
    label: 'Accounts',
    description: 'Your Claude and ChatGPT accounts on each of your computers.',
    icon: CircleUser,
    settingIds: ['accounts'],
    aliases: ['accounts', 'login', 'sign in', 'subscription', 'plan', 'chatgpt', 'default account'],
  },
  {
    id: 'notify',
    label: 'Approvals',
    description: 'What agents are waiting on you for, answered from any app.',
    icon: Inbox,
    settingIds: ['notify-enabled', 'notify-cards-on', 'notify-shortcut', 'notify-updates-hide-after', 'notify-sound', 'notify-show-details'],
    aliases: ['notify', 'approvals', 'questions', 'approve', 'answer', 'ask', 'strip', 'answer all', 'shortcut', 'updates', 'sound', 'details', 'inbox', 'show cards on', 'machine', 'computer'],
  },
  {
    id: 'usage',
    label: 'Usage & Limits',
    description: 'Agent token usage, costs, and subscription limits.',
    icon: Gauge,
    settingIds: ['usage-leaderboard'],
    aliases: ['codex', 'usage', 'limits', 'quota', 'plan', 'rate limit'],
  },
  {
    id: 'worktrees-git',
    label: 'Worktrees & Git',
    description: 'Defaults for commits, pull requests, new worktrees, opening them in your IDE, and how long archived folders are kept.',
    icon: GitBranch,
    settingIds: ['commit-footer', 'git-attribution', 'auto-rename-pr', 'worktree-file-sync', 'default-ide-command', 'archive-retention'],
    aliases: ['git', 'worktree', 'commit', 'pull request', 'pr', 'attribution', 'committer', 'author', 'ide', 'editor', 'open in ide', 'archive', 'retention', 'delete', 'cleanup', 'scratch', 'disk space'],
  },
  {
    id: 'machine-health',
    label: 'Machine health',
    description: 'Disk warnings, finished Panes, leaks, and what Pane may clean up by itself.',
    icon: HardDrive,
    settingIds: ['machine-health-notifications', 'machine-health-disk', 'machine-health-memory', 'machine-health-finished', 'machine-health-leak', 'machine-health-auto-archive', 'machine-health-auto-agent-temp', 'machine-health-auto-paused-scratch', 'machine-health-auto-archived-folders', 'machine-health-auto-pause', 'machine-health-run-now'],
    aliases: ['notifications', 'alerts', 'quiet', 'mute', 'storage', 'disk', 'disk space', 'free space', 'memory', 'ram', 'pressure', 'swap', 'leak', 'leaking', 'cleanup', 'clean up', 'resources', 'temp', 'tmp', 'snapshot', 'backup', 'finished', 'archive', 'processes'],
  },
  {
    id: 'notifications',
    label: 'Notifications',
    description: 'Desktop alerts, permissions, and sound.',
    icon: Bell,
    settingIds: ['notification-permission', 'notification-sound', 'desktop-notifications'],
    aliases: ['alerts', 'sound', 'desktop'],
  },
  {
    id: 'remote-access',
    label: 'Remote Access',
    description: 'Your machines, who can connect, and paired phones, computers and glasses.',
    icon: Link2,
    settingIds: ['remote-machines', 'remote-visibility', 'remote-address', 'remote-password', 'remote-pair-phone', 'remote-glasses', 'remote-linked-computers', 'remote-relay-address', 'remote-pane', 'remote-host-setup', 'remote-advanced-host'],
    aliases: ['remote pane', 'daemon', 'tailscale', 'cloud vm', 'vm', 'host', 'visibility', 'password', 'my machines', 'machines', 'switch machine', 'workspaces', 'glasses', 'even g2', 'phone', 'mobile', 'devices', 'connection code', 'qr', 'qr code', 'scan', 'pair', 'pair a phone', 'relay', 'relay address', 'self-host', 'linked computers', 'your computers', 'unlink'],
  },
  {
    id: 'devices',
    label: 'Devices',
    description: 'Phone simulators and emulators that agents open in a device tab.',
    icon: Smartphone,
    settingIds: ['devices-enabled', 'devices-max-booted', 'devices-ios-machine'],
    aliases: ['simulator', 'simulators', 'emulator', 'emulators', 'ios', 'iphone', 'android', 'xcode', 'device tools', 'device_open', 'simslim', 'mac'],
  },
  {
    id: 'browser',
    label: 'Browser',
    description: 'Pane\'s browser tabs, and what agents may do in them.',
    icon: Globe,
    settingIds: ['browser-agent-tools'],
    aliases: ['browser tools', 'browser_open', 'browser_snapshot', 'agent browser', 'web', 'tabs', 'evaluate', 'upload', 'playwright'],
  },
  {
    id: 'integrations',
    label: 'Integrations',
    description: 'Provider credentials and voice transcription.',
    icon: BrainCircuit,
    settingIds: ['voice-transcription', 'apns-credentials'],
    aliases: ['fal', 'openrouter', 'deepgram', 'voice', 'dictation', 'language', 'multilingual', 'apns', 'push', 'notifications', 'keys'],
  },
  {
    id: 'secrets',
    label: 'Secrets',
    description: 'Values agents use in commands and on websites, on every machine.',
    icon: KeyRound,
    settingIds: ['pane-secrets'],
    aliases: ['secret', 'secrets', 'api key', 'token', 'password', 'credentials', 'keychain', 'env', 'environment', 'runpane secrets'],
  },
  {
    id: 'shortcuts',
    label: 'Shortcuts',
    description: 'Application and terminal snippet hotkeys, and game controllers.',
    icon: Keyboard,
    settingIds: ['keyboard-shortcuts', 'arrow-keys-open-sessions', 'command-palette-shortcut', 'keyboard-shortcut-map', 'controller', 'kitty-keyboard', 'terminal-shortcuts'],
    aliases: ['hotkeys', 'keyboard', 'keybindings', 'keybinding', 'rebind', 'remap', 'agent shortcut', 'snippets', 'kitty', 'key reporting', 'controller', 'gamepad', 'game controller', 'xbox', 'playstation', 'nintendo', 'button letters'],
  },
  {
    id: 'privacy',
    label: 'Privacy',
    description: 'Analytics, data-sharing choices, and browser logins.',
    icon: Shield,
    settingIds: ['analytics', 'pane-cloud-service', 'pane-cloud-account', 'pane-cloud-ask', 'browser-data'],
    aliases: ['analytics', 'telemetry', 'tracking', 'browser', 'cookies', 'logins', 'sign out'],
  },
  {
    id: 'import-export',
    label: 'Import & Export',
    description: 'Move your Pane setup between computers.',
    icon: ArrowUpDown,
    settingIds: ['setup-transfer'],
    aliases: ['export', 'import', 'backup', 'transfer', 'move', 'new computer', 'settings file'],
  },
  {
    id: 'advanced',
    label: 'Advanced',
    description: 'Diagnostics, terminal backend, environment paths, and experimental features.',
    icon: SlidersHorizontal,
    settingIds: ['verbose-logging', 'journey-timings', 'pty-host', 'additional-paths', 'mission-control', 'notes', 'session-groups', 'pane-cloud', 'session-workers', 'session-workers-existing', 'remote-screen', 'remote-screen-computers', 'auto-continue', 'profiles', 'attention-inbox'],
    aliases: ['debug', 'verbose', 'developer', 'performance', 'timings', 'pty', 'path', 'experimental', 'mission control', 'inbox', 'attention', 'session groups', 'groups', 'branches', 'workers', 'auto-continue', 'auto continue sessions', 'wake orchestrator', 'profiles', 'agent farm', 'telemetry'],
  },
] as const;

export function settingDomId(settingId: SettingsSettingId): string {
  return `settings-${settingId}`;
}

/** Categories whose name, description or search words contain every word typed. */
export function matchSettingsCategories(categories: readonly SettingsCategoryDefinition[], query: string): readonly SettingsCategoryDefinition[] {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return categories;
  return categories.filter(category => {
    const text = [category.label, category.description, ...category.aliases].join(' ').toLowerCase();
    return words.every(word => text.includes(word));
  });
}
