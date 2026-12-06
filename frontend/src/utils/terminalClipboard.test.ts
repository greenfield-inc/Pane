import { describe, expect, it } from 'vitest';
import { decodeOsc52Write, terminalActionAccelerator } from './terminalClipboard';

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
});
