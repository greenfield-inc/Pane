import { CODEX_LOADING_HEADER } from '../agentStatus/manifests';
import type { CliAgentType } from './agentIdentity';

/** What a terminal screen shows of an agent's input composer. */
export interface AgentComposerState {
  isPresent: boolean;
  hasUndeliveredText: boolean;
  /** Placeholder or suggestion text drawn in the composer (dim or placeholder grey), which is not input. */
  ghostText?: string;
}

/**
 * The same viewport split by cell kind (see TerminalStateEmulator): typed
 * cells only, and ghost cells only, row for row. Without them the screen
 * text is read as typed.
 */
export interface ComposerScreenLayers {
  typedText?: string;
  ghostText?: string;
}

const NO_COMPOSER: AgentComposerState = { isPresent: false, hasUndeliveredText: false };
const CODEX_HEADER = /\bOpenAI Codex\b/u;

function screenLines(text: string): string[] {
  return text.split(/\r?\n/u).map(line => line.trim());
}

// Claude can draw a label into its box's border (`──── 1 task running ──`, a queued-message hint),
// so a rule is a run of `─` that may carry a label after a space, with the line still beginning or
// ending in the run. It always sits directly above or below the `❯` line, which keeps a stray
// transcript rule from reading as a box.
const RULE = /^(?:─{3,}|─{2,}\s.*\s─{2,}|─{3,}\s.*|.*\s─{3,})$/u;

export function isRule(line: string | undefined): boolean {
  return line !== undefined && RULE.test(line);
}

// Hints Claude draws inside an empty composer; they are not input.
const CLAUDE_COMPOSER_HINT = /^(?:press up to edit queued messages|paste again to expand)\b/iu;

interface ClaudeComposerBox {
  composer: AgentComposerState;
  closed: boolean;
  /** The held lines, joined by newlines; empty when the composer holds nothing. */
  heldText: string;
  /** Rows of the prompt line and any held lines below it. */
  rows: { start: number; end: number };
}

// Claude draws its composer as a `❯` line boxed between two horizontal rules;
// held input is anything between the prompt marker and the closing rule.
function findClaudeComposerBox(lines: readonly string[]): ClaudeComposerBox | undefined {
  for (let index = lines.length - 1; index > 0; index -= 1) {
    const match = lines[index].match(/^❯(?:\s+(.*))?$/u);
    if (!match || !isRule(lines[index - 1])) continue;

    const closingRule = lines.findIndex((line, lineIndex) => lineIndex > index && isRule(line));
    const end = closingRule < 0 ? lines.length : closingRule;
    const held = [match[1] ?? '', ...lines.slice(index + 1, end)].filter(line => !CLAUDE_COMPOSER_HINT.test(line));
    return {
      composer: { isPresent: true, hasUndeliveredText: held.some(line => line.length > 0) },
      closed: closingRule >= 0,
      heldText: held.filter(line => line.length > 0).join('\n'),
      rows: { start: index, end },
    };
  }
  return undefined;
}

/** The ghost text on the given rows, one line per row with any. */
function ghostTextOnRows(ghostText: string | undefined, start: number, end: number): string | undefined {
  if (!ghostText) return undefined;
  const text = screenLines(ghostText).slice(start, end).filter(Boolean).join('\n');
  return text || undefined;
}

function withGhostText(composer: AgentComposerState, ghostText: string | undefined): AgentComposerState {
  return ghostText ? { ...composer, ghostText } : composer;
}

function detectClaudeComposer(text: string, layers: ComposerScreenLayers): AgentComposerState {
  const box = findClaudeComposerBox(screenLines(layers.typedText ?? text));
  if (!box) return NO_COMPOSER;
  return withGhostText(box.composer, ghostTextOnRows(layers.ghostText, box.rows.start, box.rows.end));
}

interface CodexPrompt {
  row: number;
  /** The prompt line's text, or '' when it is empty or shows the placeholder. */
  heldText: string;
}

// Codex's composer is its bottom `›` prompt line.
function findCodexPrompt(lines: readonly string[]): CodexPrompt | undefined {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = lines[index].match(/^[›❯]\s*(.*)$/u);
    if (!match) continue;

    const content = match[1].trim();
    const isPlaceholder = /^ask codex to do anything[.!]?$/iu.test(content);
    return { row: index, heldText: isPlaceholder ? '' : content };
  }
  return undefined;
}

const CODEX_PASTED_CONTENT = /\[Pasted Content[^\]]*\]/iu;

