import { describe, expect, it } from 'vitest';
import {
  encodePaneDaemonFrame,
  PaneDaemonFrameDecoder,
} from './socketFraming';
import {
  isPaneDaemonEventFrame,
  isPaneDaemonFrame,
  isPaneDaemonRequestFrame,
  isPaneDaemonResponseFrame,
  type PaneDaemonEventFrame,
  type PaneDaemonRequestFrame,
  type PaneDaemonResponseFrame,
} from '../../../shared/types/daemon';
import { isDaemonOwnedChannel } from './daemonChannels';

describe('Pane daemon framing', () => {
  it('encodes frames as newline-delimited JSON', () => {
    const frame: PaneDaemonRequestFrame = {
      type: 'request',
      id: 42,
      channel: 'sessions:get-all',
      args: [],
    };

    expect(encodePaneDaemonFrame(frame)).toBe('{"type":"request","id":42,"channel":"sessions:get-all","args":[]}\n');
  });

  it('decodes frames split across multiple chunks', () => {
    const decoder = new PaneDaemonFrameDecoder();
    const frame: PaneDaemonEventFrame = {
      type: 'event',
      channel: 'session:created',
      args: [{ id: 'session-1' }],
    };

    const encoded = encodePaneDaemonFrame(frame);

    expect(decoder.push(encoded.slice(0, 12))).toEqual([]);
    expect(decoder.push(encoded.slice(12))).toEqual([frame]);
    expect(decoder.pendingBuffer()).toBe('');
  });

  it('preserves multibyte UTF-8 characters split across buffer chunks', () => {
    const decoder = new PaneDaemonFrameDecoder();
    const frame: PaneDaemonEventFrame = {
      type: 'event',
      channel: 'session:created',
      args: [{ id: 'session-1', label: 'Pane café 日本語' }],
    };

    const encodedBuffer = Buffer.from(encodePaneDaemonFrame(frame), 'utf8');
    const multibyteChar = Buffer.from('é', 'utf8');
    const splitIndex = encodedBuffer.indexOf(multibyteChar) + 1;
    expect(splitIndex).toBeGreaterThan(0);

    expect(decoder.push(encodedBuffer.subarray(0, splitIndex))).toEqual([]);
    expect(decoder.push(encodedBuffer.subarray(splitIndex))).toEqual([frame]);
    expect(decoder.pendingBuffer()).toBe('');
  });

  it('decodes multiple frames from a single chunk', () => {
    const decoder = new PaneDaemonFrameDecoder();
    const first: PaneDaemonRequestFrame = {
      type: 'request',
      id: 1,
      channel: 'projects:get-all',
      args: [],
    };
    const second: PaneDaemonResponseFrame = {
      type: 'response',
      id: 1,
      ok: true,
      result: [{ id: 7 }],
    };

    const frames = decoder.push(`${encodePaneDaemonFrame(first)}${encodePaneDaemonFrame(second)}`);

    expect(frames).toEqual([first, second]);
  });

  it('decodes many frames, blank lines and a partial last frame from one chunk', () => {
    const decoder = new PaneDaemonFrameDecoder();
    const event = (id: number) => `{"type":"event","channel":"session:created","args":[${id}]}`;

    const frames = decoder.push(`${event(1)}\n\n${event(2)}\r\n  \n${event(3)}\n${event(4).slice(0, 20)}`);

    expect(frames.map(frame => frame.type === 'event' && frame.args)).toEqual([[1], [2], [3]]);
    expect(decoder.pendingBuffer()).toBe('{"type":"event","cha');
    expect(decoder.push(`${event(4).slice(20)}\n`)).toEqual([{ type: 'event', channel: 'session:created', args: [4] }]);
  });

  it('consumes a bad frame and keeps the frames after it', () => {
    const decoder = new PaneDaemonFrameDecoder();
    const next = '{"type":"event","channel":"session:created","args":[2]}\n';

    expect(() => decoder.push(`{"type":"event","channel":"session:created","args":[1]}\n{"type":"nope"}\n${next}`))
      .toThrow('Failed to parse Pane daemon frame: frame does not match Pane daemon protocol');
    expect(decoder.pendingBuffer()).toBe(next);
  });

  it('rejects frames nested too deeply instead of overflowing the stack', () => {
    const args = `${'['.repeat(20_000)}${']'.repeat(20_000)}`;
    expect(() => new PaneDaemonFrameDecoder().push(`{"type":"event","channel":"session:created","args":${args}}\n`))
      .toThrow('Failed to parse Pane daemon frame: frame does not match Pane daemon protocol');
  });

  it('rejects invalid JSON frames', () => {
    const decoder = new PaneDaemonFrameDecoder();

    expect(() => decoder.push('{"type":"request"\n')).toThrow(/^Failed to parse Pane daemon frame: Expected .* in JSON at position 17/);
  });

  it('rejects frames that do not match the Pane daemon protocol', () => {
    const decoder = new PaneDaemonFrameDecoder();

    expect(() => decoder.push('{"type":"request","id":"bad","channel":"sessions:get-all","args":[]}\n')).toThrow(
      'Failed to parse Pane daemon frame: frame does not match Pane daemon protocol',
    );
  });

  it('rejects incomplete trailing frames when finishing the stream', () => {
    const decoder = new PaneDaemonFrameDecoder();
    decoder.push('{"type":"request","id":1');

    expect(() => decoder.finish()).toThrow('Incomplete Pane daemon frame at end of stream');
  });
});

describe('Pane daemon shared protocol helpers', () => {
  it('classifies daemon-owned channels conservatively', () => {
    expect(isDaemonOwnedChannel('sessions:get-all')).toBe(true);
    expect(isDaemonOwnedChannel('projects:create')).toBe(true);
    expect(isDaemonOwnedChannel('git:commit')).toBe(true);
    expect(isDaemonOwnedChannel('file:write')).toBe(true);
    expect(isDaemonOwnedChannel('file:showInFolder')).toBe(false);
    expect(isDaemonOwnedChannel('sessions:open-ide')).toBe(false);
    // Active-session hints also prioritize polling on remote daemons.
    expect(isDaemonOwnedChannel('sessions:set-active-session')).toBe(true);
    expect(isDaemonOwnedChannel('terminal:clipboard-paste-image')).toBe(false);
    expect(isDaemonOwnedChannel('openExternal')).toBe(false);
  });

  it('detects request frames', () => {
    const frame = {
      type: 'request',
      id: 1,
      channel: 'sessions:get-all',
      args: [],
    };

    expect(isPaneDaemonRequestFrame(frame)).toBe(true);
    expect(isPaneDaemonFrame(frame)).toBe(true);
  });

  it('detects response frames', () => {
    const successFrame = {
      type: 'response',
      id: 1,
      ok: true,
      result: { success: true },
    };
    const errorFrame = {
      type: 'response',
      id: 2,
      ok: false,
      error: { message: 'boom', code: 'ERR_TEST' },
    };

    expect(isPaneDaemonResponseFrame(successFrame)).toBe(true);
    expect(isPaneDaemonResponseFrame(errorFrame)).toBe(true);
    expect(isPaneDaemonFrame(successFrame)).toBe(true);
    expect(isPaneDaemonFrame(errorFrame)).toBe(true);
  });

  it('detects event frames', () => {
    const frame = {
      type: 'event',
      channel: 'panel:created',
      args: [{ id: 'panel-1' }],
    };

    expect(isPaneDaemonEventFrame(frame)).toBe(true);
    expect(isPaneDaemonFrame(frame)).toBe(true);
  });
});
