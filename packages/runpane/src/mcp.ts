import { spawn } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { boundary, decodeBoundary, type JsonObject, type JsonValue } from './boundaryDecoder';
import { loadDocs } from './docs';
import { splitWorkspacePassThrough } from './commands';
import { RUNPANE_CONTRACT } from './generated/contract';
import { buildMcpTools, buildToolArgv, CONFIRM_FLAG, mcpContractWithoutTodos, type McpTool } from './mcpTools';
import { isTodoCommand, todosDisabledError, todosOn } from './todosFeature';
import { ProtocolError, ProtocolErrorCode, Server, serveStdio, StdioServerTransport, type AuthInfo, type JSONRPCMessage, type McpRequestContext } from './mcpSdk';
import { getWrapperVersion } from './version';
import type { RunpaneFailure } from './errors';
import { agentsIntroForInstructions, claudeMdHasPaneGuidance, scratchRule } from './paneIntro';

// A type alias, unlike an interface, is assignable to the SDK's open result type.
type ToolResult = {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
  structuredContent?: JsonObject;
  isError?: boolean;
};

const DEFAULT_TOOLSETS = ['core'];
// Every agent runs its own long-lived server, so it trades a little GC time for a tighter heap:
// 42 MB settled footprint becomes 28 MB, tool-call latency is unchanged, startup is ~20 ms slower.
const SERVER_V8_FLAGS = '--optimize-for-size';
const DOCS_URI_PREFIX = 'runpane-docs:';

/** D-127: inside Pane, browser work goes through browser_*; stated once, in the agent context Pane writes into repos. */
const BROWSER_RULE = RUNPANE_CONTRACT.agentContext.managedBlock.find((line) => line.startsWith('Browser work in Pane:')) ?? '';
// Every request an agent makes carries these, so they hold only what it needs before it picks a
// tool; each tool's description, read when the agent loads it, says the rest.
const TOOL_GUIDE = [
  'Each tool runs the matching `runpane` command against the running Pane app and returns its `--json` output.',
  '- `sessions_create` starts a Session, where a workstream lives. A new Pane creates a worktree that installs and builds, so create one only when the work\'s branch has none; add later agents with `agents_start` or `panels_create` and `pane: <id>` (inside a Pane, `$PANE_SESSION_ID` is its id).',
  '- `agents_start` starts an agent on a task, `agents_status` checks on it, `agents_send` sends it a follow-up, and `agents_ask` asks any agent and model one read-only question and returns the answer without a tab. `panels_input` sends named keys (for example `down,enter`) to answer a menu or prompt in an agent\'s terminal. Ask the user before answering trust or permission prompts.',
  '- Ids come from `repos_list`, `panes_list`, `workspace_state` and `agents_start`.',
  '- Pass `yes: true` to a tool that changes state only when the user asked for that change or your Pane instructions authorize it; without it the call is refused and nothing happens.',
  '- `panels_open` shows the user a page, report, file or local dev server as a tab beside the agent.',
  '- `device_open` boots an iOS simulator or Android emulator for this Pane and shows it in a tab beside you (iOS runs on a linked Mac when this machine has no Xcode); then `device_screenshot`, `device_act` (agent-device commands: `open <app id>`, `snapshot -i`, `press @eN`), `device_run` to build and run your app, and `device_close`.',
  '- `browser_open` opens a page in a browser tab beside you; read it with `browser_snapshot`, act by ref with `browser_click`, `browser_type` and the other `browser_*` tools, and see it with `browser_screenshot`.',
  `- ${BROWSER_RULE}`,
  '- `docs_search` and `docs_read` answer how Pane works.',
];
const INSTRUCTIONS = [
  // Pane's model first: the intro and the scratch rule, from the contract.
  agentsIntroForInstructions(),
  `- ${scratchRule()}`,
  ...TOOL_GUIDE,
  '- `notify` asks the person something (a choice, an approval, a short answer) through Pane, on screen even when they are in another app, and waits for the answer; its description says how to write the card.',
].join('\n');
// Claude Code also reads Pane's CLAUDE.md block, which states the intro, the scratch rule and how
// to reach the person, so it gets those once, from there.
const INSTRUCTIONS_BESIDE_CLAUDE_MD = TOOL_GUIDE.join('\n');
// Claude Code names itself `claude-code` at initialize; Pane's HTTP endpoint names its tabs' agent by label.
// Exact, unlike LONG_WAIT_CLIENTS: only Claude Code itself reads ~/.claude/CLAUDE.md, while any
// client named after Claude Code or Codex holds a call open.
const CLAUDE_CODE = /^(claude-code|claude)$/i;