function detectCodexComposer(text: string, layers: ComposerScreenLayers): AgentComposerState {
  if (CODEX_LOADING_HEADER.test(text)) return NO_COMPOSER;

  const prompt = findCodexPrompt(screenLines(layers.typedText ?? text));
  if (prompt) {
    return withGhostText({
      isPresent: true,
      hasUndeliveredText: prompt.heldText.length > 0,
    }, ghostTextOnRows(layers.ghostText, prompt.row, prompt.row + 1));
  }

  const hasPastedContent = CODEX_PASTED_CONTENT.test(text);
  return {
    isPresent: hasPastedContent,
    hasUndeliveredText: hasPastedContent,
  };
}

/** The composer of a known agent; agents without composer detection report none. */
export function detectAgentComposer(
  text: string,
  agentType: CliAgentType | undefined,
  layers: ComposerScreenLayers = {},
): AgentComposerState {
  if (agentType === 'claude') return detectClaudeComposer(text, layers);
  if (agentType === 'codex') return detectCodexComposer(text, layers);
  return NO_COMPOSER;
}

/**
 * The text held in a known agent's composer, read the way detectAgentComposer
 * reads it (typed cells only when the layers are given), or undefined when
 * hasUndeliveredText would be false.
 */
export function readAgentComposerText(
  text: string,
  agentType: CliAgentType | undefined,
  layers: ComposerScreenLayers = {},
): string | undefined {
  const lines = screenLines(layers.typedText ?? text);
  if (agentType === 'claude') return findClaudeComposerBox(lines)?.heldText || undefined;
  if (agentType !== 'codex' || CODEX_LOADING_HEADER.test(text)) return undefined;
  const prompt = findCodexPrompt(lines);
  if (prompt) return prompt.heldText || undefined;
  return text.match(CODEX_PASTED_CONTENT)?.[0];
}

/** The agents whose composer readComposerFor can read. */
const READABLE_COMPOSERS: ReadonlySet<string> = new Set(['claude', 'codex']);

export function hasReadableComposer(agent: string): boolean {
  return READABLE_COMPOSERS.has(agent);
}

/** Codex 0.160 draws this over a live composer: a typed prompt would continue past it, a leading digit would choose. */
export function showsCodexSecurityBanner(text: string, agentType: CliAgentType | undefined): boolean {
  return (agentType === 'codex' || /codex/i.test(text)) && /^\s*[›❯>]?\s*\d+\.\s*Set up security\s*$/im.test(text) && /esc to dismiss/i.test(text);
}

