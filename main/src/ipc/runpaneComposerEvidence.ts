import type { TerminalPanelState } from '../../../shared/types/panels';
import { isCodexMenuRow, isRule } from '../services/agents/agentScreenSignature';
import { CODEX_LOADING_HEADER } from '../services/agentStatus/manifests';

export type ComposerEvidenceVerdict = 'staged' | 'cleared' | 'unknown';

const COMPOSER_PROMPT_PATTERN = /^[>›»❯▌]/u;
const CODEX_COMPOSER_PROMPT_PATTERN = /^[›»]/u;

function isComposerPromptLine(lines: readonly string[], index: number): boolean {
  const line = lines[index];
  if (!COMPOSER_PROMPT_PATTERN.test(line)) return false;
  return !CODEX_COMPOSER_PROMPT_PATTERN.test(line) || !isCodexMenuRow(lines, index);
}

function isCodexPromptLine(lines: readonly string[], index: number): boolean {
  return CODEX_COMPOSER_PROMPT_PATTERN.test(lines[index]) && !isCodexMenuRow(lines, index);
}
const COMPOSER_AUXILIARY_PATTERN = /^(?:\/\S|\[Pasted Content|(?:press\s+)?(?:ctrl|control)\+enter\s+to\s+submit)/iu;
const MAX_MARKER_LENGTH = 80;

const PENDING_COMPOSER_PATTERN = /\[Pasted (?:Content|text)[^\]]*\]|(?:press\s+)?(?:ctrl|control)\+enter\s+to\s+submit/iu;
/** Without a prompt line, only the screen's last few lines can be a composer. */
const COMPOSER_TAIL_LINES = 3;

/**
 * Codex 0.160 reserves a status row between its composer gap and shortcut row.
 * StartupDraft leaves it empty during daemon/trust checks; ChatWidget fills it.
 * Codex 0.177 frames its composer: the frame's lower rule stands where the gap
 * was, and a status too long for the terminal wraps between it and the shortcuts.
 * Require that exact bottom surface, not model names inside a multiline draft.
 * Custom/hidden footers without these markers remain unverified.
 */
function configuredCodexFooterStart(lines: readonly string[]): number | undefined {
  const last = lines.map(line => line.length > 0).lastIndexOf(true);
  if (last < 2 || !/^(?:← for agents · )?\? for shortcuts\b/iu.test(lines[last])) return undefined;
  let start = last - 1;
  if (lines[start - 1] !== '') {
    // Only the frame's rule shows where a wrapped status begins.
    while (start > 0 && lines[start] !== '' && !isRule(lines[start - 1])) start -= 1;
    if (!isRule(lines[start - 1])) return undefined;
  }
  const status = lines[start];
  const configured = /^(?:gpt[-\s]\d[\w.-]*|o\d(?:[-.][\w.-]+)?)(?:\s|$)/iu.test(status)
    || /^\d+% context left\b/iu.test(status);
  return configured ? start : undefined;
}

export function hasConfiguredCodexScreen(text: string): boolean {
  if (CODEX_LOADING_HEADER.test(text)) return false;
  const lines = text.split(/\r?\n/u).map(line => line.trim());
  const footer = configuredCodexFooterStart(lines);
  return footer !== undefined && lines.some((line, index) => index < footer && isCodexPromptLine(lines, index));
}

/**
 * Whether the composer holds a paste marker or Codex's Ctrl+Enter hint. Only
 * the composer counts: the last prompt line and what follows it (or, with no
 * prompt line, the last few lines), so an earlier `[Pasted text #1]` turn in
 * the transcript above does not.
 */
export function looksLikePendingComposer(text: string): boolean {
  const lines = text.split(/\r?\n/u).map(line => line.trim());
  let promptLine = -1;
  for (let index = lines.length - 1; index >= 0 && promptLine < 0; index -= 1) {
    if (isComposerPromptLine(lines, index)) promptLine = index;
  }
  const composer = promptLine >= 0
    ? lines.slice(promptLine)
    : lines.filter(line => line.length > 0).slice(-COMPOSER_TAIL_LINES);
  return composer.some(line => PENDING_COMPOSER_PATTERN.test(line));
}

