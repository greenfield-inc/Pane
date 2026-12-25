import { createHash } from 'crypto';
import { mkdirSync, writeFileSync } from 'fs';
import path from 'path';
import type { JsonObject, JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { getAppSubdirectory } from '../../utils/appDirectory';
import type { ClaudePromptBridge } from './claudePromptBridge';
import { claudeCheckBacks } from './claudeCheckBacks';
import { mergeClaudeSettings, mergeClaudeSettingsFlag, type ClaudeSettings } from './claudeLaunchSettings';

let bridge: ClaudePromptBridge | undefined;

/** Set once Notify starts; Claude tabs launched before then start without Pane's prompt hooks. */
export function setClaudePromptBridge(next: ClaudePromptBridge | undefined): void {
  bridge = next;
}

/**
 * Claude reports the conversation it is on to Pane at start, /resume, /clear and compact (D-269), with
 * Notify on or off. `runpane panels conversation --hook` reads the hook's JSON, prints nothing and always
 * exits 0; the guard keeps a shell without Pane's runpane quiet too.
 */
export const CONVERSATION_HOOK: ClaudeSettings = {
  hooks: {
    SessionStart: [{ hooks: [{ type: 'command', timeout: 5, command: '[ -n "$PANE_RUNPANE_BIN" ] && "$PANE_RUNPANE_BIN" panels conversation --hook >/dev/null 2>&1; exit 0' }] }],
  },
};

/**
 * A direct Claude launch in `panelId` with Pane's prompt hooks and its conversation hook, and any `extra` settings, merged
 * into the one `--settings` file Claude reads (owner-only, in Pane's app folder). A command that
 * already names that file keeps the hooks it holds. Returns the command unchanged when there is
 * nothing to add, and undefined when Pane can't merge what the command already passes or can't
 * write the file; the caller then launches its own command, without Pane's prompt hooks.
 */
export function withClaudePromptHooks(panelId: string, command: string, cwd: string, shellType: string | undefined, extra?: ClaudeSettings): string | undefined {
  const directory = getAppSubdirectory('claude-prompts');
  const file = path.join(directory, `${createHash('sha256').update(panelId).digest('hex').slice(0, 32)}.json`);
  // Reusing the file must not duplicate hooks, but a prior terminal's teardown may have revoked
  // the tokens it holds. Renew whichever token is missing instead of launching with a dead file.
  const reused = command.includes(file);
  const promptHooks = reused && bridge?.hasToken(panelId) ? undefined : bridge?.hookSettings(panelId);
  const checkBackHooks = reused && claudeCheckBacks.hasToken(panelId) ? undefined : claudeCheckBacks.hookSettings(panelId);
  const own = [promptHooks, checkBackHooks, ...(reused ? [] : [CONVERSATION_HOOK])];
  const settings = [...own, extra].filter((value): value is ClaudeSettings => value !== undefined);
  if (settings.length === 0) return command;
  const merged = mergeClaudeSettingsFlag({ command, cwd, shellType, file, extra: settings.reduce(mergeClaudeSettings, {}) });
  if (!merged) {
    console.warn(`[Claude prompts] Panel ${panelId} launches without Pane's prompt hooks: its command's --settings could not be merged.`);
    return undefined;
  }
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    // These routes authenticate one launch; a renewed hook replaces the old one instead of
    // leaving Claude to call both the revoked and fresh token through the normal list merge.
    const launchSettings = promptHooks || checkBackHooks ? withoutSupersededPaneHooks(merged.settings) : merged.settings;
    writeFileSync(file, JSON.stringify(launchSettings), { mode: 0o600 });
  } catch (error) {
    console.warn(`[Claude prompts] Panel ${panelId} launches without Pane's prompt hooks: ${file} could not be written (${error instanceof Error ? error.message : String(error)}).`);
    return undefined;
  }
  return merged.command;
}

/** Keep the last Pane HTTP hook for each route within one event (the newly merged one). */
function withoutSupersededPaneHooks(settings: ClaudeSettings): ClaudeSettings {
  const hooks = object(settings.hooks);
  if (!hooks) return settings;
  const events = Object.fromEntries(Object.entries(hooks).map(([event, groups]) => {
    if (!Array.isArray(groups)) return [event, groups];
    const seen = new Set<string>();
    const kept = [...groups].reverse().flatMap(group => {
      const item = object(group);
      if (!item || !Array.isArray(item.hooks)) return [group];
      const calls = [...item.hooks].reverse().filter(call => {
        const route = paneHookRoute(call);
        if (!route) return true;
        if (seen.has(route)) return false;
        seen.add(route);
        return true;
      }).reverse();
      return calls.length > 0 ? [{ ...item, hooks: calls }] : [];
    }).reverse();
    return [event, kept];
  }));
  return { ...settings, hooks: events };
}

/** Only Pane's own authenticated routes, never a user's other HTTP hooks. */
function paneHookRoute(value: JsonValue): string | undefined {
  const hook = object(value);
  if (hook?.type !== 'http' || typeof hook.url !== 'string') return undefined;
  try {
    const url = new URL(hook.url);
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && ['/claude/prompt', '/claude/release', '/check-back'].includes(url.pathname) ? url.pathname : undefined;
  } catch {
    return undefined;
  }
}

function object(value: JsonValue | undefined): JsonObject | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}
