import { describe, expect, it } from 'vitest';

import { copyFileName, fileCardLine, handOverTitle, isPdfSentAsText, tooBigMessage } from './fileDoc';

describe('fileCardLine', () => {
  it('says the type and the size', () => {
    expect(fileCardLine('/work/terms.pdf', 123_456)).toBe('PDF document · 121 KB');
    expect(fileCardLine('/work/export.zip', 680)).toBe('Zip archive · 680 bytes');
    expect(fileCardLine('/work/report.docx', 14 * 1024 * 1024)).toBe('Word document · 14 MB');
    expect(fileCardLine('/work/model.bin', 1)).toBe('BIN file · 1 byte');
    expect(fileCardLine('/work/core', 2048)).toBe('File · 2 KB');
  });
});

describe('isPdfSentAsText', () => {
  it('spots a PDF an older computer sent as text, and leaves real text alone', () => {
    expect(isPdfSentAsText({ kind: 'text', path: '/a/terms.pdf', text: '%PDF-1.4\n%\ufffd\ufffd' })).toBe(true);
    expect(isPdfSentAsText({ kind: 'text', path: '/a/notes.md', text: 'About %PDF-1.4 headers' })).toBe(false);
    expect(isPdfSentAsText({ kind: 'pdf', path: '/a/terms.pdf', size: 9 })).toBe(false);
  });
});

describe('tooBigMessage', () => {
  it('says the size, the limit and where the file opens', () => {
    expect(tooBigMessage(14 * 1024 * 1024, 'Parsas-MacBook-Pro')).toBe('At 14 MB it is more than a computer sends to the phone (8 MB). Open it in Pane on Parsas-MacBook-Pro.');
  });
});

describe('handOverTitle', () => {
  it('is the share sheet on iPhone and iPad, and a saved copy on Android', () => {
    expect(handOverTitle('ios')).toBe('Share');
    expect(handOverTitle('android')).toBe('Save a copy');
  });
});

describe('copyFileName', () => {
  it('keeps a plain name, and drops folders, leading dots and characters a file system refuses', () => {
    expect(copyFileName('Peace by Piece terms.pdf')).toBe('Peace by Piece terms.pdf');
    expect(copyFileName('../../etc/passwd')).toBe('passwd');
    expect(copyFileName('C:\\work\\a<b>:c?.zip')).toBe('abc.zip');
    expect(copyFileName('..')).toBe('file');
    expect(copyFileName('')).toBe('file');
  });
});