// The lists change with a new runpane version, which restarts this server, and with the To-dos
// setting (T-39), which a client caching the list sees within this hour or on its next start.
const LIST_CACHE = { ttlMs: 3_600_000, cacheScope: 'public' } as const;

// A call that waits on the person reports progress this often, which keeps Claude Code's
// 30-minute idle window for stdio servers open.
const PROGRESS_INTERVAL_MS = 60_000;
// Clients other than these end a tool call after a fixed limit (Cursor's CLI: 60 s), so notify
// returns `waiting` before then and the agent resumes.
const LONG_WAIT_CLIENTS = /claude-code|codex/i;
const NOTIFY_RETURN_AFTER_MS = 50_000;
const AGENT_NAMES: readonly [RegExp, string][] = [[/claude/i, 'Claude'], [/codex/i, 'Codex'], [/cursor/i, 'Cursor']];

// 2026-07-28 requests carry the client's name; 2025 clients gave it at initialize.
const clientInfoEnvelope = boundary.optional(boundary.object({
  'io.modelcontextprotocol/clientInfo': boundary.optional(boundary.object({ name: boundary.string })),
}));

// The opening message names the client: a 2025 `initialize` in its params, a 2026-07-28 request in its envelope.
const openingMessage = boundary.object({
  params: boundary.optional(boundary.object({
    clientInfo: boundary.optional(boundary.object({ name: boundary.string })),
    _meta: clientInfoEnvelope,
  })),
});

/** The name a message gives its client, if any. */
function clientNameOf(message: JSONRPCMessage): string | undefined {
  try {
    const params = decodeBoundary(message, openingMessage).params;
    return params?.clientInfo?.name ?? params?._meta?.['io.modelcontextprotocol/clientInfo']?.name;
  } catch {
    return undefined;
  }
}

interface McpServerOptions {
  toolsets?: readonly string[];
  readOnly?: boolean;
}

/** Toolsets older Panes served. A saved `--toolsets` that names one still starts, and serves nothing for it. */
const RETIRED_TOOLSETS = ['profiles'];

/** The tools a `--toolsets` / `--read-only` selection serves. `all` and `read` are built in. */
function selectTools(tools: readonly McpTool[], options: McpServerOptions, every: readonly McpTool[] = tools): McpTool[] {
  const wanted = new Set(options.toolsets && options.toolsets.length > 0 ? options.toolsets : DEFAULT_TOOLSETS);
  // Toolset names come from every tool, so `--toolsets todos` still starts while To-dos is off (and serves none).
  const known = new Set(['all', 'read', ...every.flatMap((tool) => tool.toolsets)]);
  const unknown = [...wanted].filter((name) => !known.has(name) && !RETIRED_TOOLSETS.includes(name));
  if (unknown.length > 0) {
    throw new Error(`Unknown toolset(s): ${unknown.join(', ')}. Choose from: ${[...known].sort().join(', ')}.`);
  }
  return tools.filter((tool) => {
    const readOnly = tool.annotations.readOnlyHint;
    if (options.readOnly && !readOnly) return false;
    return wanted.has('all') || (wanted.has('read') && readOnly) || tool.toolsets.some((name) => wanted.has(name));
  });
}

/**
 * Runs one `runpane` command for a tool call and returns what it printed. `env` adds to the
 * command's environment; `auth` is who the HTTP transport authenticated (absent over stdio).
 */
export type RunCli = (argv: string[], signal: AbortSignal, env: NodeJS.ProcessEnv, auth: AuthInfo | undefined) => Promise<{ code: number; stdout: string; stderr: string }>;

