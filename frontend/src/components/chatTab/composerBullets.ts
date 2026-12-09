/**
 * Bullet lists in the chat input (T-137). The text stays plain markdown: a line that starts
 * with "- " (or "* "), after any indent, is a bullet. Enter continues the list, Enter on an
 * empty bullet ends it, and Tab / Shift-Tab indent and outdent by two spaces. Keys off a
 * bullet return undefined, so Enter still sends and Tab still moves focus; so does Shift-Tab
 * on a bullet with no indent left.
 */

/** Replace text[start, end) with insert, then select [selectionStart, selectionEnd) in the new text. */
export interface BulletEdit {
  start: number;
  end: number;
  insert: string;
  selectionStart: number;
  selectionEnd: number;
}

const INDENT = '  ';
const BULLET = /^( *)([-*]) /;

function lineStart(text: string, index: number): number {
  return text.lastIndexOf('\n', index - 1) + 1;
}

function lineEnd(text: string, index: number): number {
  const end = text.indexOf('\n', index);
  return end < 0 ? text.length : end;
}

function enter(text: string, caret: number): BulletEdit | undefined {
  const start = lineStart(text, caret);
  const end = lineEnd(text, caret);
  const line = text.slice(start, end);
  const bullet = BULLET.exec(line);
  if (!bullet) return undefined;
  const prefix = bullet[0].length;
  if (caret - start < prefix) return { start: caret, end: caret, insert: '\n', selectionStart: caret + 1, selectionEnd: caret + 1 };
  if (!line.slice(prefix).trim()) return { start, end, insert: '', selectionStart: start, selectionEnd: start };
  const insert = `\n${bullet[1]}${bullet[2]} `;
  // Spaces after the caret would follow the new marker; drop them.
  const rest = caret + (/^ */.exec(text.slice(caret, end))?.[0].length ?? 0);
  return { start: caret, end: rest, insert, selectionStart: caret + insert.length, selectionEnd: caret + insert.length };
}

/**
 * Enter over a selection that touches a bullet replaces the selection as typing would, then
 * continues the list; it never falls through to sending the draft.
 */
function enterOverSelection(text: string, from: number, to: number): BulletEdit | undefined {
  const start = lineStart(text, from);
  const end = lineEnd(text, to);
  if (!text.slice(start, end).split('\n').some(line => BULLET.test(line))) return undefined;
  const removed = to - from;
  const edit = enter(text.slice(0, from) + text.slice(to), from);
  if (!edit) return { start: from, end: to, insert: '\n', selectionStart: from + 1, selectionEnd: from + 1 };
  // enter() edits a span around the caret; widen it over the removed selection.
  return { ...edit, end: edit.end + removed };
}

function indent(text: string, from: number, to: number, outdent: boolean): BulletEdit | undefined {
  const start = lineStart(text, from);
  const end = lineEnd(text, Math.max(from, to));
  const lines = text.slice(start, end).split('\n');
  if (!lines.every(line => BULLET.test(line))) return undefined;
  // Shift-Tab with nothing left to outdent moves focus back, as it does off a list.
  if (outdent && lines.every(line => !BULLET.exec(line)![1].length)) return undefined;
  // Each line's change in length, so the selection stays on the same characters.
  const shifts = lines.map(line => outdent ? -Math.min(INDENT.length, BULLET.exec(line)![1].length) : INDENT.length);
  const insert = lines.map((line, index) => shifts[index] > 0 ? INDENT + line : line.slice(-shifts[index])).join('\n');
  const moved = (position: number) => {
    let offset = 0;
    let at = start;
    for (const [index, line] of lines.entries()) {
      if (position < at) break;
      offset += Math.max(shifts[index], -(position - at));
      at += line.length + 1;
    }
    return position + offset;
  };
  return { start, end, insert, selectionStart: moved(from), selectionEnd: moved(to) };
}

/** The edit a key makes on a bullet line, or undefined when the key keeps its usual meaning. */
export function bulletKey(text: string, selectionStart: number, selectionEnd: number, key: string, shift: boolean): BulletEdit | undefined {
  if (key === 'Enter') {
    if (shift) return undefined;
    return selectionStart === selectionEnd ? enter(text, selectionStart) : enterOverSelection(text, selectionStart, selectionEnd);
  }
  if (key === 'Tab') return indent(text, selectionStart, selectionEnd, shift);
  return undefined;
}

export function applyBulletEdit(text: string, edit: BulletEdit): string {
  return text.slice(0, edit.start) + edit.insert + text.slice(edit.end);
}

/**
 * Applies an edit to the input as typing would, so undo takes it back and the input's
 * change handler sees the new text.
 */
export function typeBulletEdit(box: HTMLTextAreaElement, edit: BulletEdit) {
  if (box.value.slice(edit.start, edit.end) !== edit.insert) {
    box.setSelectionRange(edit.start, edit.end);
    // execCommand is deprecated but still the only way to edit a textarea with undo history.
    const typed = edit.insert
      ? box.ownerDocument.execCommand('insertText', false, edit.insert)
      : box.ownerDocument.execCommand('delete');
    if (!typed) {
      box.setRangeText(edit.insert, edit.start, edit.end);
      box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: edit.insert }));
    }
  }
  box.setSelectionRange(edit.selectionStart, edit.selectionEnd);
}

/** A bullet's marker ("-" or "*") at index in the text, and its nesting level (two spaces a level). */
export interface BulletMarker {
  index: number;
  level: number;
}

/** Past this length a draft draws no bullets, so a huge paste lays out once, not twice (D-7). */
export const BULLET_DRAW_LIMIT = 100_000;
const FENCE = /^ {0,3}(```|~~~)/;

/**
 * Where the input draws a round bullet over a list marker, in text order (T-198). Lines inside a
 * fenced code block are code, which markdown shows as typed, so they get none.
 */
export function bulletMarkers(text: string): BulletMarker[] {
  const markers: BulletMarker[] = [];
  if (text.length > BULLET_DRAW_LIMIT) return markers;
  let start = 0;
  let fence: string | undefined;
  for (const line of text.split('\n')) {
    const opens = FENCE.exec(line)?.[1];
    if (fence) {
      if (opens === fence) fence = undefined;
    } else if (opens) {
      fence = opens;
    } else {
      const bullet = BULLET.exec(line);
      if (bullet) markers.push({ index: start + bullet[1].length, level: Math.floor(bullet[1].length / INDENT.length) });
    }
    start += line.length + 1;
  }
  return markers;
}