const PASTE_MARKER = /^\[Pasted (?:text #\d+(?: \+\d+ lines)?|Content \d+ chars)\]$/iu;
const lettersAndDigits = (text: string): string => text.replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Whether a Claude or Codex composer is empty, holds exactly `message` however it wraps, or shows
 * anything else: other text, a menu, or no composer at all. `justTyped` also takes the agent's paste
 * marker for `message`, which only the one who just typed into an empty composer can know.
 */
export function readComposerFor(
  message: string | undefined,
  text: string,
  agentType: CliAgentType | undefined,
  layers: ComposerScreenLayers,
  justTyped: boolean,
): 'empty' | 'holds' | 'other' {
  const composer = detectAgentComposer(text, agentType, layers);
  if (!composer.isPresent) return 'other';
  if (!composer.hasUndeliveredText) return 'empty';
  const lines = screenLines(layers.typedText ?? text);
  let held = '';
  if (agentType === 'claude') held = findClaudeComposerBox(lines)?.heldText ?? '';
  else {
    const prompt = findCodexPrompt(lines);
    if (!prompt) return 'other';
    // Codex wraps held text onto the rows below its prompt, up to the next empty one or its frame.
    const after = lines.slice(prompt.row + 1);
    const end = after.findIndex(line => line.length === 0 || isRule(line));
    held = [prompt.heldText, ...(end < 0 ? after : after.slice(0, end))].join('\n');
  }
  if (message === undefined) return 'other';
  return (justTyped && PASTE_MARKER.test(held.trim())) || lettersAndDigits(held) === lettersAndDigits(message) ? 'holds' : 'other';
}

// Claude 2.1 lists queued messages above its composer with a `ctrl+x ctrl+s to
// send now` hint and puts `Press up to edit queued messages` in the composer.
// Codex 0.15x lists them under `Messages to be submitted after next tool call`
// (older builds: a `queued` hint), one `↳ <message>` line each.
const CLAUDE_QUEUED_HINT = /press up to edit queued messages|ctrl\+x ctrl\+s to send now/iu;
const CODEX_QUEUED_HINT = /messages to be submitted after next tool call|\bqueued (?:message|follow-up)s?\b/iu;

function queuedHint(agentType: CliAgentType | undefined): RegExp | undefined {
  if (agentType === 'claude') return CLAUDE_QUEUED_HINT;
  if (agentType === 'codex') return CODEX_QUEUED_HINT;
  return undefined;
}

/**
 * Whether the screen shows `message` waiting in the agent's queue: the
 * agent's queued-message hint, with the message's first line (or its start)
 * shown above the composer.
 */
export function screenShowsQueuedMessage(text: string, agentType: CliAgentType | undefined, message: string): boolean {
  const hint = queuedHint(agentType);
  if (!hint?.test(text)) return false;

  const firstLine = message.split('\n').map(line => line.trim()).find(Boolean);
  if (!firstLine) return false;
  const marker = firstLine.slice(0, 60);
  const lines = screenLines(text);
  const composerRow = agentType === 'claude'
    ? findClaudeComposerBox(lines)?.rows.start ?? lines.length
    : lines.length;
  return lines.slice(0, composerRow).some(line => /^(?:❯|↳)\s/u.test(line) && line.includes(marker));
}

// Background work an idle agent will come back to. Claude 2.1.301 counts running background
// shells in the footer under its composer (`⏵⏵ bypass permissions on · 1 shell`) and lists each
// running background subagent below that (`◯ general-purpose  Count lines …  14s · ↓ 35.4k
// tokens`); it takes a new turn when one finishes. Codex 0.160+ prints `1 background terminal
// running · /ps to view · /stop to close` just above its prompt. Each line goes when the work ends.
const CLAUDE_BACKGROUND_SHELLS = /(?:^|·)\s*(\d+ shells?)\s*(?:·|$)/u;
const CLAUDE_TURN_END = /^✻ .+ · done .+ · (\d+ shells?) still running$/u;
const CLAUDE_PROMPT_HINT = /^(?:[◐◑◒◓] \S+ · \/effort|ctrl\+y to paste deleted text)$/u;
const CLAUDE_BACKGROUND_AGENT = /^◯\s+(\S+)\s.*\b\d+[smh]\b/u;
const CODEX_BACKGROUND_TERMINALS = /^(\d+ background terminals? running)\b/u;
/** Codex draws its background-terminal line within this many rows above the prompt. */
const CODEX_BACKGROUND_ROWS = 6;

/**
 * What a known agent still runs in the background while its turn has ended ("1 shell",
 * "background agent general-purpose", "1 background terminal running"), or undefined when its
 * screen shows nothing running. Pass `atPrompt` when deciding whether to type. A fresh screen
 * needs a visible turn end because the footer alone can also appear during a turn.
 */
export function detectAgentBackgroundWork(text: string, agentType: CliAgentType | undefined, atPrompt?: 'fresh' | 'still'): string | undefined {
  const lines = screenLines(text);
  if (agentType === 'claude') {
    const box = findClaudeComposerBox(lines);
    if (!box?.closed) return undefined;
    const footer = lines.slice(box.rows.end + 1);
    if (atPrompt && footer.some(line => /esc to interrupt/iu.test(line))) return undefined;
    // The shell count stays in the footer during the next turn. On a changing screen, require
    // Claude's completion line immediately above the composer, with the same count.
    if (atPrompt === 'fresh') {
      const above = lines.slice(0, box.rows.start - 1).filter(Boolean);
      if (CLAUDE_PROMPT_HINT.test(above.at(-1) ?? '')) above.pop();
      const count = above.at(-1)?.match(CLAUDE_TURN_END)?.[1];
      return count && footer.some(line => line.match(CLAUDE_BACKGROUND_SHELLS)?.[1] === count) ? count : undefined;
    }
    for (const line of footer) {
      const shells = line.match(CLAUDE_BACKGROUND_SHELLS);
      if (shells) return shells[1];
      const agent = line.match(CLAUDE_BACKGROUND_AGENT);
      if (agent) return `background agent ${agent[1]}`;
    }
    return undefined;
  }
  if (agentType === 'codex' && atPrompt !== 'fresh') {
    const prompt = findCodexPrompt(lines);
    if (!prompt) return undefined;
    for (const line of lines.slice(Math.max(0, prompt.row - CODEX_BACKGROUND_ROWS), prompt.row)) {
      const terminals = line.match(CODEX_BACKGROUND_TERMINALS);
      if (terminals) return terminals[1];
    }
  }
  return undefined;
}

// Each agent's folder-trust prompt names the agent and offers its own answer,
// so a wrapper that starts the agent in an untrusted folder is identified there.
const CLAUDE_TRUST_PROMPT = /(?:Claude\s+Code'll\s+be\s+able\s+to\s+read|Trust\s+this\s+(?:folder|repository)\?[\s\S]*Files\s+here\s+can\s+run\s+code)[\s\S]*Yes,\s+I\s+trust\s+this\s+(?:folder|repository)/u;
const CODEX_TRUST_PROMPT = /Codex\s+can\s+read,\s+edit,\s+and\s+run\s+files\s+here[\s\S]*Trust\s+and\s+continue/u;

/**
 * The folder Claude's trust menu names under "Accessing workspace:", or since
 * 2.1.354 under "Trust this folder?" with a bar before each row of a wrapped path,
 * rows joined as Claude wrapped them. Undefined unless it is certain: every row
 * starts with the menu's indent and holds no whitespace, and every row but the last
 * reaches the wrap edge, so no space can hide at a line break.
 */
function claudeTrustMenuFolder(text: string, columns: number): string | undefined {
  const lines = text.split('\n');
  const header = lines.findIndex(line => /^\s*(?:Accessing workspace:|Trust this folder\?)\s*$/u.test(line));
  if (header < 0) return undefined;
  const margin = /^[ ]*/u.exec(lines[header])?.[0] ?? '';
  const rest = lines.slice(header + 1);
  const start = rest.findIndex(line => line.trim());
  const end = rest.findIndex((line, index) => index > start && !line.trim());
  if (start < 0 || end < 0) return undefined;
  const rows = rest.slice(start, end);
  const indent = rows[0].startsWith(`${margin}│ `) ? `${margin}│ ` : margin;
  // Claude keeps the menu's margin on both sides.
  const edge = columns - margin.length;
  const certain = rows.every((row, index) => row.startsWith(indent)
    && /^\S+$/u.test(row.slice(indent.length))
    && (index === rows.length - 1 ? row.length < edge : row.length === edge));
  return certain ? rows.map(row => row.slice(indent.length)).join('') : undefined;
}

/**
 * The next key toward "Yes, I trust this folder" when Claude's folder-trust menu,
 * drawn `columns` wide, names exactly `folder`: Down while "No, exit" is
 * selected, then Enter. Undefined on any other screen, any other path, or a path
 * the screen does not show for certain.
 */
export function claudeFolderTrustKey(text: string, folder: string, columns: number): '\x1b[B' | '\r' | undefined {
  if (!CLAUDE_TRUST_PROMPT.test(text) || claudeTrustMenuFolder(text, columns) !== folder) return undefined;
  if (/^\s*[›❯>]\s*(?:\d+\.\s*)?Yes, I trust this folder\s*$/mu.test(text)) return '\r';
  if (/^\s*[›❯>]\s*(?:\d+\.\s*)?No, exit\s*$/mu.test(text)) return '\x1b[B';
  return undefined;
}

/** Rows above an agent's prompt that tell one frame from another. */
const FRAME_CONTEXT_ROWS = 4;

/**
 * The rows detectAgentFromScreen found the agent by, with those just above. An exited agent leaves its
 * last frame on screen: while it scrolls up it stays the end of this text, and a new frame reads differently.
 * Without spaces and rules, as a narrower window wraps both onto more rows.
 */
export function agentFrameOnScreen(text: string | undefined): string | undefined {
  if (!detectAgentFromScreen(text)) return undefined;
  const lines = screenLines(text ?? '').filter(Boolean);
  const box = findClaudeComposerBox(lines);
  const last = box?.closed ? box.rows.end : lines.map(line => /^›(?:\s|$)|Yes,\s+I\s+trust|Trust\s+and\s+continue/u.test(line)).lastIndexOf(true);
  const first = box?.closed ? box.rows.start - 1 : last;
  return lines.slice(Math.max(0, first - FRAME_CONTEXT_ROWS), last + 1).join('').replace(/[\s─]+/gu, '');
}

/**
 * Identify an agent from one screen: Claude's closed rule/`❯`/rule composer
 * box, or Codex's `OpenAI Codex` header with its `›` prompt, or either
 * agent's folder-trust prompt. Callers that persist the result require it on
 * consecutive polls, since one frame can be anything.
 */
export function detectAgentFromScreen(text: string | undefined): CliAgentType | undefined {
  if (!text) return undefined;
  const lines = screenLines(text);
  if (findClaudeComposerBox(lines)?.closed) return 'claude';
  if (CODEX_HEADER.test(text) && lines.some(line => /^›(?:\s|$)/u.test(line))) return 'codex';
  if (CLAUDE_TRUST_PROMPT.test(text)) return 'claude';
  if (CODEX_TRUST_PROMPT.test(text)) return 'codex';
  return undefined;
}

// What each vendor prints when a turn stops at a usage limit, as Claude Code 2.1 and Codex 0.166 draw it.
const CLAUDE_LIMIT_MENU = /^\s*(?:❯\s*)?\d+\.\s+Stop and wait for limit to reset\s*$/u;
/** The vendors' own words for it, from the installed programs: a limit, credits or a spend cap used up. */
export const USAGE_LIMIT_WORDS = /^(?:You['’]ve hit your (?:[\w'’-]+ )*limit|(?:You['’]re|The organization you['’]re using is|Your (?:organization|workspace) is) out of (?:usage credits|extra usage|credits)|You hit your spend cap)\b|^(?:(?:Claude (?:Code )?)?[Uu]sage|[Rr]ate) limit (?:reached|exceeded)(?=[.,!]|\s*·|$)/u;
const CLAUDE_LIMIT_NOTICE = /^\s*⎿\s+(.*)$/u;
const CODEX_LIMIT_NOTICE = /^■\s+(.*)$/u;
/** Anything the agent or the person said after the notice: the notice is history then. A reply's lines are indented by two, a notice's own by five. Claude opens its limit menu with a command of its own. */
const CLAUDE_LATER = /^(?:⏺ (?!Automatic continue)|❯ (?!\/rate-limit-options)\S| {2}[^\s⎿])/u;
const CODEX_LATER = /^• /u;
/** Where a notice wrapped over several lines ends: a blank line, a rule, an input line, or Claude's hint under it. */
const NOTICE_END = /^\s*(?:$|[─━▔]{4,}|[❯›⏺•⎿■]|\/[a-z])/u;

/** Claude's limit menu is on the screen, waiting for a choice. */
export const showsLimitMenu = (screenText: string): boolean => screenText.split(/\r?\n/u).some(line => CLAUDE_LIMIT_MENU.test(line));

/** The vendor's own usage-limit notice when it is the last thing on the screen; undefined otherwise. */
export function usageLimitNotice(screenText: string, agentType: CliAgentType | undefined): string | undefined {
  // Indents kept: an agent's own words are indented under its bullet, and a vendor's notice isn't.
  const lines = screenText.trimEnd().split(/\r?\n/u).map(line => line.trimEnd());
  if (agentType === 'codex') return lastNotice(lines, CODEX_LIMIT_NOTICE, CODEX_LATER);
  if (agentType !== 'claude') return undefined;
  if (lines.at(-1)?.trim() === 'Enter to confirm · Esc to cancel') {
    // The menu itself, open now. The notice above it can be off a short screen.
    const menu = lines.map(line => /^▔{10,}$/u.test(line)).lastIndexOf(true);
    if (!lines.slice(menu + 1).some(line => CLAUDE_LIMIT_MENU.test(line))) return undefined;
    return lastNotice(lines.slice(0, Math.max(menu, 0)), CLAUDE_LIMIT_NOTICE, CLAUDE_LATER) ?? 'You\'ve hit your usage limit';
  }
  // Otherwise its input box is back below the notice, and may hold unsent text.
  const box = findClaudeComposerBox(lines.map(line => line.trim()));
  if (!box) return undefined;
  const above = lines.slice(0, box.rows.start - 1);
  // A hint ("new task? /clear …") sits right on the box; what Claude says is always a blank line above it.
  if (/^ {2}[^\s⎿]/u.test(above.at(-1) ?? '')) above.pop();
  return lastNotice(above, CLAUDE_LIMIT_NOTICE, CLAUDE_LATER);
}

function lastNotice(lines: readonly string[], notice: RegExp, later: RegExp): string | undefined {
  const words = lines.map(line => notice.exec(line)?.[1] ?? '');
  const index = words.map(text => USAGE_LIMIT_WORDS.test(text)).lastIndexOf(true);
  if (index < 0 || lines.slice(index + 1).some(line => later.test(line))) return undefined;
  // The first `⎿` under a `⏺ Bash(…)` call is that command's output.
  const above = lines.slice(0, index).reverse().find(line => /^(?:\S|\s*⎿|$)/u.test(line));
  if (above && /^⏺ [\w ]+\(/u.test(above)) return undefined;
  const rest = lines.slice(index + 1);
  const end = rest.findIndex(line => NOTICE_END.test(line));
  return [words[index], ...rest.slice(0, end < 0 ? undefined : end).map(line => line.trim())].join(' ');
}
