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

// Codex's composer is its bottom `›` or `»` prompt line. Numbered menu rows use the
// same cursor glyphs while a selector is open, so a menu row is not a composer.
const CODEX_PROMPT_LINE = /^[›»❯]\s*(.*)$/u;
const CODEX_MENU_ITEM = /^[›»]\s*\d+[.)]\s+\S/u;
const CODEX_MENU_OPTION = /^\s*(?:[›»]\s*)?\d+[.)]\s+\S/u;
const CODEX_MENU_CONTROLS = /(?:enter|esc)(?:\s*(?:\/|\bor\b)\s*(?:enter|esc))?\s+(?:to\s+)?(?:confirm|continue|select|back|cancel|dismiss|quit|skip)|press\s+(?:a\s+number|enter)/iu;
const CODEX_MENU_STRONG_CONTEXT = /trust\s+this\s+folder|trust\s+and\s+continue|set\s+up\s+security|background\s+server|would\s+you\s+like\s+to|do\s+you\s+want\s+to|update\s+available/iu;
const CODEX_COMPOSER_FOOTER = /\?\s*for shortcuts\b|\b\d+%\s+(?:context\s+)?left\b|\besc\s+to\s+interrupt\b/iu;

interface LineBlock {
  start: number;
  end: number;
}

/** The contiguous non-empty block bounded by rules that holds `index`, when there is one. */
function framedBlock(lines: readonly string[], index: number): LineBlock | undefined {
  let start = index;
  while (start > 0 && lines[start - 1].length > 0 && !isRule(lines[start - 1])) start -= 1;
  if (start === 0 || !isRule(lines[start - 1])) return undefined;
  let end = index;
  while (end + 1 < lines.length && lines[end + 1].length > 0 && !isRule(lines[end + 1])) end += 1;
  if (end + 1 === lines.length || !isRule(lines[end + 1])) return undefined;
  return { start: start - 1, end: end + 1 };
}

/** A wrapped option-description row: not a new option, a rule, menu controls or the composer footer. */
function isOptionContinuation(line: string): boolean {
  return line.length > 0
    && !isRule(line)
    && !CODEX_MENU_OPTION.test(line)
    && !CODEX_MENU_CONTROLS.test(line)
    && !CODEX_COMPOSER_FOOTER.test(line);
}

/**
 * The numbered options and their wrapped description rows around `index`, with no blank line or rule
 * inside. Wrapped rows count only when they lead to another option or follow the last one, so a
 * transcript list above a composer is not pulled into its draft.
 */
function numberedOptionRun(lines: readonly string[], index: number): LineBlock {
  let start = index;
  while (start > 0) {
    if (CODEX_MENU_OPTION.test(lines[start - 1])) {
      start -= 1;
      continue;
    }
    if (!isOptionContinuation(lines[start - 1])) break;
    let probe = start - 1;
    while (probe > 0 && isOptionContinuation(lines[probe - 1])) probe -= 1;
    if (probe === 0 || !CODEX_MENU_OPTION.test(lines[probe - 1])) break;
    start = probe - 1;
  }

  let end = index;
  while (end + 1 < lines.length) {
    if (CODEX_MENU_OPTION.test(lines[end + 1])) {
      end += 1;
      continue;
    }
    if (!isOptionContinuation(lines[end + 1])) break;
    let probe = end + 1;
    while (probe + 1 < lines.length && isOptionContinuation(lines[probe + 1])) probe += 1;
    end = probe;
  }
  return { start, end };
}

/** The non-empty rows directly beyond a blank gap next to a menu, stopping at a blank row or rule. */
function adjacentBlock(lines: readonly string[], from: number, step: -1 | 1): string {
  let index = from;
  while (index >= 0 && index < lines.length && lines[index].length === 0) index += step;
  const block: string[] = [];
  while (index >= 0 && index < lines.length && lines[index].length > 0 && !isRule(lines[index])) {
    block.push(lines[index]);
    index += step;
  }
  return block.join('\n');
}

/**
 * The header above an unframed menu. Blank-separated command snippets or release notes can sit
 * between the numbered options and the question/update line that identifies the menu, so read back
 * across those blocks, stopping at the first structural line or identifying header.
 */
function menuHeader(lines: readonly string[], from: number): string {
  const collected: string[] = [];
  let index = from;
  while (index >= 0) {
    while (index >= 0 && lines[index].length === 0) index -= 1;
    const block: string[] = [];
    while (index >= 0 && lines[index].length > 0 && !isRule(lines[index])) {
      if (CODEX_PROMPT_LINE.test(lines[index]) || CODEX_MENU_CONTROLS.test(lines[index]) || CODEX_COMPOSER_FOOTER.test(lines[index])) break;
      block.push(lines[index]);
      index -= 1;
    }
    if (block.length === 0) break;
    collected.unshift(...block.reverse());
    const text = collected.join('\n');
    if (CODEX_MENU_STRONG_CONTEXT.test(text)) break;
  }
  return collected.join('\n');
}

