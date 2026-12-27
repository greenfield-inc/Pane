import os from 'node:os';
import { boundary, decodeBoundary, type JsonValue } from './boundaryDecoder';
import type { ParsedArgs } from './commands';
import { invokeDaemon, invokeRemoteDaemon } from './daemonClient';
import { browserWorkspaceNext, listGap, readMachines, SIGN_IN_CHECK, workspaceTarget } from './workspace';
import { describeFailure, RunpaneError } from './errors';
import { refuseTeammate } from './secrets';

const hint = boundary.object({
  hasCookie: boundary.boolean,
  newestCookieAgeSeconds: boundary.nullable(boundary.number),
  tabIds: boundary.array(boundary.string),
});

export async function runBrowserSignedIn(parsed: ParsedArgs): Promise<number> {
  const { site, allMachines } = decodeBoundary(parsed.browserRequest ?? {}, boundary.object({
    site: boundary.optional(boundary.string), allMachines: boundary.optional(boundary.boolean),
  }));
  if (!site || !/^[^\s/:@?#\\]+$/u.test(site)) {
    throw new RunpaneError('ERR_BROWSER_INVALID_REQUEST', 'Check a domain on one computer or across your workspace. Nothing ran.', SIGN_IN_CHECK);
  }
  if (process.env.PANE_TEAMMATE_LOGIN) {
    throw new RunpaneError('ERR_BROWSER_OWNER_REQUIRED', 'Only the owner can check browser sign-ins. Nothing was read.', 'Ask the owner to check on their computer.');
  }
  const channel = 'runpane:browser:signed-in';
  const args = [{ site }];
  const check = async (machine: string, request: () => Promise<ReturnType<typeof hint.decode>>, local = false) => {
    try {
      return { machine, ...await request() };
    } catch (error) {
      const { code } = describeFailure(error);
      if (code === 'ERR_BROWSER_INVALID_REQUEST') throw new RunpaneError(code, 'The sign-in check needs a site domain. Nothing was read.', 'Pass --site example.com.');
      if (local && code === 'ERR_BROWSER_OWNER_REQUIRED') throw new RunpaneError(code, 'Only the owner can check browser sign-ins. Nothing was read.', 'Ask the owner to check on their computer.');
      const reason = code === 'ERR_BROWSER_TOOLS_OFF' ? 'Enable Agent browser tools in Settings > Browser.'
        : code === 'ERR_BROWSER_OWNER_REQUIRED' ? 'Check from your own full-access device.'
          : 'Check access with runpane workspace list and make sure Pane is up to date.';
      return { machine, error: `${code}: ${reason}` };
    }
  };
  const local = await check(os.hostname(), () => invokeDaemon(channel, args, hint, { paneDir: parsed.paneDir }), true);
  const workspace = allMachines ? await readMachines(parsed.paneDir) : undefined;
  const warning = workspace && listGap(workspace);
  if (workspace?.ok) local.machine = workspace.self.name;
  const peers = workspace?.ok ? workspace.machines.filter(peer => peer.mine && !peer.excludeBrowser) : [];
  const remote = await Promise.all(peers.map(peer => {
    return check(warning ? peer.id : peer.name, () => invokeRemoteDaemon(workspaceTarget(peer), channel, args, hint, 10_000, true));
  }));
  const machines = [local, ...remote];
  if (machines.every(row => row.error)) {
    throw new RunpaneError('ERR_BROWSER_CHECK_FAILED', 'No computer could check this site. Nothing changed.', machines.map(row => `${row.machine}: ${row.error}`).join(' '));
  }
  const next = [];
  if ('hasCookie' in local && local.hasCookie) {
    next.push('In a Pane here, open the site with runpane browser open --url <url> --json. Use the returned tab ID with runpane browser snapshot --tab <id>.');
  }
  const other = remote.find(row => 'hasCookie' in row && row.hasCookie);
  if (other) next.push(browserWorkspaceNext(other.machine));
  else if (!allMachines) next.push(`Check other computers with ${SIGN_IN_CHECK}.`);
  else next.push(`If the page still asks for sign-in, ask the person to press View live on the ${local.machine} tab, then Take over, and sign in there.`);
  const note = 'A cookie is a hint, not proof of sign-in. Age is unknown for cookies set before Pane started.';
  console.log(JSON.stringify({ ok: true, machines, note, next: next.join(' '), warning }, null, 2));
  return 0;
}

/** Flags that take a value, by request field. Numbers and JSON arrays are parsed here; Pane checks the rest. */
export const BROWSER_VALUE_FLAGS = new Map<string, { field: string; kind: 'text' | 'number' | 'list' }>([
  ['--site', { field: 'site', kind: 'text' }],
  ['--tab', { field: 'tab', kind: 'text' }],
  ['--url', { field: 'url', kind: 'text' }],
  ['--ref', { field: 'ref', kind: 'text' }],
  ['--x', { field: 'x', kind: 'number' }],
  ['--y', { field: 'y', kind: 'number' }],
  ['--button', { field: 'button', kind: 'text' }],
  ['--text', { field: 'text', kind: 'text' }],
  // `browser fill` names a secret; its value never passes through here.
  ['--project', { field: 'project', kind: 'text' }],
  ['--name', { field: 'name', kind: 'text' }],
  ['--key', { field: 'key', kind: 'text' }],
  ['--values', { field: 'values', kind: 'list' }],
  ['--dx', { field: 'dx', kind: 'number' }],
  ['--dy', { field: 'dy', kind: 'number' }],
  ['--timeout-ms', { field: 'timeoutMs', kind: 'number' }],
  ['--expression', { field: 'expression', kind: 'text' }],
  ['--paths', { field: 'paths', kind: 'list' }],
]);

export const BROWSER_BOOLEAN_FLAGS = new Map<string, string>([
  ['--all-machines', 'allMachines'],
  ['--full-page', 'fullPage'],
  ['--double', 'double'],
  ['--clear', 'clear'],
  ['--submit', 'submit'],
  ['--back', 'back'],
  ['--forward', 'forward'],
  ['--reload', 'reload'],
  ['--accept', 'accept'],
  ['--dismiss', 'dismiss'],
  ['--confirm-site', 'confirmSite'],
]);

export type BrowserRequest = Record<string, string | number | boolean | string[]>;

/** Reads one browser flag's value into the request, or throws when it is malformed. */
export function setBrowserFlag(request: BrowserRequest, flag: string, value: string): void {
  const spec = BROWSER_VALUE_FLAGS.get(flag);
  if (!spec) return;
  if (spec.kind === 'number') {
    const number = Number(value);
    if (value.trim() === '' || !Number.isFinite(number)) throw new RunpaneError('ERR_BROWSER_INVALID_REQUEST', `${flag} takes a number, not "${value}". Nothing ran.`, `Pass a number, such as ${flag} 120.`);
    request[spec.field] = number;
    return;
  }
  if (spec.kind === 'list') {
    const earlier = request[spec.field];
    request[spec.field] = [...(Array.isArray(earlier) ? earlier : []), ...listValue(flag, value)];
    return;
  }
  request[spec.field] = value;
}

/** A JSON array of strings (what an MCP call sends), or one plain value. */
function listValue(flag: string, value: string): string[] {
  if (!value.trimStart().startsWith('[')) return [value];
  try {
    return decodeBoundary(JSON.parse(value), boundary.array(boundary.string));
  } catch {
    throw new RunpaneError('ERR_BROWSER_INVALID_REQUEST', `${flag} takes a JSON array of strings or one value, and "${value}" is neither. Nothing ran.`, `Pass ${flag} '["first","second"]'.`);
  }
}

/** Screenshots, evaluate and waits can take a while; a call also waits while the person drives (4 minutes). */
const CALL_TIMEOUT_MS = 5 * 60_000;

const textFields = boundary.object({ snapshot: boundary.optional(boundary.string), path: boundary.optional(boundary.string), tabs: boundary.optional(boundary.json), value: boundary.optional(boundary.json) });
const tabResult = boundary.object({ tab: boundary.optional(boundary.string), url: boundary.optional(boundary.string), title: boundary.optional(boundary.string) });

export async function runBrowser(parsed: ParsedArgs): Promise<number> {
  const verb = parsed.command.slice('browser '.length);
  if (verb === 'fill') refuseTeammate('fill a secret');
  const request = parsed.browserRequest ?? {};
  const result = await invokeDaemon(`runpane:browser:${verb}`, [request], boundary.json, { paneDir: parsed.paneDir, timeoutMs: CALL_TIMEOUT_MS });
  console.log(parsed.json ? JSON.stringify(result, null, 2) : humanText(verb, result));
  return 0;
}

/** What a person reading the terminal wants from each result. */
function humanText(verb: string, result: JsonValue): string {
  // Every browser result is an object with these optional fields.
  const fields = decodeBoundary(result, textFields);
  if (verb === 'snapshot' && fields.snapshot !== undefined) return fields.snapshot;
  if (verb === 'screenshot' && fields.path !== undefined) return fields.path;
  if (verb === 'tabs' || verb === 'evaluate') return JSON.stringify(verb === 'tabs' ? fields.tabs : fields.value, null, 2);
  const tab = decodeBoundary(result, tabResult);
  return [tab.tab, tab.url, tab.title].filter(Boolean).join('\t');
}
