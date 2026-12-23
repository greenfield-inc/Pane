import { describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../../../shared/validation/boundaryDecoder';
import { attachTerminalPaste, cancelPanelUploads, flushTerminalPaste, pasteTextIntoTerminalPanel, uploadToTerminal } from './useHostUploads';

/**
 * A host that takes chunks and holds each commit until the test lets it land,
 * as a slow upload does; it records the channels called.
 */
function heldHost() {
  const calls: string[] = [];
  const held: Array<() => void> = [];
  const received = new Map<string, number>();
  const invoke = async (channel: string, args: JsonValue[]): Promise<JsonValue | undefined> => {
    calls.push(channel);
    // SAFETY: upload-start sends an UploadStart object; every other upload channel starts with the upload id.
    const uploadId = String(channel === 'terminal:upload-start' ? (args[0] as { uploadId: string }).uploadId : args[0]);
    if (channel === 'terminal:upload-start') return { receivedBytes: received.get(uploadId) ?? 0 };
    if (channel === 'terminal:upload-chunk') {
      received.set(uploadId, (received.get(uploadId) ?? 0) + atob(String(args[2])).length);
      return { receivedBytes: received.get(uploadId) ?? 0 };
    }
    if (channel === 'terminal:upload-commit') {
      await new Promise<void>(resolve => held.push(resolve));
      return { filePath: `/host/files/${uploadId}` };
    }
    return undefined;
  };
  return { invoke, calls, held };
}

const file = (name: string) => new File(['bytes'], name);

describe('terminal uploads', () => {
  it('keeps copying while another Pane is shown, and pastes the path when the terminal is back', async () => {
    const host = heldHost();
    const pasted: string[] = [];
    const detach = attachTerminalPaste('panel-a', text => pasted.push(text));
    const running = uploadToTerminal('panel-a', [file('movie.mov')], { invoke: host.invoke, sessionId: 's1' });
    await vi.waitFor(() => expect(host.held).toHaveLength(1));

    // Switching Panes unmounts the terminal; the copy lands meanwhile.
    detach();
    host.held[0]?.();
    await running;
    expect(pasted).toEqual([]);

    attachTerminalPaste('panel-a', text => pasted.push(text));
    expect(pasted).toEqual([expect.stringMatching(/^\/host\/files\/desktop-\w+\n$/)]);
  });

  // #1928 review S4: a snippet's text takes the terminal's own paste steps.
  it('pastes text into the terminal of the panel that takes input, and says when none does', () => {
    const tab: string[] = [];
    const tile: string[] = [];
    let tileTyping = false;
    expect(pasteTextIntoTerminalPanel('panel-snippet', 'one\ntwo')).toBe(false);

    const detachTab = attachTerminalPaste('panel-snippet', text => tab.push(text));
    const detachTile = attachTerminalPaste('panel-snippet', text => tile.push(text), () => tileTyping);
    expect(pasteTextIntoTerminalPanel('panel-snippet', 'one\ntwo')).toBe(true);
    expect(tab).toEqual(['one\ntwo']);

    tileTyping = true;
    expect(pasteTextIntoTerminalPanel('panel-snippet', 'three')).toBe(true);
    expect(tile).toEqual(['three']);

    detachTab();
    detachTile();
    expect(pasteTextIntoTerminalPanel('panel-snippet', 'four')).toBe(false);
    expect([tab, tile]).toEqual([['one\ntwo'], ['three']]);
  });

  it('stops the copies when the panel is closed, and sends no file after it', async () => {
    const host = heldHost();
    const pasted: string[] = [];
    attachTerminalPaste('panel-b', text => pasted.push(text));
    const running = uploadToTerminal('panel-b', [file('one.bin'), file('two.bin')], { invoke: host.invoke, sessionId: 's1' });
    await vi.waitFor(() => expect(host.held).toHaveLength(1));

    cancelPanelUploads('panel-b');
    host.held[0]?.();
    await running;

    expect(host.calls.filter(channel => channel === 'terminal:upload-start')).toHaveLength(1);
    expect(pasted).toEqual([]);
  });

  // #1926 review M1: a Mission Control tile drops input unless it is typed into.
  it('keeps a finished path for the tab when a Mission Control tile that is not typed into is mounted', async () => {
    const host = heldHost();
    const tab: string[] = [];
    const tile: string[] = [];
    const detachTab = attachTerminalPaste('panel-c', text => tab.push(text));
    const running = uploadToTerminal('panel-c', [file('shot.png')], { invoke: host.invoke, sessionId: 's1' });
    await vi.waitFor(() => expect(host.held).toHaveLength(1));

    // Mission Control opens over the tab before the copy lands: its tile is the newer terminal.
    attachTerminalPaste('panel-c', text => tile.push(text), () => false);
    host.held[0]?.();
    await running;
    expect(tile).toEqual([]);
    expect(tab).toEqual([expect.stringMatching(/^\/host\/files\//)]);
    detachTab();
  });

  it('holds a path while only a preview tile is mounted, and pastes it once a terminal takes input', async () => {
    const host = heldHost();
    const tile: string[] = [];
    let typing = false;
    const running = uploadToTerminal('panel-d', [file('shot.png')], { invoke: host.invoke, sessionId: 's1' });
    await vi.waitFor(() => expect(host.held).toHaveLength(1));
    host.held[0]?.();
    await running;

    // No terminal was mounted: the path waits. A preview tile must not drain it.
    const detachTile = attachTerminalPaste('panel-d', text => tile.push(text), () => typing);
    expect(tile).toEqual([]);

    // The person starts typing in the tile: now it takes the path.
    typing = true;
    flushTerminalPaste('panel-d');
    expect(tile).toEqual([expect.stringMatching(/^\/host\/files\//)]);
    // And it is pasted once only.
    flushTerminalPaste('panel-d');
    expect(tile).toHaveLength(1);
    detachTile();
  });
});
