import { describe, expect, it, vi } from 'vitest';
import { copyTerminalSelectionInPage, decodeOsc52Write, terminalActionAccelerator } from './terminalClipboard';

describe('terminalActionAccelerator', () => {
  it('names the command modifier for the platform', () => {
    expect(terminalActionAccelerator('mod+c', true)).toBe('Cmd+C');
    expect(terminalActionAccelerator('mod+shift+c', false)).toBe('Ctrl+Shift+C');
    expect(terminalActionAccelerator('mod+v', false)).toBe('Ctrl+V');
  });

  it('keeps macOS Control apart from Command, and names keys as Electron does', () => {
    expect(terminalActionAccelerator('ctrl+alt+ArrowUp', true)).toBe('Ctrl+Alt+Up');
    expect(terminalActionAccelerator('shift+Enter', false)).toBe('Shift+Enter');
  });

  it('has no accelerator for an unassigned action or a two-step key', () => {
    expect(terminalActionAccelerator(null, false)).toBeUndefined();
    expect(terminalActionAccelerator('mod+k mod+c', false)).toBeUndefined();
  });
});

describe('decodeOsc52Write', () => {
  it('decodes UTF-8 clipboard writes for any target', () => {
    expect(decodeOsc52Write('c;aGVsbG8gd29ybGQ=')).toBe('hello world');
    expect(decodeOsc52Write(';aMOpbGxv')).toBe('héllo');
  });

  it('refuses clipboard reads and empty or malformed payloads', () => {
    expect(decodeOsc52Write('c;?')).toBeNull();
    expect(decodeOsc52Write('c;')).toBeNull();
    expect(decodeOsc52Write('c;not base64!')).toBeNull();
    expect(decodeOsc52Write('aGVsbG8=')).toBeNull();
  });

  it('refuses bytes that are not UTF-8 instead of copying replacement characters', () => {
    expect(decodeOsc52Write('c;/w==')).toBeNull();
    // "ok" and then the first two bytes of a three-byte character.
    expect(decodeOsc52Write('c;b2vigg==')).toBeNull();
  });

  it('accepts base64 without padding or with whitespace in it', () => {
    expect(decodeOsc52Write('c;YQ')).toBe('a');
    expect(decodeOsc52Write('c;aGVs\nbG8g d29y\tbGQ=')).toBe('hello world');
  });

  it('decodes a large selection of mixed scripts whole', () => {
    const selection = 'plain, héllo, 日本語, 🚀\r\n'.repeat(5_000);
    expect(decodeOsc52Write(`c;${Buffer.from(selection).toString('base64')}`)).toBe(selection);
  });
});

// #1926 review S3: the remote web terminal's copy key.
describe('copyTerminalSelectionInPage', () => {
  it('writes the selection to the clipboard on a secure page', () => {
    const writeText = vi.fn(async () => {});
    const execCopy = vi.fn(() => true);
    copyTerminalSelectionInPage('picked', { clipboard: { writeText }, execCopy });
    expect(writeText).toHaveBeenCalledWith('picked');
    expect(execCopy).not.toHaveBeenCalled();
  });

  it('runs the copy command of the browser over plain http, where there is no clipboard API', () => {
    const execCopy = vi.fn(() => true);
    copyTerminalSelectionInPage('picked', { clipboard: undefined, execCopy });
    expect(execCopy).toHaveBeenCalledOnce();
    copyTerminalSelectionInPage('picked', { clipboard: {}, execCopy });
    expect(execCopy).toHaveBeenCalledTimes(2);
  });

  it('falls back to the copy command when the clipboard refuses the write', async () => {
    const execCopy = vi.fn(() => true);
    copyTerminalSelectionInPage('picked', { clipboard: { writeText: async () => { throw new Error('denied'); } }, execCopy });
    await vi.waitFor(() => expect(execCopy).toHaveBeenCalledOnce());
  });

  it('does nothing without a selection', () => {
    const execCopy = vi.fn(() => true);
    copyTerminalSelectionInPage('', { clipboard: undefined, execCopy });
    expect(execCopy).not.toHaveBeenCalled();
  });
});
