import { describe, expect, it } from 'vitest';

import { base64Chunks, parsePdfEvent, pdfCommandScript } from './pdfBridge';

describe('base64Chunks', () => {
  it('cuts on 4-character groups, so each part decodes alone and the parts join back to the bytes', () => {
    const bytes = Uint8Array.from({ length: 1000 }, (_, index) => (index * 7) % 256);
    const data = btoa(String.fromCharCode(...bytes));
    const chunks = base64Chunks(data, 30);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.slice(0, -1).every(chunk => chunk.length === 28)).toBe(true);
    expect(chunks.join('')).toBe(data);
    expect(Array.from(chunks.map(chunk => atob(chunk)).join(''), char => char.charCodeAt(0))).toEqual(Array.from(bytes));
  });

  it('is one part for a small file and none for an empty one', () => {
    expect(base64Chunks('JVBERg==')).toEqual(['JVBERg==']);
    expect(base64Chunks('')).toEqual([]);
  });
});

describe('parsePdfEvent', () => {
  it('reads the page\'s events', () => {
    expect(parsePdfEvent('{"type":"ready"}')).toEqual({ type: 'ready' });
    expect(parsePdfEvent('{"type":"loaded","pages":12}')).toEqual({ type: 'loaded', pages: 12 });
    expect(parsePdfEvent('{"type":"page","page":3}')).toEqual({ type: 'page', page: 3 });
    expect(parsePdfEvent('{"type":"error","reason":"password"}')).toEqual({ type: 'error', reason: 'password' });
    expect(parsePdfEvent('{"type":"error","reason":"anything"}')).toEqual({ type: 'error', reason: 'damaged' });
  });

  it('drops anything else', () => {
    expect(parsePdfEvent('not json')).toBeNull();
    expect(parsePdfEvent('null')).toBeNull();
    expect(parsePdfEvent('{"type":"loaded","pages":"12"}')).toBeNull();
    expect(parsePdfEvent('{"type":"page","page":0}')).toBeNull();
    expect(parsePdfEvent('{"type":"navigate","url":"https://example.com"}')).toBeNull();
  });
});

describe('pdfCommandScript', () => {
  it('hands the page one command as a script that ends in true', () => {
    expect(pdfCommandScript({ type: 'chunk', data: 'JVBERg==' })).toBe('window.panePdf.receive({"type":"chunk","data":"JVBERg=="});true;');
    expect(pdfCommandScript({ type: 'open' })).toBe('window.panePdf.receive({"type":"open"});true;');
  });
});
