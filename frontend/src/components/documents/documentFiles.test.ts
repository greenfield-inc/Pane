import { afterEach, describe, expect, it, vi } from 'vitest';
import { bytesToBase64 } from '../../../../shared/utils/base64';
import {
  base64ToBytes, canShareFile, downloadFile, fileFromBase64, fitsToSend, isPdfSentAsText, nextPdfZoom, outdatedPdfLine,
  pdfPageAt, pdfPageSize, readFailedLine, savedFileName, shareFile, tooBigToSendLine,
} from './documentFiles';

const MIB = 1024 * 1024;

afterEach(() => { vi.unstubAllGlobals(); });

describe('a PDF or another file that is not text', () => {
  it('knows a PDF an older Pane read as text, and says to update that machine', () => {
    expect(isPdfSentAsText('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n1 0 obj')).toBe(true);
    expect(isPdfSentAsText('# Notes about %PDF- headers')).toBe(false);
    expect(isPdfSentAsText('')).toBe(false);
    expect(outdatedPdfLine('report.pdf', 'Mac mini')).toBe('report.pdf is a PDF, and the Pane on Mac mini is too old to send one. Update Pane on Mac mini, then open it again.');
  });

  it('names the saved file after the file, or the label when there is no path', () => {
    expect(savedFileName('/work/out/report.zip', 'The build')).toBe('report.zip');
    expect(savedFileName('C:\\work\\out\\report.zip', 'The build')).toBe('report.zip');
    expect(savedFileName(undefined, 'The build')).toBe('The build');
  });

  it('says a file over 8 MiB is too big to send, with its size and where to open it', () => {
    expect(fitsToSend(8 * MIB)).toBe(true);
    expect(fitsToSend(8 * MIB + 1)).toBe(false);
    expect(tooBigToSendLine('report.zip', 'Parsas-MacBook-Pro', 14 * MIB)).toBe('report.zip is 14 MB, more than Pane sends to another screen (8 MB). Open it on Parsas-MacBook-Pro.');
    expect(tooBigToSendLine('report.zip', 'Parsas-MacBook-Pro')).toBe('report.zip is more than Pane sends to another screen (8 MB). Open it on Parsas-MacBook-Pro.');
    expect(readFailedLine('report.zip', 'Mac mini')).toBe("Couldn't read report.zip from Mac mini. Check the connection, then try again.");
  });
});

