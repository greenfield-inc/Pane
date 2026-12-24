import { asJsonObject, boundary, decodeBoundary, decodeOptionalBoundary, type JsonObject, type JsonValue } from './boundaryDecoder';
import { splitWorkspacePassThrough, WORKSPACE_SUBCOMMANDS } from './commands';
import { RunpaneError } from './errors';
import { RUNPANE_CONTRACT } from './generated/contract';
import { isTodoCommand, mentionsTodos, withoutTodoArguments, withoutTodoLines } from './todosFeature';

/**
 * Claude Code cuts a server's instructions, and a tool description it loads up front (tool search
 * off), after this many characters. @public scripts/test-runpane-mcp.js checks served text against it.
 */
export const CLAUDE_CODE_MCP_TEXT_LIMIT = 4096;

/** Claude Code cuts a tool description it loads through tool search (its default) after this many characters. @public */
export const CLAUDE_CODE_TOOL_SEARCH_DESCRIPTION_LIMIT = 16384;

/**
 * The slice of the runpane contract that MCP tools are generated from. Every
 * command with result `jsonSchemas` becomes a tool; its inputs are the union of
 * the flags in its `usage` lines and its `agentContext` arguments, plus
 * `--pane-dir` for daemon commands, minus its `cliOnlyFlags`. Arguments named `<word>` become inputs placed where the first
 * usage line puts them, `<word>...` an array input named `<word>s`, and `-- <word>` the text after
 * `--`. Inputs are strings or booleans unless the argument declares a `schema`. Its output schema
 * is the command's `*Result` schema.
 */
export interface McpToolContract {
  commands: readonly {
    name: string;
    /** The tool's name when it isn't the command name with underscores. */
    mcpName?: string;
    /** What the confirm input means, when it does more than confirm. */
    confirmDescription?: string;
    summary: string;
    usage: readonly string[];
    mutates?: boolean;
    additive?: boolean;
    idempotent?: boolean;
    openWorld?: boolean;
    /** Flags the CLI accepts that the tool leaves out. */
    cliOnlyFlags?: readonly string[];
    /** The tool takes a `machine` and runs as `runpane workspace <machine> <command>`. */
    otherMachines?: boolean;
    toolsets?: readonly string[];
    jsonSchemas?: readonly string[];
  }[];
  /** Named JSON Schemas; `#/jsonSchemas/...` refs inside them resolve against the contract root. */
  jsonSchemas: unknown;
  flags: Readonly<Record<string, readonly { name: string; value?: string; description?: string }[]>>;
  agentContext: {
    commands: Readonly<Record<string, {
      details?: string;
      requiresPaneDaemon?: boolean;
      notes?: readonly string[];
      arguments: readonly {
        name: string;
        value?: string;
        required?: boolean;
        description?: string;
        /** JSON Schema for the tool input; `#/jsonSchemas/...` refs resolve against the contract root. */
        schema?: unknown;
      }[];
    }>>;
  };
}

interface McpToolParameter {
  /** The CLI flag, or the `<word>` placeholder of a positional argument. */
  flag: string;
  property: string;
  takesValue: boolean;
  /** Array and object values reach the CLI as JSON text. */
  json: boolean;
  /** `word`: a positional in the command words (`workspace <machine> exec`); `words`: the same, repeated (`inbox ack <item-id>...`); `rest`: the text after `--`. */
  positional?: 'word' | 'words' | 'rest';
}

