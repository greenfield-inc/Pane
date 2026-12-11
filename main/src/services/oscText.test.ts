import { describe, expect, it } from 'vitest';
import { decodeOscText, hasControlCharacter } from './oscText';

describe('decodeOscText', () => {
  it('decodes padded and unpadded base64 of UTF-8 text', () => {
    expect(decodeOscText('SGk=')).toBe('Hi');
    expect(decodeOscText('SGk')).toBe('Hi');
    expect(decodeOscText('SGV5')).toBe('Hey');
    expect(decodeOscText('w6k=')).toBe('é');
    expect(decodeOscText('')).toBe('');
  });

  it('rejects padding that does not bring the value to a multiple of four', () => {
    expect(decodeOscText('SGk==')).toBeUndefined();
    expect(decodeOscText('SGV5=')).toBeUndefined();
    expect(decodeOscText('SA=')).toBeUndefined();
  });

  it('rejects what is not base64', () => {
    expect(decodeOscText('SGk!')).toBeUndefined();
    expect(decodeOscText('SG=k')).toBeUndefined();
    expect(decodeOscText('SGk===')).toBeUndefined();
    expect(decodeOscText('SGk-')).toBeUndefined(); // base64url
    expect(decodeOscText('A')).toBeUndefined(); // one character holds no whole byte
    expect(decodeOscText('QUJDR')).toBeUndefined();
  });

  it('rejects bytes that are not UTF-8', () => {
    expect(decodeOscText('/w==')).toBeUndefined(); // 0xff
    expect(decodeOscText('wyg=')).toBeUndefined(); // 0xc3 0x28
  });

  it('rejects C0, DEL and C1 control characters', () => {
    expect(decodeOscText('bGluZQpicmVhaw==')).toBeUndefined(); // "line\nbreak"
    expect(decodeOscText('B2JlbGw=')).toBeUndefined(); // "\u0007bell"
    expect(decodeOscText('YX9i')).toBeUndefined(); // "a\u007fb"
    expect(decodeOscText('YcKFYg==')).toBeUndefined(); // "a\u0085b"
  });

  it('holds a value to its encoded and decoded byte limits', () => {
    // "é" is 4 characters encoded and 2 bytes decoded.
    expect(decodeOscText('w6k=', { encoded: 4, decoded: 2 })).toBe('é');
    expect(decodeOscText('w6k=', { encoded: 3, decoded: 2 })).toBeUndefined();
    expect(decodeOscText('w6k=', { encoded: 4, decoded: 1 })).toBeUndefined();
  });
});

describe('hasControlCharacter', () => {
  it('finds C0, DEL and C1 controls and nothing else', () => {
    expect(hasControlCharacter('tab\there')).toBe(true);
    expect(hasControlCharacter('\u001b[0m')).toBe(true);
    expect(hasControlCharacter('\u007f')).toBe(true);
    expect(hasControlCharacter('\u009f')).toBe(true);
    expect(hasControlCharacter('plain text, é and 🙂')).toBe(false);
    expect(hasControlCharacter(' ')).toBe(false);
  });
});
