import { describe, expect, it, vi } from 'vitest';
import {
  canReadClipboard,
  clipboardContentFromEvent,
  pasteIntoTerminal,
  readClipboardContent,
  type TerminalPasteTarget,
} from './terminalPaste';

function target(overrides: Partial<TerminalPasteTarget> = {}) {
  return {
    paste: vi.fn(),
    sendInput: vi.fn(),
    pasteFiles: vi.fn(),
    saveClipboardImage: vi.fn(async (): Promise<string | null> => null),
    isRemoteMode: () => false,
    isCliPanel: () => false,
    isTuiActive: () => false,
    isReadOnly: () => false,
    isLive: () => true,
    notify: vi.fn(),
    ...overrides,
  } satisfies TerminalPasteTarget;
}

const image = new File(['png'], 'image.png', { type: 'image/png' });

describe('pasteIntoTerminal', () => {
  it('copies a clipboard image to the terminal\'s machine instead of pasting its "[Image]" text', async () => {
    const to = target();
    await pasteIntoTerminal({ image, text: '[Image]' }, to);
    expect(to.pasteFiles).toHaveBeenCalledWith([image]);
    expect(to.paste).not.toHaveBeenCalled();
    expect(to.saveClipboardImage).not.toHaveBeenCalled();
  });

  it('asks the main process for an image even when there is text, and pastes its path', async () => {
    const to = target({ saveClipboardImage: vi.fn(async () => '/tmp/pane/shot.png') });
    await pasteIntoTerminal({ image: null, text: '[Image]' }, to);
    expect(to.paste).toHaveBeenCalledWith('/tmp/pane/shot.png\n');
  });

  it('pastes text through xterm, which brackets it when the program asked', async () => {
    const to = target();
    await pasteIntoTerminal({ image: null, text: 'one\ntwo' }, to);
    expect(to.paste).toHaveBeenCalledWith('one\ntwo');
    expect(to.sendInput).not.toHaveBeenCalled();
  });

  it('types multi-line text into an agent\'s prompt as lines joined by Alt+Enter', async () => {
    const to = target({ isCliPanel: () => true });
    await pasteIntoTerminal({ image: null, text: 'one\r\ntwo' }, to);
    expect(to.sendInput).toHaveBeenCalledWith('one\x1b\rtwo');
    expect(to.paste).not.toHaveBeenCalled();
  });

  it('uses xterm\'s paste for one line in an agent, and for any text in a full-screen agent', async () => {
    const oneLine = target({ isCliPanel: () => true });
    await pasteIntoTerminal({ image: null, text: 'one' }, oneLine);
    expect(oneLine.paste).toHaveBeenCalledWith('one');
    const fullScreen = target({ isCliPanel: () => true, isTuiActive: () => true });
    await pasteIntoTerminal({ image: null, text: 'one\ntwo' }, fullScreen);
    expect(fullScreen.paste).toHaveBeenCalledWith('one\ntwo');
  });

  it('still pastes the text when the image check fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const to = target({ saveClipboardImage: vi.fn(async () => { throw new Error('no clipboard'); }) });
    await pasteIntoTerminal({ image: null, text: 'text' }, to);
    expect(to.paste).toHaveBeenCalledWith('text');
    error.mockRestore();
  });

  it('pastes nothing from an empty clipboard', async () => {
    const to = target();
    await pasteIntoTerminal({ image: null, text: '' }, to);
    expect(to.paste).not.toHaveBeenCalled();
    expect(to.sendInput).not.toHaveBeenCalled();
  });

  it('on a remote Pane, pastes this computer\'s text and says an image cannot be pasted', async () => {
    const text = target({ isRemoteMode: () => true });
    await pasteIntoTerminal({ image: null, text: 'hello' }, text);
    expect(text.paste).toHaveBeenCalledWith('hello');
    expect(text.saveClipboardImage).not.toHaveBeenCalled();
    const placeholder = target({ isRemoteMode: () => true });
    await pasteIntoTerminal({ image: null, text: '[Image]' }, placeholder);
    expect(placeholder.paste).not.toHaveBeenCalled();
    expect(placeholder.notify).toHaveBeenCalledTimes(1);
  });

  it('pastes nothing into a read-only host or a terminal that is gone', async () => {
    const readOnly = target({ isReadOnly: () => true });
    await pasteIntoTerminal({ image, text: 'text' }, readOnly);
    expect(readOnly.pasteFiles).not.toHaveBeenCalled();
    let live = true;
    const gone = target({
      isLive: () => live,
      saveClipboardImage: vi.fn(async () => { live = false; return '/tmp/shot.png'; }),
    });
    await pasteIntoTerminal({ image: null, text: 'text' }, gone);
    expect(gone.paste).not.toHaveBeenCalled();
  });
});

function clipboardItem(types: Record<string, Blob>) {
  return {
    types: Object.keys(types),
    getType: async (type: string) => types[type],
  };
}

describe('readClipboardContent', () => {
  it('reads an image and the text beside it', async () => {
    const content = await readClipboardContent({
      read: async () => [clipboardItem({
        'image/png': new Blob(['png'], { type: 'image/png' }),
        'text/plain': new Blob(['[Image]'], { type: 'text/plain' }),
      })],
    });
    expect(content.image?.type).toBe('image/png');
    expect(content.image?.name).toBe('image.png');
    expect(content.text).toBe('[Image]');
  });

  it('reads plain text', async () => {
    const content = await readClipboardContent({
      read: async () => [clipboardItem({ 'text/plain': new Blob(['hello'], { type: 'text/plain' }) })],
    });
    expect(content).toEqual({ image: null, text: 'hello' });
  });

  it('falls back to readText when read() is refused or missing', async () => {
    expect(await readClipboardContent({
      read: async () => { throw new DOMException('denied', 'NotAllowedError'); },
      readText: async () => 'fallback',
    })).toEqual({ image: null, text: 'fallback' });
    expect(await readClipboardContent({ readText: async () => 'only text' })).toEqual({ image: null, text: 'only text' });
  });

  it('treats a clipboard it cannot read as empty', async () => {
    expect(await readClipboardContent({
      read: async () => { throw new Error('empty'); },
      readText: async () => { throw new Error('denied'); },
    })).toEqual({ image: null, text: '' });
    expect(await readClipboardContent(undefined)).toEqual({ image: null, text: '' });
  });

  it('knows whether the clipboard can be read here', () => {
    expect(canReadClipboard({ readText: async () => '' })).toBe(true);
    expect(canReadClipboard({})).toBe(false);
  });
});

describe('clipboardContentFromEvent', () => {
  it('takes the image and text out of a paste event', () => {
    expect(clipboardContentFromEvent({
      clipboardData: {
        getData: (type: string) => (type === 'text' ? '[Image]' : ''),
        items: [{ type: 'text/plain', getAsFile: () => null }, { type: 'image/png', getAsFile: () => image }],
      },
    })).toEqual({ image, text: '[Image]' });
  });

  it('is empty for an event with no clipboard data', () => {
    expect(clipboardContentFromEvent({ clipboardData: null })).toEqual({ image: null, text: '' });
  });
});