export interface PaneMcpServerOptions extends McpServerOptions {
  runCli: RunCli;
  /**
   * Who the client is when the request doesn't say. Over stateless HTTP a 2025-era client names
   * itself only at `initialize`, so later calls arrive unnamed; Pane names them from the tab, and
   * says whether that agent holds a tool call open while `notify` waits for the person. The name
   * also picks the server's instructions: Claude Code skips what its CLAUDE.md already says, read
   * with `env` (the agent's environment) when given, else this server's own.
   */
  clientFor?: (auth: AuthInfo | undefined) => { name: string; waitsLong: boolean; env?: NodeJS.ProcessEnv } | undefined;
  /**
   * Whether To-dos is on (T-39), asked on every tools/list, tools/call and resources request so a
   * flip in Settings shows on the client's next list. Defaults to `todosEnabled` in the config of
   * PANE_DIR (else ~/.pane); Pane's own endpoint passes its data directory's setting.
   */
  todosEnabled?: () => boolean;
}

/**
 * Serves the selected contract commands as MCP tools, and Pane's docs as resources, over stdio.
 * Speaks the 2026-07-28 revision and the 2025 `initialize` handshake current clients still use.
 * Only JSON-RPC goes to stdout; the child CLI's output is captured, never passed through.
 */
export async function runMcpServer(options: McpServerOptions = {}): Promise<number> {
  setFlagsFromString(SERVER_V8_FLAGS);
  // The client names itself in the opening message, which arrives before the server is built.
  let opener: string | undefined;
  let createServer: (context?: McpRequestContext) => Server;
  try {
    createServer = paneMcpServerFactory({ ...options, runCli: runSelf, clientFor: () => opener === undefined ? undefined : { name: opener, waitsLong: LONG_WAIT_CLIENTS.test(opener) } });
  } catch (error) {
    process.stderr.write(`runpane mcp: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  const wire = new StdioServerTransport();
  const handle = serveStdio(createServer, { transport: wire, onerror: (error) => process.stderr.write(`runpane mcp: ${error.message}\n`) });
  const deliver = wire.onmessage;
  wire.onmessage = (message) => {
    opener ??= clientNameOf(message);
    deliver?.(message);
  };
  await new Promise<void>((resolve) => process.stdin.once('close', resolve).once('end', resolve));
  await handle.close();
  return 0;
}

/**
 * Makes Pane's MCP server for any transport: stdio here, and Pane's own HTTP endpoint for the
 * agents it starts (mcpHttp.ts). Throws when a toolset name is unknown.
 */
export function paneMcpServerFactory(options: PaneMcpServerOptions): (context?: McpRequestContext) => Server {
  const todosEnabled = options.todosEnabled ?? (() => todosOn());
  // Both views are built up front (a toolset name that is unknown throws here), then each request
  // serves the one the To-dos setting picks.
  const allTools = buildMcpTools();
  const views = new Map([true, false].map((todos) => [todos, toolView(todos ? allTools : buildMcpTools(mcpContractWithoutTodos()), options, allTools)]));
  const view = () => views.get(todosEnabled()) ?? toolView(allTools, options, allTools);
  // The docs ship with this build, so one read per To-dos setting serves every request (Pane's endpoint serves many agents).
  const docs = new Map<boolean, ReturnType<typeof loadDocs>>();
  const bundledDocs = () => {
    const todos = todosEnabled();
    const loaded = docs.get(todos) ?? loadDocs(undefined, todos);
    docs.set(todos, loaded);
    return loaded;
  };

  return (context) => {
    const client = options.clientFor?.(context?.authInfo);
    const server = new Server(
      { name: 'pane', title: 'Pane', version: getWrapperVersion() },
      {
        capabilities: { tools: {}, resources: {} },
        instructions: CLAUDE_CODE.test(client?.name ?? '') && claudeMdHasPaneGuidance(client?.env) ? INSTRUCTIONS_BESIDE_CLAUDE_MD : INSTRUCTIONS,
        cacheHints: { 'tools/list': LIST_CACHE, 'resources/list': LIST_CACHE },
      },
    );
    server.setRequestHandler('tools/list', () => view().listResult);
    server.setRequestHandler('tools/call', (request, ctx) => {
      const { toolsByName, rewrite, allTools: servedTools } = view();
      const tool = toolsByName.get(request.params.name);
      if (!tool && !todosEnabled() && allTools.some((candidate) => candidate.name === request.params.name && isTodoCommand(candidate.command))) {
        const refusal = todosDisabledError();
        return errorResult(`${refusal.message}\nNext: ${refusal.next ?? ''}\nCode: ${refusal.code}`);
      }
      if (!tool) {
        const other = servedTools.find((candidate) => candidate.name === request.params.name);
        const set = other?.toolsets[0] ?? 'all';
        const hint = other
          ? ` It is in the "${set}" toolset: add it with \`runpane mcp --toolsets ${set}\` (or all), or in Pane under Settings > AI & Agents.`
          : ' Call tools/list for the available tools.';
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown tool: ${request.params.name}.${hint}`);
      }
      let input: JsonObject;
      try {
        input = decodeBoundary(request.params.arguments ?? {}, boundary.jsonObject);
      } catch (error) {
        return errorResult(`Invalid arguments for ${tool.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
      const named = decodeBoundary(ctx.mcpReq.envelope, clientInfoEnvelope)?.['io.modelcontextprotocol/clientInfo']?.name
        ?? server.getClientVersion()?.name;
      const client = named ? { name: named, waitsLong: LONG_WAIT_CLIENTS.test(named) } : options.clientFor?.(context?.authInfo) ?? { name: '', waitsLong: false };
      const progressToken = ctx.mcpReq._meta?.progressToken;
      let progress = 0;
      const ticker = progressToken === undefined ? undefined : setInterval(() => {
        progress += 1;
        ctx.mcpReq.notify({ method: 'notifications/progress', params: { progressToken, progress } }).catch(() => {});
      }, PROGRESS_INTERVAL_MS);
      return callTool(tool, input, ctx.mcpReq.signal, rewrite, (argv, signal, env) => options.runCli(argv, signal, env, context?.authInfo), notifyEnv(client)).finally(() => clearInterval(ticker));
    });
    server.setRequestHandler('resources/list', () => ({
      resources: bundledDocs().map((doc) => ({
        uri: docUri(doc.path),
        name: doc.path,
        title: doc.title,
        mimeType: docMimeType(doc.path),
      })),
    }));
    server.setRequestHandler('resources/read', (request) => {
      const doc = bundledDocs().find((entry) => docUri(entry.path) === request.params.uri);
      if (!doc) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, `No Pane doc at ${request.params.uri}. List them with resources/list, or search with docs_search.`);
      }
      return { contents: [{ uri: request.params.uri, mimeType: docMimeType(doc.path), text: doc.text }] };
    });
    return server;
  };
}