export interface McpTool {
  name: string;
  title: string;
  command: string;
  /** The command words with `<word>` placeholders for positional inputs, as the first usage line orders them. */
  words: readonly string[];
  /**
   * The command changes state but has no --yes of its own (it never reaches Pane's daemon), so this
   * server refuses the call unless `yes` is true.
   */
  confirmsInServer: boolean;
  /** A `machine` input sends the command to that machine. */
  otherMachines: boolean;
  /** Contract toolsets that serve this tool (`runpane mcp --toolsets`). */
  toolsets: readonly string[];
  description: string;
  parameters: McpToolParameter[];
  inputSchema: {
    type: 'object';
    properties: Record<string, JsonObject>;
    required?: string[];
    additionalProperties: false;
  };
  outputSchema: JsonObject;
  /** MCP tool annotations; see the `additive`, `idempotent`, and `openWorld` contract fields. */
  annotations: {
    title: string;
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
}

// --json is always passed; --follow streams forever, and --until-event prints event lines rather
// than one result and can wait without limit, which a single tool call cannot return.
// --hook reads a SessionStart hook's stdin, which an MCP call has none of.
const OMITTED_FLAGS = new Set(['--json', '--follow', '--until-event', '--help', '--hook']);
const FLAG_PATTERN = /--[a-z][a-z0-9-]*/g;
const POSITIONAL_PATTERN = /^<([a-z][a-z0-9-]*)>$/;
const REPEATED_POSITIONAL_PATTERN = /^<([a-z][a-z0-9-]*)>\.\.\.$/;
const REST_PATTERN = /^-- <([a-z][a-z0-9-]*)>$/;
// Clients sometimes send numeric flags such as timeoutMs as JSON numbers.
const flagValueSchema = boundary.union(boundary.string, boundary.number);
export const CONFIRM_FLAG = '--yes';
// A tool call has no stdin, so a flag that stands in for stdin is required. Without --content,
// workspace write would replace the file with nothing.
const STDIN_STAND_IN_FLAGS = new Set(['--content']);
const CONFIRM_DESCRIPTION = 'Confirm this change (the CLI\'s --yes). Pane refuses mutating calls without it.';

type ContractFlag = McpToolContract['flags'][string][number];

/** The bundled contract without To-dos, made on first use; see `mcpContractWithoutTodos`. */
let bundledContractWithoutTodos: McpToolContract | undefined;

/**
 * The contract as MCP serves it, now that To-dos is removed: no todos commands, no `--todo` input
 * on notify, report and agents start, and no to-do flag descriptions. For the bundled contract it
 * returns the same frozen object every time, so `buildMcpTools` shares the tools built from it.
 */
export function mcpContractWithoutTodos(contract: McpToolContract = RUNPANE_CONTRACT): McpToolContract {
  if (contract !== RUNPANE_CONTRACT) return contractWithoutTodos(contract);
  // A clone, so freezing it leaves the parts it would share with RUNPANE_CONTRACT unfrozen.
  bundledContractWithoutTodos ??= deepFreeze(contractWithoutTodos(structuredClone(contract)));
  return bundledContractWithoutTodos;
}

function contractWithoutTodos(contract: McpToolContract): McpToolContract {
  return {
    ...contract,
    commands: contract.commands
      .filter((command) => !isTodoCommand(command.name))
      .map((command) => ({ ...command, usage: withoutTodoLines(command.usage) })),
    flags: Object.fromEntries(Object.entries(contract.flags)
      .map(([group, flags]) => [group, flags.filter((flag) => !mentionsTodos(flag.name) && !mentionsTodos(flag.description ?? ''))])),
    agentContext: {
      ...contract.agentContext,
      commands: Object.fromEntries(Object.entries(contract.agentContext.commands)
        .filter(([name]) => !isTodoCommand(name))
        .map(([name, command]) => [name, withoutTodoArguments({ examples: [], ...command })])),
    },
  };
}

/**
 * The tools of this build's own contract, with and without To-dos, each built on first use; see
 * `buildMcpTools`. Keyed by contract object: only `RUNPANE_CONTRACT` and the object
 * `mcpContractWithoutTodos()` returns for it are ever keys.
 */
const bundledTools = new Map<McpToolContract, readonly McpTool[]>();

/**
 * The contract's commands as MCP tools. The bundled contract is fixed for a build, so its tools
 * (with To-dos, and without them via `mcpContractWithoutTodos()`) are built once per process and
 * every caller shares them: Pane's endpoint builds a handler on its main thread for each toolsets
 * setting, and each handler takes both views. The shared tools are frozen, so a caller that
 * changes one fails instead of changing every other caller's. Any other contract builds fresh.
 */
export function buildMcpTools(contract: McpToolContract = RUNPANE_CONTRACT): readonly McpTool[] {
  if (contract !== RUNPANE_CONTRACT && contract !== mcpContractWithoutTodos()) return buildTools(contract);
  let tools = bundledTools.get(contract);
  if (!tools) {
    tools = Object.freeze(buildTools(contract).map(freezeTool));
    bundledTools.set(contract, tools);
  }
  return tools;
}

function buildTools(contract: McpToolContract): McpTool[] {
  const globalFlags = new Map(Object.values(contract.flags).flat().map((flag) => [flag.name, flag]));
  const schemas = decodeBoundary(JSON.parse(JSON.stringify(contract.jsonSchemas)), boundary.jsonObject);
  return contract.commands
    .filter((command) => command.jsonSchemas && command.jsonSchemas.length > 0)
    .map((command) => buildTool(contract, command, globalFlags, schemas));
}

function buildTool(
  contract: McpToolContract,
  command: McpToolContract['commands'][number],
  globalFlags: Map<string, ContractFlag>,
  schemas: JsonObject,
): McpTool {
  const context = contract.agentContext.commands[command.name];
  const contextArgs = new Map((context?.arguments ?? []).map((arg) => [arg.name, arg]));
  const usage = command.usage.join(' ');

  const flagNames = new Set<string>();
  for (const flag of usage.match(FLAG_PATTERN) ?? []) flagNames.add(flag);
  for (const arg of context?.arguments ?? []) {
    if (/^--[a-z]/.test(arg.name)) flagNames.add(arg.name);
  }
  // Every daemon command accepts --pane-dir, even where its usage line omits it.
  if (context?.requiresPaneDaemon) flagNames.add('--pane-dir');
  const mutates = command.mutates === true;
  const confirmsInServer = mutates && context?.requiresPaneDaemon === false && !flagNames.has(CONFIRM_FLAG);
  if (confirmsInServer) flagNames.add(CONFIRM_FLAG);

  const parameters: McpToolParameter[] = [];
  const properties: McpTool['inputSchema']['properties'] = {};
  const required: string[] = [];
  for (const arg of context?.arguments ?? []) {
    const repeated = REPEATED_POSITIONAL_PATTERN.exec(arg.name);
    if (repeated) {
      const parameter: McpToolParameter = { flag: arg.name, property: `${toProperty(`--${repeated[1]}`)}s`, takesValue: true, json: false, positional: 'words' };
      parameters.push(parameter);
      properties[parameter.property] = { type: 'array', items: { type: 'string', minLength: 1 }, description: arg.description ?? '' };
      if (arg.required === true) required.push(parameter.property);
      continue;
    }
    const word = POSITIONAL_PATTERN.exec(arg.name);
    const rest = REST_PATTERN.exec(arg.name);
    const name = word?.[1] ?? rest?.[1];
    if (!name) continue;
    const parameter: McpToolParameter = { flag: arg.name, property: toProperty(`--${name}`), takesValue: true, json: false, positional: word ? 'word' : 'rest' };
    parameters.push(parameter);
    properties[parameter.property] = { type: 'string', description: arg.description ?? '' };
    if (arg.required === true) required.push(parameter.property);
  }
  const wordNames = new Set(parameters.filter((parameter) => parameter.positional === 'word' || parameter.positional === 'words').map((parameter) => parameter.flag));
  const commandWords = new Set(command.name.split(' '));
  const usageTokens = (command.usage[0] ?? '').split(/\s+/).slice(1);
  const firstOption = usageTokens.findIndex((token) => /^[[(]?-/.test(token));
  const words = usageTokens.slice(0, firstOption === -1 ? undefined : firstOption)
    .map((token) => token.replace(/^\[(.*)\]$/, '$1'))
    .filter((token) => commandWords.has(token) || wordNames.has(token));
  const cliOnly = new Set(command.cliOnlyFlags ?? []);
  for (const flag of flagNames) {
    if (OMITTED_FLAGS.has(flag) || cliOnly.has(flag)) continue;
    const contextArg = contextArgs.get(flag);
    const globalFlag = globalFlags.get(flag);
    const placeholder = contextArg?.value ?? globalFlag?.value ?? usagePlaceholder(usage, flag);
    const isConfirm = flag === CONFIRM_FLAG;
    const baseDescription = isConfirm
      ? command.confirmDescription ?? CONFIRM_DESCRIPTION
      : contextArg?.description ?? globalFlag?.description ?? '';
    const schema = contextArg?.schema === undefined
      ? undefined
      : decodeBoundary(inlineContractRefs(decodeBoundary(contextArg.schema, boundary.json), schemas), boundary.jsonObject);
    const parameter = {
      flag,
      property: toProperty(flag),
      // A boolean schema makes a switch even where another command's flag of that name takes a value.
      takesValue: schema?.type === 'boolean' ? false : placeholder !== undefined || schema !== undefined,
      json: schema?.type === 'array' || schema?.type === 'object',
    };
    parameters.push(parameter);
    properties[parameter.property] = schema
      ? { ...schema, description: baseDescription }
      : {
        type: parameter.takesValue ? 'string' : 'boolean',
        description: placeholder ? `${baseDescription} Expects ${placeholder}.`.trim() : baseDescription,
      };
    const isRequired = STDIN_STAND_IN_FLAGS.has(flag) || (!isConfirm
      && command.usage.every((line) => requiredFlagsIn(line).has(flag))
      && (contextArg === undefined || contextArg.required === true));
    if (isRequired) required.push(parameter.property);
  }

  if (command.otherMachines) {
    properties.machine = { type: 'string', minLength: 1, description: 'Another computer to ask, by a name from `runpane workspace list`; defaults to this one.' };
  }

  const inputSchema: McpTool['inputSchema'] = { type: 'object', properties, additionalProperties: false };
  if (required.length > 0) inputSchema.required = required;

  const title = `runpane ${command.name}`;
  return {
    name: command.mcpName ?? toToolName(command.name),
    title,
    command: command.name,
    words,
    confirmsInServer,
    otherMachines: command.otherMachines === true,
    toolsets: command.toolsets ?? [],
    description: describe(command.name, command.summary, context?.details, context?.notes ?? []),
    parameters,
    inputSchema,
    outputSchema: buildOutputSchema(command.jsonSchemas ?? [], schemas),
    annotations: {
      title,
      readOnlyHint: !mutates,
      // The MCP default for a tool that changes state is destructive; the contract marks the additive ones.
      destructiveHint: mutates && command.additive !== true,
      idempotentHint: command.idempotent === true,
      openWorldHint: command.openWorld === true,
    },
  };
}

/**
 * The tool description: summary, details and notes. When it runs past what Claude Code shows with tool
 * search off, a pointer to the full reference goes before the notes, so a cut keeps the pointer and every
 * other reader keeps the notes. The pointer is plain text, so it names the shell command in every toolset.
 */
function describe(name: string, summary: string, details: string | undefined, notes: readonly string[]): string {
  const returns = `Returns the JSON of \`runpane ${name} --json\`.`;
  const full = [summary, details, ...notes, returns].filter(Boolean).join('\n');
  if (full.length <= CLAUDE_CODE_MCP_TEXT_LIMIT) return full;
  const pointer = `Notes follow. If they end in "[truncated]" or you cannot see them, read them before your first call: run runpane agent-context --command "${name}" in a shell.`;
  return [summary, details, pointer, ...notes, returns].filter(Boolean).join('\n');
}

/**
 * An object schema accepting any of the command's `*Result` schemas, with contract-root refs
 * (`#/jsonSchemas/...`) inlined so the schema stands alone. Refs local to a result schema
 * (`#/$defs/...`) keep working because its `$defs` move to the root with it.
 */
function buildOutputSchema(names: readonly string[], schemas: JsonObject): JsonObject {
  const results = names.filter((name) => name.endsWith('Result')).map((name) => inlineContractRefs(schemas[name], schemas));
  const defs: JsonObject = {};
  const variants = results.map((result) => {
    const variant = decodeBoundary(result, boundary.jsonObject);
    const { $defs, ...rest } = variant;
    Object.assign(defs, decodeBoundary($defs ?? {}, boundary.jsonObject));
    return rest;
  });
  const outputSchema: JsonObject = variants.length === 1 ? { ...variants[0], type: 'object' } : { type: 'object', oneOf: variants };
  if (Object.keys(defs).length > 0) outputSchema.$defs = defs;
  return outputSchema;
}

/** Freezes a tool and everything it holds, so the tools callers share can't be changed. */
function freezeTool(tool: McpTool): McpTool {
  Object.freeze(tool.words);
  Object.freeze(tool.toolsets);
  for (const parameter of tool.parameters) Object.freeze(parameter);
  Object.freeze(tool.parameters);
  for (const property of Object.values(tool.inputSchema.properties)) freezeJson(property);
  Object.freeze(tool.inputSchema.properties);
  if (tool.inputSchema.required) Object.freeze(tool.inputSchema.required);
  Object.freeze(tool.inputSchema);
  freezeJson(tool.outputSchema);
  Object.freeze(tool.annotations);
  return Object.freeze(tool);
}

function freezeJson(value: JsonValue): void {
  if (Array.isArray(value)) {
    for (const item of value) freezeJson(item);
    Object.freeze(value);
    return;
  }
  const object = asJsonObject(value);
  if (!object) return;
  for (const item of Object.values(object)) freezeJson(item);
  Object.freeze(object);
}

/** Freezes a value and everything it holds. Primitives read as frozen, so they end the walk. */
function deepFreeze<T>(value: T): T {
  if (value === null || value === undefined || Object.isFrozen(value)) return value;
  for (const item of Object.values(value)) deepFreeze(item);
  return Object.freeze(value);
}

const CONTRACT_REF_PREFIX = '#/jsonSchemas/';

const refSchema = boundary.object({ $ref: boundary.string });

function inlineContractRefs(node: JsonValue | undefined, schemas: JsonObject, depth = 0): JsonValue {
  if (depth > 32) throw new Error('runpane contract schema refs nest too deeply');
  if (node === undefined) throw new Error('runpane contract names a JSON schema that does not exist');
  if (Array.isArray(node)) return node.map((item) => inlineContractRefs(item, schemas, depth + 1));
  const object = asJsonObject(node);
  if (!object) return node;
  const ref = asRef(object);
  if (ref?.startsWith(CONTRACT_REF_PREFIX)) {
    const target = ref.slice(CONTRACT_REF_PREFIX.length).split('/')
      .reduce<JsonValue | undefined>((current, segment) => (Array.isArray(current) ? current[Number(segment)] : asJsonObject(current)?.[segment]), schemas);
    return inlineContractRefs(target, schemas, depth + 1);
  }
  const inlined = Object.fromEntries(Object.entries(object).map(([key, value]) => [key, inlineContractRefs(value, schemas, depth + 1)]));
  // Several MCP clients read `type` as one string, so `type: ["string", "null"]` becomes an equivalent `anyOf`.
  const { type, ...rest } = inlined;
  if (!Array.isArray(type) || rest.anyOf !== undefined) return inlined;
  return { ...rest, anyOf: type.map((member) => ({ type: member })) };
}

// inlineContractRefs visits every node of every schema, so it reads nodes in place (asJsonObject)
// and a node without a $ref builds no error: decoding each node in full made a build take a second.
function asRef(value: JsonObject): string | undefined {
  return decodeOptionalBoundary(value, refSchema)?.$ref;
}

function supportsDashDashPositional(command: string): boolean {
  return command === 'reply' || command.startsWith('messages ') || command.startsWith('todos ');
}

function validatePositionalValue(tool: McpTool, parameter: McpToolParameter, value: string): string {
  if (parameter.flag === '<machine>') {
    if (!value || value.startsWith('-') || WORKSPACE_SUBCOMMANDS.has(value)) {
      throw new RunpaneError(
        'ERR_INVALID_ARGUMENT',
        `Invalid machine name "${value}" for ${tool.name}.`,
        'Pass a computer name from `workspace_list` that does not start with "-" and is not a workspace subcommand.',
      );
    }
    return value;
  }
  if (value.startsWith('-')) {
    throw new RunpaneError(
      'ERR_INVALID_ARGUMENT',
      `Invalid value "${value}" for ${parameter.property}: positional values cannot start with "-".`,
      `Provide a valid ${parameter.property} without a leading "-".`,
    );
  }
  return value;
}

/** Builds the argv for one tool call; the result is `runpane <argv>` with `--json`. */
export function buildToolArgv(tool: McpTool, input: JsonObject = {}): string[] {
  const positionalValue = (parameter: McpToolParameter | undefined) => {
    const value = parameter && input[parameter.property];
    return value === undefined || value === null ? undefined : String(decodeBoundary(value, flagValueSchema));
  };
  const useDashDashPositionals = supportsDashDashPositional(tool.command);
  const deferredPositionals: string[] = [];
  const argv = tool.words.flatMap((word) => {
    const parameter = tool.parameters.find((candidate) => (candidate.positional === 'word' || candidate.positional === 'words') && candidate.flag === word);
    if (!parameter) return [word];
    if (parameter.positional === 'words') {
      const items = decodeBoundary(input[parameter.property] ?? [], boundary.array(boundary.string));
      if (useDashDashPositionals) {
        deferredPositionals.push(...items);
        return [];
      }
      return items.map((item) => validatePositionalValue(tool, parameter, item));
    }
    const value = positionalValue(parameter);
    if (value === undefined) return [];
    if (useDashDashPositionals) {
      deferredPositionals.push(value);
      return [];
    }
    return [validatePositionalValue(tool, parameter, value)];
  });
  const known = new Set(tool.parameters.map((parameter) => parameter.property));
  if (tool.otherMachines) {
    known.add('machine');
    if (input.machine !== undefined && input.machine !== null) {
      argv.unshift('workspace', decodeBoundary(input.machine, boundary.string));
      // A value such as `write` or `--help` would make this another runpane command.
      if (!splitWorkspacePassThrough(argv)) throw new Error('machine must be a computer\'s name, from `workspace_list`.');
    }
  }
  const unknown = Object.keys(input).filter((key) => !known.has(key));
  if (unknown.length > 0) {
    throw new Error(`Unknown argument(s) for ${tool.name}: ${unknown.join(', ')}`);
  }
  for (const parameter of tool.parameters) {
    const value = input[parameter.property];
    if (STDIN_STAND_IN_FLAGS.has(parameter.flag)) {
      try {
        decodeBoundary(value, boundary.string);
      } catch {
        throw new Error(`${parameter.property} is required and must be a string. Pass the full new text; an empty string empties the file.`);
      }
    }
    if (parameter.positional || value === undefined || value === null || value === false) continue;
    if (!parameter.takesValue) {
      if (value !== true) throw new Error(`${parameter.property} must be a boolean.`);
      argv.push(parameter.flag);
      continue;
    }
    // `--flag=value` keeps values that start with "-" (like "- [ ] item") from reading as flags.
    const text = parameter.json && (Array.isArray(value) || asJsonObject(value))
      ? JSON.stringify(value)
      : String(decodeBoundary(value, flagValueSchema));
    argv.push(`${parameter.flag}=${text}`);
  }
  argv.push('--json');
  const rest = positionalValue(tool.parameters.find((parameter) => parameter.positional === 'rest'));
  if (deferredPositionals.length > 0 || rest !== undefined) {
    argv.push('--', ...deferredPositionals);
    if (rest !== undefined) argv.push(rest);
  }
  return argv;
}

function requiredFlagsIn(usageLine: string): Set<string> {
  let line = usageLine;
  let previous: string;
  do {
    previous = line;
    line = line.replace(/\[[^[\]]*\]|\([^()]*\)/g, '');
  } while (line !== previous);
  return new Set(line.match(FLAG_PATTERN) ?? []);
}

function usagePlaceholder(usage: string, flag: string): string | undefined {
  const match = new RegExp(`${flag} (<[^>]+>|[a-z]+(?:\\|[a-z]+)+)`).exec(usage);
  return match?.[1];
}

function toProperty(flag: string): string {
  return flag.slice(2).replace(/-([a-z0-9])/g, (_, letter: string) => letter.toUpperCase());
}

function toToolName(command: string): string {
  return command.replace(/[\s-]+/g, '_');
}