export function isSlashCommandInput(input: string): boolean {
  return /^\/\S/u.test(input.trimStart());
}

export function assessComposerEvidence(args: {
  beforeText: string;
  afterText: string;
  stagedText: string;
  agentType?: TerminalPanelState['agentType'];
}): ComposerEvidenceVerdict {
  const marker = firstNonEmptyLine(args.stagedText)?.slice(0, MAX_MARKER_LENGTH);
  if (!marker) {
    return 'unknown';
  }

  if (args.agentType === 'opencode') {
    const before = openCodeComposer(args.beforeText);
    const after = openCodeComposer(args.afterText);
    // Soft wrapping inserts line breaks inside words; compare prompt content
    // independently of the TUI's current column width.
    if (before === undefined || after === undefined) return 'unknown';
    const pasteMarker = `[Pasted ~${args.stagedText.trim().split(/\r?\n/u).length} lines]`.replace(/\s/gu, '');
    const normalizedBefore = before.replace(/\s/gu, '');
    const content = normalizedBefore.includes(pasteMarker) ? pasteMarker : marker.replace(/\s/gu, '');
    if (!normalizedBefore.includes(content)) return 'unknown';
    if (!after.replace(/\s/gu, '').includes(content)) return 'cleared';
    return before === after ? 'staged' : 'unknown';
  }

  const reader = args.agentType ? FIXED_COMPOSER_READERS.get(args.agentType) : undefined;
  if (reader) {
    const before = reader.composer(args.beforeText);
    const after = reader.composer(args.afterText);
    if (before === undefined || after === undefined) return 'unknown';
    // A long paste shows as a marker (`[paste #1 +12 lines]` in Pi) instead of the text.
    const content = (reader.pasteMarker.exec(before)?.[0] ?? marker).replace(/\s/gu, '');
    if (!before.replace(/\s/gu, '').includes(content)) return 'unknown';
    if (!after.replace(/\s/gu, '').includes(content)) return 'cleared';
    return before === after ? 'staged' : 'unknown';
  }

  if (!args.afterText.includes(marker)) {
    return 'cleared';
  }

  const beforeComposerLine = lastComposerLine(args.beforeText, marker);
  const afterComposerLine = lastComposerLine(args.afterText, marker);
  if (
    beforeComposerLine !== undefined &&
    afterComposerLine !== undefined &&
    beforeComposerLine === afterComposerLine
  ) {
    return 'staged';
  }

  return 'unknown';
}

/** Scope input to the live footer's textarea, excluding padded agent/model metadata. */
function openCodeComposer(text: string): string | undefined {
  const lines = text.split(/\r?\n/u);
  const footer = lines.map(line => line.includes('ctrl+p commands')).lastIndexOf(true);
  if (footer < 0 || lines.slice(footer + 1).filter(line => line.trim()).length > 2) return undefined;
  let end = footer;
  // Transparent themes render the bottom border entirely as spaces.
  while (end > 0 && !lines[end - 1].trim()) end -= 1;
  if (end > 0 && /^\s*╹▀{3,}/u.test(lines[end - 1])) end -= 1;
  let start = end;
  while (start > 0 && /^\s*┃/u.test(lines[start - 1])) start -= 1;
  const rows = lines.slice(start, end).map(line => line.replace(/^\s*┃\s?/u, '').trim());
  const metadataGap = rows.lastIndexOf('');
  if (rows[0] !== '' || metadataGap < 1 || metadataGap === rows.length - 1) return undefined;
  return rows.slice(1, metadataGap).join('\n');
}