/** The tools one To-dos setting serves, the list result, and the hint rewriter over them. */
function toolView(allTools: McpTool[], options: McpServerOptions, every: readonly McpTool[]) {
  const tools = selectTools(allTools, options, every);
  const toolsByName = new Map(tools.map((tool) => [tool.name, tool]));
  const rewrite = (text: string) => rewriteCliHints(text, allTools, toolsByName);
  const listResult = {
    tools: tools.map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: rewrite(tool.description),
      inputSchema: tool.inputSchema,
      outputSchema: tool.outputSchema,
      annotations: tool.annotations,
    })),
  };
  return { allTools, toolsByName, rewrite, listResult };
}

/** What `runpane notify` needs to know about the client: its friendly name, and whether its calls time out. */
function notifyEnv(client: { name: string; waitsLong: boolean }): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const agent = AGENT_NAMES.find(([pattern]) => pattern.test(client.name))?.[1] ?? client.name;
  if (agent) env.RUNPANE_NOTIFY_AGENT = agent;
  if (!client.waitsLong) env.RUNPANE_NOTIFY_RETURN_AFTER_MS = String(NOTIFY_RETURN_AFTER_MS);
  return env;
}

/** Docs are Markdown, except the few that are a page to copy. */
function docMimeType(docPath: string): string {
  return docPath.endsWith('.html') ? 'text/html' : 'text/markdown';
}

