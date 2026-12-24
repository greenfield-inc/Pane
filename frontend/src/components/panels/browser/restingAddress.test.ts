import { describe, expect, it } from 'vitest';
import { restingAddress } from './restingAddress';

const shown = (address: string) => { const { scheme, site, rest } = restingAddress(address); return [scheme, site, rest]; };

describe('restingAddress', () => {
  it.each([
    ['https://www.example.com/shop?ref=mail#top', ['', 'example.com', '/shop?ref=mail#top']],
    ['https://example.com/', ['', 'example.com', '']],
    ['https://www.dev/', ['', 'www.dev', '']],
    ['http://localhost:3000/bag', ['', 'localhost:3000', '/bag']],
    ['file:///storefront/docs/plan.html', ['', 'plan.html', ' in storefront/docs']],
    ['file://server/share/plan.html', ['', 'plan.html', ' in server/share']],
  ])('%s', (address, parts) => expect(shown(address)).toEqual(parts));

  it('says when a page is not https', () => {
    expect(shown('http://www.example.com/')).toEqual(['http://', 'example.com', '']);
    expect(shown('http://192.168.1.4:8080/')).toEqual(['http://', '192.168.1.4:8080', '']);
    expect(shown('about:blank')).toEqual(['', 'about:', 'blank']);
  });

  it('names the site the page is on, whatever the address pretends', () => {
    expect(shown('https://bank.example@evil.example/')).toEqual(['', 'evil.example', '']);
    expect(shown('http://localhost.evil.example/')[0]).toBe('http://');
    expect(shown('https://b\u0430nk.example/')[1]).toMatch(/^xn--/);
  });
});
