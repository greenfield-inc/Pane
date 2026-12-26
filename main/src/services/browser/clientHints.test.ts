import { describe, expect, it } from 'vitest';
import { clientHintsFrom, withClientHints } from './clientHints';

const HINTS = clientHintsFrom({ brands: [{ brand: 'Not;A=Brand', version: '8' }, { brand: 'Chromium', version: '150' }], mobile: false, platform: 'macOS' });

describe('client hints on page loads', () => {
  it('writes the engine\'s values as Chromium does', () => {
    expect(HINTS).toEqual({ 'sec-ch-ua': '"Not;A=Brand";v="8", "Chromium";v="150"', 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"macOS"' });
  });

  it.each(['https://example.com/', 'http://localhost:3000/', 'http://app.localhost/', 'http://127.0.0.1/', 'http://[::1]:8080/'])('adds them on %s', url => {
    expect(withClientHints(url, { Accept: '*/*' }, HINTS)).toEqual({ Accept: '*/*', ...HINTS });
  });

  it.each(['http://example.com/', 'http://localhost.example.com/', 'http://192.168.1.5/'])('sends none on %s, not even ones a redirect carried over', url => {
    expect(withClientHints(url, { Accept: '*/*', ...HINTS }, HINTS)).toEqual({ Accept: '*/*' });
  });

  it('leaves a header that is already there', () => {
    expect(withClientHints('https://example.com/', { 'Sec-CH-UA': 'theirs' }, HINTS)).toEqual({ 'Sec-CH-UA': 'theirs', 'sec-ch-ua-mobile': '?0', 'sec-ch-ua-platform': '"macOS"' });
  });
});