export function isCodexMenuRow(lines: readonly string[], index: number): boolean {
  if (!CODEX_MENU_ITEM.test(lines[index])) return false;

  // A composer framed by rules is a composer even when its draft is numbered. Only a menu's own
  // controls or identifying header inside the frame can make it a selector.
  const frame = framedBlock(lines, index);
  if (frame) {
    const inside = lines.slice(frame.start + 1, frame.end).join('\n');
    return CODEX_MENU_CONTROLS.test(inside) || CODEX_MENU_STRONG_CONTEXT.test(inside);
  }

  // An unframed draft can follow transcript numbered lists or questions. Only the numbered run
  // touching this row and the header/footer blocks directly beside it describe its structure.
  const run = numberedOptionRun(lines, index);
  const otherChoices = run.end > run.start;
  const header = menuHeader(lines, run.start - 1);
  const footer = adjacentBlock(lines, run.end + 1, 1);
  if (CODEX_MENU_CONTROLS.test(footer)) return true;
  return otherChoices && (CODEX_MENU_STRONG_CONTEXT.test(header) || CODEX_MENU_STRONG_CONTEXT.test(footer));
}

function findCodexPrompt(lines: readonly string[]): CodexPrompt | undefined {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = lines[index].match(CODEX_PROMPT_LINE);
    if (!match) continue;
    if (isCodexMenuRow(lines, index)) return undefined;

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
  return (agentType === 'codex' || /codex/i.test(text)) && /^\s*[›»❯>]?\s*\d+\.\s*Set up security\s*$/im.test(text) && /esc to dismiss/i.test(text);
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
const CLAUDE_TRUST_PROMPT = /Claude\s+Code'll\s+be\s+able\s+to\s+read[\s\S]*Yes,\s+I\s+trust\s+this\s+folder/u;
const CODEX_TRUST_PROMPT = /Codex\s+can\s+read,\s+edit,\s+and\s+run\s+files\s+here[\s\S]*Trust\s+and\s+continue/u;

/**
 * The folder Claude's trust menu names under "Accessing workspace:", rows joined
 * as Claude wrapped them. Undefined unless it is certain: every row starts with
 * the menu's indent and holds no whitespace, and every row but the last reaches
 * the wrap edge, so no space can hide at a line break.
 */
function claudeTrustMenuFolder(text: string, columns: number): string | undefined {
  const lines = text.split('\n');
  const header = lines.findIndex(line => /^\s*Accessing workspace:\s*$/u.test(line));
  if (header < 0) return undefined;
  const indent = /^[ ]*/u.exec(lines[header])?.[0] ?? '';
  const rest = lines.slice(header + 1);
  const start = rest.findIndex(line => line.trim());
  const end = rest.findIndex((line, index) => index > start && !line.trim());
  if (start < 0 || end < 0) return undefined;
  const rows = rest.slice(start, end);
  // Claude keeps the menu's indent as a margin on both sides.
  const edge = columns - indent.length;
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

/** Codex's own prompt glyphs. Claude's `❯` is not a Codex frame marker. */
const CODEX_FRAME_PROMPT = /^[›»](?:\s|$)/u;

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
  const last = box?.closed ? box.rows.end : lines.map(line => CODEX_FRAME_PROMPT.test(line) || /Yes,\s+I\s+trust|Trust\s+and\s+continue/u.test(line)).lastIndexOf(true);
  const first = box?.closed ? box.rows.start - 1 : last;
  return lines.slice(Math.max(0, first - FRAME_CONTEXT_ROWS), last + 1).join('').replace(/[\s─]+/gu, '');
}

/**
 * Identify an agent from one screen: Claude's closed rule/`❯`/rule composer
 * box, or Codex's `OpenAI Codex` header with its `›`/`»` prompt, or either
 * agent's folder-trust prompt. Callers that persist the result require it on
 * consecutive polls, since one frame can be anything.
 */
export function detectAgentFromScreen(text: string | undefined): CliAgentType | undefined {
  if (!text) return undefined;
  const lines = screenLines(text);
  if (findClaudeComposerBox(lines)?.closed) return 'claude';
  if (CODEX_HEADER.test(text) && lines.some(line => CODEX_FRAME_PROMPT.test(line))) return 'codex';
  if (CLAUDE_TRUST_PROMPT.test(text)) return 'claude';
  if (CODEX_TRUST_PROMPT.test(text)) return 'codex';
  return undefined;
}
