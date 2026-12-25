import { createHash } from 'crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { isDeepStrictEqual } from 'util';
import { boundary, decodeOptionalBoundary, type JsonObject, type JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { getAppSubdirectory } from '../../utils/appDirectory';
import { PROMPT_PATH, RELEASE_PATH, type ClaudePromptBridge } from './claudePromptBridge';
import { claudeCheckBacks, ROUTE as CHECK_BACK_PATH } from './claudeCheckBacks';
import { mergeClaudeSettings, mergeClaudeSettingsFlag, type ClaudeSettings } from './claudeLaunchSettings';

const TOKEN_HEADER = 'X-Pane-Hook-Token';
const PROMPT_HOOK_ROUTES = [PROMPT_PATH, RELEASE_PATH] as const;
const PANE_HOOK_ROUTES: ReadonlySet<string> = new Set([...PROMPT_HOOK_ROUTES, CHECK_BACK_PATH]);

const paneHookSchema = boundary.object({
  type: boundary.literal('http'),
  url: boundary.string,
  headers: boundary.object({ [TOKEN_HEADER]: boundary.nonEmptyString }),
});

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
 *
 * Reusing the file renews tokens a prior terminal's teardown revoked and replaces the superseded
 * Pane hooks with the fresh ones, leaving the user's own hooks alone. If a hook service is no
 * longer available, its stale Pane hooks are removed from the reused file instead.
 */
export function withClaudePromptHooks(panelId: string, command: string, cwd: string, shellType: string | undefined, extra?: ClaudeSettings): string | undefined {
  const directory = getAppSubdirectory('claude-prompts');
  const file = path.join(directory, `${createHash('sha256').update(panelId).digest('hex').slice(0, 32)}.json`);
  // Reusing the file must not duplicate hooks, but a prior terminal's teardown may have revoked
  // the tokens it holds. Renew whichever token is missing instead of launching with a dead file.
  const reused = command.includes(file);
  const promptLive = bridge?.hasToken(panelId) ?? false;
  const checkBackLive = claudeCheckBacks.hasToken(panelId);
  const promptHooks = reused && promptLive ? undefined : bridge?.hookSettings(panelId);
  const checkBackHooks = reused && checkBackLive ? undefined : claudeCheckBacks.hookSettings(panelId);
  const mintedPrompt = promptHooks !== undefined;
  const mintedCheckBack = checkBackHooks !== undefined;
  // A route whose service cannot mint a fresh token must not keep calling a dead one.
  const staleRoutes = new Set<string>();
  if (reused && !promptLive && !mintedPrompt) for (const route of PROMPT_HOOK_ROUTES) staleRoutes.add(route);
  if (reused && !checkBackLive && !mintedCheckBack) staleRoutes.add(CHECK_BACK_PATH);
  const rollback = () => {
    if (mintedPrompt) bridge?.forgetPanel(panelId);
    if (mintedCheckBack) claudeCheckBacks.forgetPanel(panelId);
  };
  const own = [promptHooks, checkBackHooks, ...(reused ? [] : [CONVERSATION_HOOK])];
  const settings = [...own, extra].filter((value): value is ClaudeSettings => value !== undefined);
  if (settings.length === 0) {
    if (staleRoutes.size > 0) stripStalePaneHooks(file, staleRoutes);
    return command;
  }
  const merged = mergeClaudeSettingsFlag({ command, cwd, shellType, file, extra: settings.reduce(mergeClaudeSettings, {}) });
  if (!merged) {
    rollback();
    console.warn(`[Claude prompts] Panel ${panelId} launches without Pane's prompt hooks: its command's --settings could not be merged.`);
    return undefined;
  }
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    // These routes authenticate one launch; a renewed hook replaces the old one instead of
    // leaving Claude to call both the revoked and fresh token through the normal list merge.
    let launchSettings = mintedPrompt || mintedCheckBack ? withoutSupersededPaneHooks(merged.settings) : merged.settings;
    if (staleRoutes.size > 0) launchSettings = withoutPaneHookRoutes(launchSettings, staleRoutes);
    writeFileSync(file, JSON.stringify(launchSettings), { mode: 0o600 });
  } catch (error) {
    rollback();
    console.warn(`[Claude prompts] Panel ${panelId} launches without Pane's prompt hooks: ${file} could not be written (${error instanceof Error ? error.message : String(error)}).`);
    return undefined;
  }
  return merged.command;
}

/** Keep the last Pane HTTP hook for each route within one event (the newly merged one). */
function withoutSupersededPaneHooks(settings: ClaudeSettings): ClaudeSettings {
  const hooks = asObject(settings.hooks);
  if (!hooks) return settings;
  const events = Object.fromEntries(Object.entries(hooks).map(([event, groups]) => {
    if (!Array.isArray(groups)) return [event, groups];
    const seen = new Set<string>();
    const kept = [...groups].reverse().flatMap(group => {
      const item = asObject(group);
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

/** Remove Pane's hooks for routes whose service is gone, and any groups or events they leave empty. */
function withoutPaneHookRoutes(settings: ClaudeSettings, routes: ReadonlySet<string>): ClaudeSettings {
  const hooks = asObject(settings.hooks);
  if (!hooks) return settings;
  const events: JsonObject = {};
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) {
      events[event] = groups;
      continue;
    }
    let removed = false;
    const kept = groups.flatMap(group => {
      const item = asObject(group);
      if (!item || !Array.isArray(item.hooks)) return [group];
      const calls = item.hooks.filter(call => {
        const route = paneHookRoute(call);
        return route === undefined || !routes.has(route);
      });
      if (calls.length === item.hooks.length) return [group];
      removed = true;
      return calls.length > 0 ? [{ ...item, hooks: calls }] : [];
    });
    if (!removed) {
      events[event] = groups;
      continue;
    }
    if (kept.length > 0) events[event] = kept;
  }
  return { ...settings, hooks: events };
}

/**
 * Best-effort cleanup for a reused file when there is nothing else to write. A missing, unreadable
 * or unwritable file is left alone: the launch must not fail because of cleanup.
 */
function stripStalePaneHooks(file: string, routes: ReadonlySet<string>): void {
  try {
    const settings = decodeOptionalBoundary(JSON.parse(readFileSync(file, 'utf8')), boundary.jsonObject);
    if (!settings) return;
    const stripped = withoutPaneHookRoutes(settings, routes);
    if (isDeepStrictEqual(stripped, settings)) return;
    writeFileSync(file, JSON.stringify(stripped), { mode: 0o600 });
  } catch {
    // The launch keeps whatever the file already holds.
  }
}

/** Only Pane's own authenticated routes, never a user's other HTTP hooks. */
function paneHookRoute(value: JsonValue): string | undefined {
  const hook = decodeOptionalBoundary(value, paneHookSchema);
  if (!hook) return undefined;
  try {
    const url = new URL(hook.url);
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && PANE_HOOK_ROUTES.has(url.pathname) ? url.pathname : undefined;
  } catch {
    return undefined;
  }
}

function asObject(value: JsonValue | undefined): JsonObject | undefined {
  return decodeOptionalBoundary(value, boundary.jsonObject);
}