function docUri(docPath: string): string {
  return `${DOCS_URI_PREFIX}${docPath.split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * The CLI names next steps as CLI commands (`runpane repos list`). For an MCP client, name the
 * tool instead, and say which toolset holds it when this server does not serve it.
 */
function rewriteCliHints(text: string, allTools: readonly McpTool[], served: ReadonlyMap<string, McpTool>): string {
  const byLongestCommand = [...allTools].sort((a, b) => b.command.length - a.command.length);
  return text.replace(/`runpane ([^`]+)`/g, (whole, written: string) => {
    // `notify --took <id> answer` puts its second value after the id; the tool takes it as tookAs.
    const took = written.replace(/--took (\S+) (answer|question)\b/, '--took $1 --took-as $2');
    const routed = splitWorkspacePassThrough(took.split(' '));
    const spoken = routed ? routed.command.join(' ') : took;
    const tool = byLongestCommand.find((candidate) => spoken === candidate.command || spoken.startsWith(`${candidate.command} `));
    // A tool that takes no machine can't run there; the CLI command can.
    if (!tool || (routed && !tool.otherMachines)) return whole;
    const inputs = [...spoken.slice(tool.command.length).matchAll(/--([a-z][a-z0-9-]*)(?:[ =]("[^"]*"|<[^>]+>|[^\s-]\S*))?/g)]
      .filter(([, flag]) => flag !== 'json')
      .map(([, flag, value]) => `${flag.replace(/-([a-z0-9])/g, (_c, letter: string) => letter.toUpperCase())}: ${value ?? 'true'}`);
    if (routed) inputs.unshift(`machine: ${routed.machine}`);
    const where = served.has(tool.name) ? '' : ` (in the "${tool.toolsets[0] ?? 'all'}" toolset)`;
    return `\`${tool.name}\`${inputs.length > 0 ? ` with ${inputs.join(', ')}` : ''}${where}`;
  });
}

async function callTool(
  tool: McpTool,
  input: JsonObject,
  signal: AbortSignal,
  rewrite: (text: string) => string,
  runCli: (argv: string[], signal: AbortSignal, env: NodeJS.ProcessEnv) => ReturnType<RunCli>,
  env: NodeJS.ProcessEnv,
): Promise<ToolResult> {
  if (tool.confirmsInServer && input.yes !== true) {
    return errorResult(`${tool.name} changes state on a machine, so this server refused the call and nothing ran. Pass \`yes: true\` only when the user asked for this change.`);
  }
  let argv: string[];
  try {
    argv = buildToolArgv(tool, input);
  } catch (error) {
    // Bad arguments are tool execution errors, so the model can correct them and retry.
    return errorResult(`Invalid arguments for ${tool.name}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const { code, stdout, stderr } = await runCli(argv, signal, env);
  // Docs come back as written; everything else speaks in tool names. Workspace and
  // panels_run results carry file contents and command output, which come back verbatim; only
  // their errors are translated.
  const asWritten = (text: string) => text;
  const translate = tool.toolsets.includes('docs') ? asWritten : rewrite;
  const isCommandResult = tool.toolsets.includes('workspace') || tool.name === 'panels_run';
  const translateOutput = isCommandResult ? asWritten : (text: string) => translateJsonStrings(text, translate);
  const failure = code !== 0 ? decodeFailure(stdout) : undefined;
  const text = failure
    ? translate([failure.message, ...(failure.next ? [`Next: ${failure.next}`] : []), `Code: ${failure.code}`].join('\n'))
    : translateOutput(stdout.trim() || stderr.trim() || `runpane ${tool.command} exited with code ${code}`);
  if (code !== 0) {
    const unconfirmed = !argv.includes(CONFIRM_FLAG) && tool.parameters.some((parameter) => parameter.flag === CONFIRM_FLAG);
    return errorResult(unconfirmed ? `${text}\nIf Pane refused the change, pass \`yes: true\` to confirm it.` : text);
  }
  const structuredContent = parseJsonObject(text);
  if (!structuredContent) return errorResult(`runpane ${tool.command} did not print JSON:\n${text}`);
  const image = imageContent(tool, input, structuredContent);
  return { content: image ? [{ type: 'text', text }, image] : [{ type: 'text', text }], structuredContent };
}

/**
 * Translates each string inside JSON output, so a hint that gains quotes (`--title "<text>"`, a
 * toolset name) keeps the JSON valid. Text that isn't JSON is translated whole.
 */
function translateJsonStrings(text: string, translate: (text: string) => string): string {
  let value: JsonValue;
  try {
    value = decodeBoundary(JSON.parse(text), boundary.json);
  } catch {
    return translate(text);
  }
  return JSON.stringify(value, (_key, item: JsonValue) => {
    let string: string;
    try {
      string = decodeBoundary(item, boundary.string);
    } catch {
      return item;
    }
    return translate(string);
  }, 2);
}

const failureSchema = boundary.object({
  ok: boundary.literal(false),
  error: boundary.object({ code: boundary.string, message: boundary.string, next: boundary.optional(boundary.string) }),
});

/** The CLI's `--json` failure (see errors.ts); other `ok: false` results stay JSON. */
function decodeFailure(stdout: string): RunpaneFailure | undefined {
  try {
    return decodeBoundary(JSON.parse(stdout), failureSchema).error;
  } catch {
    return undefined;
  }
}

function parseJsonObject(text: string): JsonObject | undefined {
  try {
    const value: JsonValue = decodeBoundary(JSON.parse(text), boundary.json);
    return decodeBoundary(value, boundary.jsonObject);
  } catch {
    return undefined;
  }
}

/**
 * Runs this same runpane entrypoint in a child so each call gets the CLI's exact behavior and
 * output. A cancelled request (notifications/cancelled) aborts the signal, which kills the child.
 * `env` adds to this server's environment.
 */
const runSelf: RunCli = (argv, signal, env) => runCliProcess(process.execPath, [process.argv[1], ...argv], { env: { ...process.env, ...env }, signal });

/**
 * Runs a runpane CLI process and collects its output; it never rejects. The child never hands off
 * to a managed CLI: the server already did when it started, and a tool's `paneDir` input must not
 * pick which script runs.
 */
export function runCliProcess(
  executable: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; signal: AbortSignal; cwd?: string },
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(executable, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...options.env, RUNPANE_NO_HANDOFF: '1' },
      cwd: options.cwd,
      windowsHide: true,
      signal: options.signal,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.on('error', (error) => resolve({ code: 1, stdout, stderr: `${stderr}${error.message}` }));
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

const SCREENSHOT_IMAGE_TOOLS = new Set(['device_screenshot', 'browser_screenshot']);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_MCP_IMAGE_BYTES = 25 * 1024 * 1024;
const imageResultSchema = boundary.object({ mimeType: boundary.literal('image/png'), path: boundary.string });

/** @public A local screenshot result (device_screenshot, browser_screenshot) that names a real PNG on this machine also carries the image, so the model sees it. */
export function imageContent(
  tool: Pick<McpTool, 'name'>,
  input: JsonObject,
  result: JsonObject,
): { type: 'image'; data: string; mimeType: string } | undefined {
  if (!SCREENSHOT_IMAGE_TOOLS.has(tool.name)) return undefined;
  if (input.machine !== undefined && input.machine !== null) return undefined;
  try {
    const image = decodeBoundary(result, imageResultSchema);
    if (path.extname(image.path).toLowerCase() !== '.png') return undefined;
    const stat = lstatSync(image.path);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size < PNG_MAGIC.length || stat.size > MAX_MCP_IMAGE_BYTES) {
      return undefined;
    }
    const bytes = readFileSync(image.path);
    if (bytes.length < PNG_MAGIC.length || !bytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
      return undefined;
    }
    return { type: 'image', data: bytes.toString('base64'), mimeType: image.mimeType };
  } catch {
    return undefined;
  }
}

function errorResult(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}