const PI_PASTE_MARKER = /\[paste #\d+(?: \+\d+ lines| \d+ chars)?\]/u;
const PI_FOOTER_STATS = /(?:\d+(?:\.\d+)?%|\?)\/\d+(?:\.\d+)?[kMB]?\b/u;
const AGY_PASTE_MARKER = /\[Pasted text #\d+(?: \+\d+ lines| \d+ chars)?\]/u;
const AGY_MODE_PLACEHOLDER = /^(?:(?:Auto|Default|Accept[- ]edits|Plan|Best-of-N)\s+mode:\s+(?:edits|file edits|research|parallel arms)\b.*(?:\(shift\+tab to cycle\)|\.{3}|…)|(?:Auto|Default|Accept[- ]edits|Plan|Best-of-N)(?:\s+mode:.*)?\s*\(shift\+tab to cycle\))$/iu;
const AGY_FOOTER = /(?:\? for shortcuts|press ctrl\+[cd] again to exit|(?:default|accept-edits|auto|plan|best-of-n)\s*·\s*\S)/iu;

/**
 * Antigravity's composer: the rows between its `>` prompt's surrounding rules,
 * when Antigravity's footer (and while working, its status tray) follows below.
 */
function agyComposer(text: string): string | undefined {
  const lines = text.split(/\r?\n/u);
  const rules: number[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (/^\s*─{20,}\s*$/u.test(lines[index])) rules.push(index);
  }
  for (let r = rules.length - 1; r >= 1; r -= 1) {
    const top = rules[r - 1];
    const bottom = rules[r];
    if (bottom <= top + 1) continue;
    const first = lines[top + 1].trim();
    if (!/^>(?:\s|$)/u.test(first)) continue;
    const tail = lines.slice(bottom + 1).filter(line => line.trim());
    if (tail.length === 0 || tail.length > 10 || !AGY_FOOTER.test(tail[tail.length - 1])) return undefined;
    if (tail.some(line => /^\s*Keyboard:.*\benter\s+(?:Select|Confirm)\b/iu.test(line))) return undefined;
    const body = [first.replace(/^>\s?/u, ''), ...lines.slice(top + 2, bottom).map(line => line.trim())]
      .filter(line => line.length > 0 && !AGY_MODE_PLACEHOLDER.test(line));
    return body.join('\n');
  }
  return undefined;
}

/**
 * Pi's composer: the rows between its last two rules, when a footer of at most
 * three rows ending in pi's stats row (`0.0%/128k`) follows the closing rule.
 * The opening rule may carry the working spinner (`── ⠋ Working ───`).
 */
export function piComposer(text: string): string | undefined {
  const lines = text.split(/\r?\n/u);
  const bottom = lines.map(line => /^\s*─{3,}\s*$/u.test(line)).lastIndexOf(true);
  if (bottom < 1) return undefined;
  const footer = lines.slice(bottom + 1).filter(line => line.trim());
  if (footer.length === 0 || footer.length > 3 || !PI_FOOTER_STATS.test(footer[footer.length - 1])) return undefined;
  let top = bottom - 1;
  while (top >= 0 && !/^\s*─[^\n]*─{2,}\s*$/u.test(lines[top])) top -= 1;
  if (top < 0) return undefined;
  return lines.slice(top + 1, bottom).map(line => line.trim()).filter(Boolean).join('\n');
}

/** Agents whose composer a reader finds on screen, and the marker a long paste shows as. */
interface ComposerReader {
  composer: (text: string) => string | undefined;
  pasteMarker: RegExp;
}
const FIXED_COMPOSER_READERS = new Map<string, ComposerReader>([
  ['pi', { composer: piComposer, pasteMarker: PI_PASTE_MARKER }],
  ['agy', { composer: agyComposer, pasteMarker: AGY_PASTE_MARKER }],
]);

export function firstNonEmptyLine(text: string | undefined): string | undefined {
  return text
    ?.split(/\r?\n/u)
    .map(line => line.trim())
    .find(line => line.length > 0);
}

function lastComposerLine(text: string, marker: string): string | undefined {
  const lines = text.split(/\r?\n/u).map(line => line.trim());
  const composerEnd = configuredCodexFooterStart(lines) ?? lines.length;
  for (let index = composerEnd - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (!line.includes(marker)) {
      continue;
    }

    const followingLines = lines.slice(index + 1, composerEnd).filter(candidate => candidate.length > 0);
    const couldBeTranscript = followingLines.some(candidate => !isRule(candidate) && !COMPOSER_AUXILIARY_PATTERN.test(candidate));
    if (couldBeTranscript) {
      return undefined;
    }

    if (isComposerPromptLine(lines, index) || (line === marker && followingLines.length === 0)) {
      return line;
    }
  }
  return undefined;
}
