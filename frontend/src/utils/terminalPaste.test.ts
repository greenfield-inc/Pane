// @vitest-environment happy-dom
import { pasteTextIntoTerminalPanel } from '../hooks/useHostUploads';
import { describe, expect, it, vi } from 'vitest';
import {
  PASTE_FAILED_MESSAGE,
  bindTerminalPaste,
  clipboardContentFromEvent,
  pasteFromApp,
  pasteIntoTerminal,
  pasteTextIntoTerminal,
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
    isBracketedPaste: () => false,
    isReadOnly: () => false,
    isLive: () => true,
    notify: vi.fn(),
    ...overrides,
  } satisfies TerminalPasteTarget;
}

const image = new File(['png'], 'image.png', { type: 'image/png' });

it('releases uploads and DOM input when unmounted before the first paint', () => {
  const element = document.createElement('div');
  const mount = new AbortController();
  const to = target();
  bindTerminalPaste(element, 'early', to, mount.signal);
  expect(pasteTextIntoTerminalPanel('early', 'before')).toBe(true);
  expect(element.dispatchEvent(new Event('dragover', { cancelable: true }))).toBe(false);
  mount.abort();
  expect(pasteTextIntoTerminalPanel('early', 'after')).toBe(false);
  for (const type of ['paste', 'dragover', 'drop']) {
    expect(element.dispatchEvent(new Event(type, { cancelable: true }))).toBe(true);
  }
  expect(to.pasteFiles).not.toHaveBeenCalled();
});

describe('pasteIntoTerminal', () => {
  it('copies a clipboard image to the terminal\'s machine instead of pasting its "[Image]" text', async () => {
    const to = target();
    await pasteIntoTerminal({ image, text: '[Image]' }, to);
    expect(to.pasteFiles).toHaveBeenCalledWith([image]);
    expect(to.paste).not.toHaveBeenCalled();
    expect(to.saveClipboardImage).not.toHaveBeenCalled();
  });

  it('asks the main process for an image even when there is text, and pastes its path when modes are ready', async () => {
    let ready!: () => void;
    const to = target({ saveClipboardImage: vi.fn(async () => '/tmp/pane/shot.png'), whenModesReady: send => { ready = send; } });
    await pasteIntoTerminal({ image: null, text: '[Image]' }, to);
    expect(to.paste).not.toHaveBeenCalled();
    ready();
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

  // #1222, from #1825: an agent that asked for bracketed paste gets a real paste.
  it('uses xterm\'s paste for multi-line text when the agent asked for bracketed paste, full-screen or not', async () => {
    const bracketed = target({ isCliPanel: () => true, isBracketedPaste: () => true });
    await pasteIntoTerminal({ image: null, text: 'one\ntwo' }, bracketed);
    expect(bracketed.paste).toHaveBeenCalledWith('one\ntwo');
    expect(bracketed.sendInput).not.toHaveBeenCalled();
  });

  it('takes the same steps for text-only pastes (the controller, scrollback pulled in with @)', () => {
    const plainAgent = target({ isCliPanel: () => true });
    pasteTextIntoTerminal('one\ntwo', plainAgent);
    expect(plainAgent.sendInput).toHaveBeenCalledWith('one\x1b\rtwo');
    const bracketed = target({ isCliPanel: () => true, isBracketedPaste: () => true });
    pasteTextIntoTerminal('one\ntwo', bracketed);
    expect(bracketed.paste).toHaveBeenCalledWith('one\ntwo');
    const shell = target();
    pasteTextIntoTerminal('one\ntwo', shell);
    expect(shell.paste).toHaveBeenCalledWith('one\ntwo');
  });

  // An uploaded file's path arrives as "<path>\n" and takes these steps too (#1928 re-check, nit 1).
  it('an uploaded file\'s path does not submit an agent\'s prompt: its line break is a new line there', () => {
    const plainAgent = target({ isCliPanel: () => true });
    pasteTextIntoTerminal('/host/files/shot.png\n', plainAgent);
    expect(plainAgent.sendInput).toHaveBeenCalledWith('/host/files/shot.png\x1b\r');
    const bracketedAgent = target({ isCliPanel: () => true, isBracketedPaste: () => true });
    pasteTextIntoTerminal('/host/files/shot.png\n', bracketedAgent);
    expect(bracketedAgent.paste).toHaveBeenCalledWith('/host/files/shot.png\n');
    const shell = target();
    pasteTextIntoTerminal('/host/files/shot.png\n', shell);
    expect(shell.paste).toHaveBeenCalledWith('/host/files/shot.png\n');
  });

  it('pastes remote-mode text the same way', async () => {
    const remoteAgent = target({ isRemoteMode: () => true, isCliPanel: () => true });
    await pasteIntoTerminal({ image: null, text: 'one\ntwo' }, remoteAgent);
    expect(remoteAgent.sendInput).toHaveBeenCalledWith('one\x1b\rtwo');
    const remoteBracketed = target({ isRemoteMode: () => true, isCliPanel: () => true, isBracketedPaste: () => true });
    await pasteIntoTerminal({ image: null, text: 'one\ntwo' }, remoteBracketed);
    expect(remoteBracketed.paste).toHaveBeenCalledWith('one\ntwo');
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

describe('pasteFromApp (the paste key)', () => {
  it('asks the app to paste into the focused terminal, as Paste in the menus does', async () => {
    const requestPaste = vi.fn(async () => {});
    const onFailure = vi.fn();
    expect(pasteFromApp(requestPaste, onFailure)).toBe(true);
    expect(requestPaste).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('tells the person when the paste could not start, instead of doing nothing', async () => {
    const onFailure = vi.fn();
    expect(pasteFromApp(async () => { throw new Error('window gone'); }, onFailure)).toBe(true);
    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledWith(PASTE_FAILED_MESSAGE));
  });

  it('leaves the key to the browser where there is no app (the remote web terminal)', () => {
    const onFailure = vi.fn();
    expect(pasteFromApp(undefined, onFailure)).toBe(false);
    expect(onFailure).not.toHaveBeenCalled();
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