describe('saving the bytes a computer sent', () => {
  it('turns base64 back into the same bytes, as a named, typed file', async () => {
    const bytes = Uint8Array.from([0, 37, 80, 68, 70, 255, 128, 10]);
    expect(Array.from(base64ToBytes(bytesToBase64(bytes)))).toEqual(Array.from(bytes));
    const file = fileFromBase64(bytesToBase64(bytes), 'report.pdf', 'application/pdf');
    expect(file.name).toBe('report.pdf');
    expect(file.type).toBe('application/pdf');
    expect(Array.from(new Uint8Array(await file.arrayBuffer()))).toEqual(Array.from(bytes));
    expect(() => base64ToBytes('not base64!')).toThrow();
  });

  it('downloads through a temporary link, and revokes its URL afterwards', () => {
    vi.useFakeTimers();
    try {
      const link = { href: '', download: '', rel: '', style: { display: '' }, click: vi.fn(), remove: vi.fn() };
      const appendChild = vi.fn();
      const revokeObjectURL = vi.fn();
      vi.stubGlobal('document', { createElement: vi.fn(() => link), body: { appendChild } });
      vi.stubGlobal('URL', { createObjectURL: () => 'blob:pane/1', revokeObjectURL });
      downloadFile(new File(['x'], 'report.zip', { type: 'application/zip' }));
      expect(link.href).toBe('blob:pane/1');
      expect(link.download).toBe('report.zip');
      expect(appendChild).toHaveBeenCalledWith(link);
      expect(link.click).toHaveBeenCalledTimes(1);
      expect(link.remove).toHaveBeenCalledTimes(1);
      expect(revokeObjectURL).not.toHaveBeenCalled();
      vi.runAllTimers();
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:pane/1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers Share only where the browser says it can share the file', () => {
    vi.stubGlobal('navigator', {});
    expect(canShareFile('report.zip', 'application/zip')).toBe(false);
    vi.stubGlobal('navigator', { share: async () => undefined });
    expect(canShareFile('report.zip', 'application/zip')).toBe(false);
    const canShare = vi.fn((data: { files: File[] }) => data.files[0]?.type === 'application/pdf');
    vi.stubGlobal('navigator', { share: async () => undefined, canShare });
    expect(canShareFile('report.zip', 'application/zip')).toBe(false);
    expect(canShareFile('report.pdf', 'application/pdf')).toBe(true);
    vi.stubGlobal('navigator', { share: async () => undefined, canShare: () => { throw new TypeError('no'); } });
    expect(canShareFile('report.pdf', 'application/pdf')).toBe(false);
  });

  it('a closed share sheet is not a failure; a tap that went stale asks for another', async () => {
    const file = new File(['x'], 'report.pdf', { type: 'application/pdf' });
    const named = (name: string) => Object.assign(new Error(name), { name });
    const share = vi.fn(async (_data: { files: File[]; title: string }) => undefined);
    vi.stubGlobal('navigator', { share });
    expect(await shareFile(file)).toBe('shared');
    expect(share).toHaveBeenCalledWith({ files: [file], title: 'report.pdf' });
    vi.stubGlobal('navigator', { share: async () => { throw named('AbortError'); } });
    expect(await shareFile(file)).toBe('shared');
    vi.stubGlobal('navigator', { share: async () => { throw named('NotAllowedError'); } });
    expect(await shareFile(file)).toBe('tap-again');
    vi.stubGlobal('navigator', { share: async () => { throw named('DataError'); } });
    expect(await shareFile(file)).toBe('failed');
  });
});

describe('the PDF viewer\'s sizes', () => {
  const letter = { width: 612, height: 792 };

  it('fits a page to a phone\'s width, drawn at the screen\'s pixel ratio', () => {
    const size = pdfPageSize(letter, 336, 1, 3);
    expect(size.cssWidth).toBe(336);
    expect(size.cssHeight).toBe(435);
    expect(size.canvasWidth).toBe(1008);
    expect(size.canvasHeight).toBe(1305);
    expect(size.scale).toBeCloseTo(1008 / 612, 5);
  });

  it('zooms past the width, and never fits wider than reading size on a desktop', () => {
    expect(pdfPageSize(letter, 336, 2, 1).cssWidth).toBe(672);
    expect(pdfPageSize(letter, 2400, 1, 1).cssWidth).toBe(980);
  });

  it('holds a canvas under what a phone allows, however far it is zoomed', () => {
    const size = pdfPageSize(letter, 980, 4, 3);
    expect(size.cssWidth).toBe(3920);
    expect(size.canvasWidth * size.canvasHeight).toBeLessThanOrEqual(12_000_000);
    expect(size.canvasWidth / size.canvasHeight).toBeCloseTo(612 / 792, 2);
  });

  it('steps zoom up and down, stopping at either end', () => {
    expect(nextPdfZoom(1, 1)).toBe(1.25);
    expect(nextPdfZoom(1, -1)).toBe(0.75);
    expect(nextPdfZoom(4, 1)).toBe(4);
    expect(nextPdfZoom(0.5, -1)).toBe(0.5);
  });

  it('names the page a third of the way down the viewport, and the last page at the end', () => {
    const tops = [12, 460, 908];
    const view = (scrollTop: number) => ({ scrollTop, height: 600, scrollHeight: 1356 });
    expect(pdfPageAt(tops, view(0))).toBe(1);
    expect(pdfPageAt(tops, view(259))).toBe(1);
    expect(pdfPageAt(tops, view(260))).toBe(2);
    // The last page never reaches a third of the way up; the end of the column is the last page.
    expect(pdfPageAt(tops, view(700))).toBe(2);
    expect(pdfPageAt(tops, view(756))).toBe(3);
    // A file short enough to fit the viewport stays on page 1.
    expect(pdfPageAt([12, 460], { scrollTop: 0, height: 2000, scrollHeight: 2000 })).toBe(1);
    expect(pdfPageAt([], view(10))).toBe(1);
  });
});
