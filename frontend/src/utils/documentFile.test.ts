import { describe, expect, it } from 'vitest';
import { documentFileName, documentFileType, isPdfFile, looksBinary } from '../../../shared/utils/documentFile';

const bytes = (text: string) => new TextEncoder().encode(text);

describe('documentFileType', () => {
  it('names the types people attach, by extension in any case and either separator', () => {
    expect(documentFileType('/work/Peace by Piece terms.pdf')).toEqual({ words: 'PDF document', mime: 'application/pdf' });
    expect(documentFileType('C:\\work\\Export.ZIP')).toEqual({ words: 'Zip archive', mime: 'application/zip' });
    expect(documentFileType('report.docx').words).toBe('Word document');
    expect(documentFileType('budget.xlsx').words).toBe('Excel spreadsheet');
    expect(documentFileType('deck.pptx').words).toBe('PowerPoint presentation');
  });

  it('calls an unknown type by its extension, and a file without one just a file', () => {
    expect(documentFileType('model.bin')).toEqual({ words: 'BIN file', mime: 'application/octet-stream' });
    expect(documentFileType('/work/core').words).toBe('File');
    expect(documentFileType('/work/.env').words).toBe('File');
    expect(documentFileType('notes.a very long ending').words).toBe('File');
  });
});

describe('isPdfFile', () => {
  it('goes by the extension', () => {
    expect(isPdfFile('/a/Terms.PDF')).toBe(true);
    expect(isPdfFile('C:\\a\\terms.pdf')).toBe(true);
    expect(isPdfFile('/a/pdf')).toBe(false);
    expect(isPdfFile('/a/terms.pdf.txt')).toBe(false);
  });
});

describe('documentFileName', () => {
  it('is the last part of a path in either separator', () => {
    expect(documentFileName('/a/b/terms.pdf')).toBe('terms.pdf');
    expect(documentFileName('C:\\a\\terms.pdf')).toBe('terms.pdf');
  });
});

describe('looksBinary', () => {
  it('reads text as text: plain, non-ASCII, tabs and line ends, terminal colour codes, nothing at all', () => {
    expect(looksBinary(bytes('# Plan\r\n\tstep one — done ✓\n'), false)).toBe(false);
    expect(looksBinary(bytes('\x1b[32mok\x1b[0m\n'), false)).toBe(false);
    expect(looksBinary(new Uint8Array(), false)).toBe(false);
  });

  it('reads a NUL, a control byte or bytes that are not UTF-8 as binary', () => {
    expect(looksBinary(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]), false)).toBe(true);
    expect(looksBinary(new Uint8Array([0x68, 0x69, 0x01]), false)).toBe(true);
    expect(looksBinary(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), false)).toBe(true);
    // A PDF's second line is four bytes over 127, there to say it is binary.
    expect(looksBinary(new Uint8Array([...bytes('%PDF-1.4\n%'), 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]), false)).toBe(true);
  });

  it('forgives a character cut off where the sample ends, only when the file goes on', () => {
    const cut = bytes('done ✓').slice(0, -1);
    expect(looksBinary(cut, true)).toBe(false);
    expect(looksBinary(cut, false)).toBe(true);
  });
});
