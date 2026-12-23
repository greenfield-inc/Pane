import { describe, expect, it } from 'vitest';

import { plainText, straightenKeyboardEdit, straightenSmartPunctuation, typedEdit } from './smartPunctuation';

describe('straightenSmartPunctuation', () => {
  it('turns curly quotes back into the straight ones a shell reads', () => {
    expect(straightenSmartPunctuation('git commit -m “fix it” && echo ‘done’'))
      .toBe('git commit -m "fix it" && echo \'done\'');
  });

  it('keeps apostrophes straight', () => {
    expect(straightenSmartPunctuation('don’t')).toBe('don\'t');
  });

  it('turns the em dash iOS makes from two hyphens back into them', () => {
    expect(straightenSmartPunctuation('ls —all')).toBe('ls --all');
  });

  it('turns the ellipsis character back into three dots', () => {
    expect(straightenSmartPunctuation('git diff main…HEAD')).toBe('git diff main...HEAD');
  });

  it('returns plain text unchanged', () => {
    const text = 'fix the teh typo';
    expect(straightenSmartPunctuation(text)).toBe(text);
  });
});

describe('straightenKeyboardEdit', () => {
  it('straightens what the keyboard just typed', () => {
    expect(straightenKeyboardEdit('ls -', 'ls —')).toBe('ls --');
    expect(straightenKeyboardEdit('echo ', 'echo “')).toBe('echo "');
    expect(straightenKeyboardEdit('dont', 'don’t ')).toBe('don\'t ');
  });

  it('leaves pasted text alone when a later edit types elsewhere', () => {
    const pasted = 'Read /tmp/design—final.md';
    expect(straightenKeyboardEdit(pasted, `${pasted} x`)).toBe(`${pasted} x`);
    expect(straightenKeyboardEdit(`a ${pasted}`, `ab ${pasted}`)).toBe(`ab ${pasted}`);
  });

  it('keeps earlier literal quotes and ellipses when straightening a new one', () => {
    expect(straightenKeyboardEdit('say “hi” main…HEAD ', 'say “hi” main…HEAD “'))
      .toBe('say “hi” main…HEAD "');
  });

  it('handles a deletion without touching the rest', () => {
    expect(straightenKeyboardEdit('a—b c', 'a—b ')).toBe('a—b ');
  });
});

describe('typedEdit', () => {
  const name = (previous: string, next: string) => typedEdit('name', [plainText(previous)], next).meant.join('');
  /** What a field's words meant after each of these texts in turn, each compared with the one before it. */
  const after = (kind: 'command' | 'name', texts: string[]) => texts.reduce((typed, next) => typedEdit(kind, [typed, plainText(typed.meant.join(''))], next), plainText('')).meant.join('');

  it('puts back two hyphens iOS made a long dash of, at the end and in the middle of a word', () => {
    expect(name('fix-', 'fix—')).toBe('fix--');
    expect(name('fix-login', 'fix—login')).toBe('fix--login');
    expect(name('fix--', 'fix—-')).toBe('fix---');
  });

  it('keeps what was pasted or picked in a name', () => {
    for (const text of ['Login — phase 2', 'Fix the login…', '“登录”', 'a—']) expect(name('', text)).toBe(text);
    expect(name('a', 'a—')).toBe('a—');
    expect(name('Login — phase', 'Login — phase 2')).toBe('Login — phase 2');
  });

  it('remembers what a dash was typed as while the phone still shows it', () => {
    expect(after('name', ['a-', 'a—', 'a—b', 'a—bc', 'xa—bc'])).toBe('xa--bc');
    expect(after('name', ['a-', 'a—', 'a—b', 'ab'])).toBe('ab');
    expect(after('command', ['c —', 'c —m', 'c —m “', 'c —m “x”'])).toBe('c --m "x"');
  });

  it('gets the same whether the phone kept its long dash or took the hyphens', () => {
    for (const next of ['a—b', 'a--b']) expect(after('name', ['a-', 'a—', next])).toBe('a--b');
    expect(after('name', ['a-', 'a—', 'a--b', 'a--b-', 'a--b—'])).toBe('a--b--');
    expect(after('name', ['a-b c-', 'a-b c—', 'a—b c--'])).toBe('a--b c--');
  });
});
