import { describe, expect, it } from 'vitest';
import { applyBulletEdit, BULLET_DRAW_LIMIT, bulletKey, bulletMarkers } from './composerBullets';

/** Presses a key with the caret (or selection) marked by | (or [ and ]) in the text; returns the result the same way. */
function press(marked: string, key: 'Enter' | 'Tab', shift = false): string | undefined {
  const collapsed = marked.indexOf('|');
  const start = collapsed >= 0 ? collapsed : marked.indexOf('[');
  const end = collapsed >= 0 ? collapsed : marked.indexOf(']') - 1;
  const text = marked.replace(/[|[\]]/g, '');
  const edit = bulletKey(text, start, end, key, shift);
  if (!edit) return undefined;
  const next = applyBulletEdit(text, edit);
  return edit.selectionStart === edit.selectionEnd
    ? next.slice(0, edit.selectionStart) + '|' + next.slice(edit.selectionStart)
    : next.slice(0, edit.selectionStart) + '[' + next.slice(edit.selectionStart, edit.selectionEnd) + ']' + next.slice(edit.selectionEnd);
}

describe('bullet lists in the chat input', () => {
  it('Enter on a bullet starts the next bullet', () => {
    expect(press('Notes:\n- first|', 'Enter')).toBe('Notes:\n- first\n- |');
  });

  it('Enter keeps the bullet marker and its indent', () => {
    expect(press('- a\n  * nested|', 'Enter')).toBe('- a\n  * nested\n  * |');
  });

  it('Enter in the middle of a bullet moves the rest of the line to the new bullet', () => {
    expect(press('- one| two', 'Enter')).toBe('- one\n- |two');
  });

  it('Enter on an empty bullet ends the list, leaving an empty line', () => {
    expect(press('- a\n- |', 'Enter')).toBe('- a\n|');
    expect(press('- a\n  - |', 'Enter')).toBe('- a\n|');
  });

  it('Enter outside a list is left alone, so it still sends', () => {
    expect(press('hello|', 'Enter')).toBeUndefined();
    expect(press('- a\nplain text|', 'Enter')).toBeUndefined();
    expect(press('-not a bullet|', 'Enter')).toBeUndefined();
    expect(press('', 'Enter')).toBeUndefined();
  });

  it('Enter over a selection on a bullet replaces it and continues the list, never sending (review F-1)', () => {
    expect(press('- [draft] for editing', 'Enter')).toBe('- \n- |for editing');
    expect(press('- draft for [editing]', 'Enter')).toBe('- draft for \n- |');
    expect(press('- [one]', 'Enter')).toBe('|');
  });

  it('Enter over a selection reaching into a bullet keeps the draft with a line break', () => {
    expect(press('pl[ain\n- a]b', 'Enter')).toBe('pl\n|b');
  });

  it('Enter over a selection with no bullet is left alone, so it still sends', () => {
    expect(press('[hello]', 'Enter')).toBeUndefined();
  });

  it('Enter with the caret before the marker inserts a plain line break', () => {
    expect(press('|- a', 'Enter')).toBe('\n|- a');
  });

  it('Tab indents the bullet line by two spaces, keeping the caret in its text', () => {
    expect(press('- a\n- b|c', 'Tab')).toBe('- a\n  - b|c');
  });

  it('Shift-Tab outdents by up to two spaces', () => {
    expect(press('- a\n    - b|', 'Tab', true)).toBe('- a\n  - b|');
    expect(press('- a\n - b|', 'Tab', true)).toBe('- a\n- b|');
  });

  it('Shift-Tab on an unindented bullet is left alone, so focus can leave the input (review F-3)', () => {
    expect(press('- a|', 'Tab', true)).toBeUndefined();
    expect(press('[- a\n- b]', 'Tab', true)).toBeUndefined();
  });

  it('Shift-Tab over a selection outdents the lines that have an indent', () => {
    expect(press('[- a\n  - b]', 'Tab', true)).toBe('[- a\n- b]');
  });

  it('Tab indents every bullet line in a selection', () => {
    expect(press('- [a\n- b]', 'Tab')).toBe('  - [a\n  - b]');
  });

  it('Tab off a bullet is left alone, so focus moves as usual', () => {
    expect(press('hello|', 'Tab')).toBeUndefined();
    expect(press('[- a\nplain]', 'Tab')).toBeUndefined();
  });
});

describe('bulletMarkers (T-198)', () => {
  it('finds each line\'s marker and its nesting level, two spaces a level', () => {
    expect(bulletMarkers('Plan:\n- a\n  - b\n    * c\n- d')).toEqual([
      { index: 6, level: 0 }, { index: 12, level: 1 }, { index: 20, level: 2 }, { index: 24, level: 0 },
    ]);
  });

  it('needs the space after the marker, so "-" alone and "-x" stay text', () => {
    expect(bulletMarkers('-')).toEqual([]);
    expect(bulletMarkers('-x\nwell - not\n--- rule')).toEqual([]);
    expect(bulletMarkers('- ')).toEqual([{ index: 0, level: 0 }]);
  });

  it('rounds an odd indent down to the level below', () => {
    expect(bulletMarkers('   - a')).toEqual([{ index: 3, level: 1 }]);
  });

  it('draws none inside a fenced code block, where markdown shows the line as typed (#1986 review)', () => {
    const text = '- before\n```js\n/**\n * @param x\n- removed\n```\n- after\n~~~\n- kept as code\n~~~';
    expect(bulletMarkers(text).map(({ index }) => text.slice(index).split('\n')[0])).toEqual(['- before', '- after']);
  });

  it('draws none in a draft past the size limit, so a huge paste lays out once', () => {
    expect(bulletMarkers(`- a\n${'x'.repeat(BULLET_DRAW_LIMIT)}`)).toEqual([]);
  });
});
