import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { syncBuiltinESMExports } from 'module';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyChatTabEvent, type ChatTabEvent, type ChatTabTranscript } from '../../../../shared/types/chatTab';
import { ChatTranscript } from './transcript';

/** Watches the spool's writes, which still reach the disk. */
function watchWrites() {
  const writes = vi.spyOn(fs, 'appendFileSync');
  syncBuiltinESMExports();
  return writes;
}
afterEach(() => { vi.restoreAllMocks(); syncBuiltinESMExports(); });

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
function spool(): string {
  const directory = mkdtempSync(path.join(tmpdir(), 'pane-chat-transcript-'));
  directories.push(directory);
  return path.join(directory, 'transcript.jsonl');
}

describe('chat tab transcript', () => {
  it('keeps intact records and recent messages readable after spool damage', () => {
    const file = spool();
    const transcript = new ChatTranscript('panel', 1, { spoolFile: file, windowMessages: 1 });
    for (const id of ['first', 'second', 'third', 'recent']) transcript.userMessage(id, [{ type: 'text', text: id }]);
    const data = readFileSync(file);
    data[0] = 0;
    writeFileSync(file, data.subarray(0, -5));
    expect(transcript.history(4, 4).map(message => message.id)).toEqual(['user:second', 'user:recent']);
    expect([...transcript.all()].map(message => message.id)).toEqual(['user:second', 'user:recent']);
    rmSync(file);
    expect(transcript.history(4, 4).map(message => message.id)).toEqual(['user:recent']);
  });

  it('keeps end cursors off the prompt and respects revoked forks in older history', () => {
    const transcript = new ChatTranscript('panel', 1, { spoolFile: spool(), windowMessages: 1 });
    transcript.userMessage('ask', [{ type: 'text', text: 'First' }]);
    transcript.accept({ sessionUpdate: 'agent_message_chunk', messageId: 'a', content: { type: 'text', text: 'Answer' } });
    transcript.accept({ sessionUpdate: 'cursor_update', cursorId: 'end', anchor: { type: 'agent_message', messageId: 'a', position: 'after' }, capabilities: { fork: {} } });
    expect(transcript.editPoint('user:ask')).toBeUndefined();
    transcript.endTurn();
    transcript.accept({ sessionUpdate: 'user_message_chunk', messageId: 'b', content: { type: 'text', text: 'Next' } });
    transcript.accept({ sessionUpdate: 'agent_message_chunk', messageId: 'c', content: { type: 'text', text: 'Done' } });
    transcript.accept({ sessionUpdate: 'cursor_update', cursorId: 'previous', anchor: { type: 'user_message', messageId: 'b', position: 'before' }, capabilities: { fork: {} } });
    expect(transcript.history(3, 1)[0].editable).toBe(true);
    expect(transcript.editPoint('b')?.cursorId).toBe('previous');
    transcript.accept({ sessionUpdate: 'cursor_update', cursorId: 'previous', capabilities: null });
    expect(transcript.editPoint('b')).toBeUndefined();
    expect(transcript.history(3, 1)[0].editable).toBeUndefined();
  });

  it('joins streamed chunks into one reply and gives viewers the same result from events', () => {
    const transcript = new ChatTranscript('panel', 1, { spoolFile: spool() });
    const viewer = transcript.snapshot(50);
    const events: ChatTabEvent[] = [];
    for (const text of ['Hel', 'lo ', 'there']) {
      const event = transcript.accept({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
      if (event) events.push(event);
    }
    expect(transcript.snapshot(50).messages).toEqual([{ id: expect.any(String), role: 'assistant', parts: [{ type: 'text', text: 'Hello there' }] }]);
    const applied = events.reduce((current, event) => applyChatTabEvent(current, event).transcript, viewer);
    expect(applied).toEqual(transcript.snapshot(50));
  });

  it('never gives an agent\'s message the ID of a divider row Pane draws (#1789 review F-8)', () => {
    const transcript = new ChatTranscript('panel', 1, { spoolFile: spool() });
    transcript.accept({ sessionUpdate: 'agent_message_chunk', messageId: 'divider:forged', content: { type: 'text', text: 'Hi' } });
    transcript.divider({ text: 'Switched', at: '2026-11-27T10:01:00.000Z', profile: 'lab/two' });
    const ids = transcript.snapshot(50).messages.map(message => message.id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toMatch(/^divider:/);
    expect(ids[1]).toMatch(/^divider:/);
  });

  it('sends only the changed fields of a tool step', () => {
    const transcript = new ChatTranscript('panel', 1, { spoolFile: spool() });
    transcript.accept({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run tests', kind: 'execute', status: 'in_progress', rawInput: { command: 'pnpm test' } });
    const viewer = transcript.snapshot(50);
    const update = transcript.accept({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' });
    expect(update?.change).toEqual({ type: 'tool', id: 'tool:t1', patch: { status: 'completed' } });
    expect(applyChatTabEvent(viewer, update!).transcript.messages[0].parts[0]).toEqual({ type: 'tool', id: 't1', title: 'Run tests', kind: 'execute', status: 'completed', input: { command: 'pnpm test' } });
  });

  it('shows the user\'s message once when the agent echoes it', () => {
    const transcript = new ChatTranscript('panel', 1, { spoolFile: spool() });
    transcript.userMessage('op-1', [{ type: 'text', text: 'Fix the bug' }]);
    expect(transcript.accept({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Fix the bug' } })).toBeUndefined();
    transcript.accept({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'On it.' } });
    expect(transcript.snapshot(50).messages.map(message => message.role)).toEqual(['user', 'assistant']);
  });

  it('keeps time order when an agent message continues after a step, as Claude\'s API messages do (D-193)', () => {
    const transcript = new ChatTranscript('panel', 1, { spoolFile: spool() });
    transcript.userMessage('op-1', [{ type: 'text', text: 'Go' }]);
    transcript.accept({ sessionUpdate: 'agent_message_chunk', messageId: 'msg_1', content: { type: 'text', text: 'Before ' } });
    transcript.accept({ sessionUpdate: 'agent_message_chunk', messageId: 'msg_1', content: { type: 'text', text: 'the step.' } });
    transcript.accept({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read', kind: 'read', status: 'completed' });
    transcript.accept({ sessionUpdate: 'agent_message_chunk', messageId: 'msg_1', content: { type: 'text', text: 'After ' } });
    const later = transcript.accept({ sessionUpdate: 'agent_message_chunk', messageId: 'msg_1', content: { type: 'text', text: 'the step.' } });
    expect(later?.index).toBe(3);
    expect(transcript.snapshot(50).messages.map(message => message.parts[0].type === 'text' ? message.parts[0].text : message.parts[0].type)).toEqual(['Go', 'Before the step.', 'tool', 'After the step.']);
  });

  it('gives a new prompt its own to-do list, so an update never rewrites one above it (D-193)', () => {
    const transcript = new ChatTranscript('panel', 1, { spoolFile: spool() });
    const plan = (content: string) => ({ sessionUpdate: 'plan' as const, entries: [{ content, status: 'pending' as const, priority: 'high' as const }] });
    transcript.accept({ sessionUpdate: 'user_message_chunk', messageId: 'u1', content: { type: 'text', text: 'Replayed' } });
    transcript.accept(plan('first'));
    transcript.accept(plan('first, updated'));
    transcript.userMessage('op-1', [{ type: 'text', text: 'Next' }]);
    transcript.accept(plan('second'));
    const rows = transcript.snapshot(50).messages.map(message => message.role === 'user' ? 'user' : JSON.stringify(message.parts[0]).match(/"content":"([^"]+)"/)?.[1]);
    expect(rows).toEqual(['user', 'first, updated', 'user', 'second']);
  });

  it('keeps an unknown update as a plain row', () => {
    const transcript = new ChatTranscript('panel', 1, { spoolFile: spool() });
    // An update this Pane version has never seen, as it arrives off the wire.
    transcript.accept(JSON.parse('{"sessionUpdate":"future_thing","detail":"x"}'));
    expect(transcript.snapshot(50).messages[0].parts[0]).toEqual({ type: 'content', content: { sessionUpdate: 'future_thing', detail: 'x' } });
  });

  it('never stops a long conversation, keeps a bounded window in memory and pages older messages from disk', () => {
    const transcript = new ChatTranscript('panel', 1, { spoolFile: spool(), windowMessages: 500, windowBytes: 64 * 1024 * 1024 });
    for (let index = 0; index < 6000; index++) {
      transcript.userMessage(`op-${index}`, [{ type: 'text', text: `question ${index}` }]);
      transcript.accept({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `answer ${index} ${'x'.repeat(200)}` } });
      transcript.endTurn();
    }
    expect(transcript.count()).toBe(12000);
    expect(transcript.resident()).toBeLessThanOrEqual(500);
    const latest = transcript.snapshot(100);
    expect(latest.start).toBe(11900);
    expect(latest.messages[0].parts[0]).toEqual({ type: 'text', text: 'question 5950' });
    const older = transcript.history(2, 4);
    expect(older.map(message => message.parts[0].type === 'text' ? message.parts[0].text.slice(0, 10) : '')).toEqual(['question 0', 'answer 0 x']);
    expect(transcript.history(11000, 2).map(message => message.role)).toEqual(['user', 'assistant']);
  });

  it('keeps a message in memory, with its index, when writing it to disk fails', () => {
    const file = spool();
    const transcript = new ChatTranscript('panel', 1, { spoolFile: file, windowMessages: 2, windowBytes: 64 * 1024 * 1024 });
    // A directory where the spool file should be: every write fails, as on a full or failing disk.
    mkdirSync(file, { recursive: true });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (let index = 0; index < 4; index++) transcript.userMessage(`op-${index}`, [{ type: 'text', text: `question ${index}` }]);
    warn.mockRestore();
    expect(transcript.count()).toBe(4);
    expect(transcript.history(4, 4).map(message => message.parts[0].type === 'text' ? message.parts[0].text : '')).toEqual(['question 0', 'question 1', 'question 2', 'question 3']);
    expect(transcript.userMessage('op-0', [{ type: 'text', text: ' again' }])[0]?.index).toBe(0);
  });

  it('cuts a partly written batch off the file and writes every message once the disk recovers', () => {
    const file = spool();
    const transcript = new ChatTranscript('panel', 1, { spoolFile: file, windowMessages: 2 });
    transcript.startReplay();
    const say = (id: string) => transcript.accept({ sessionUpdate: 'agent_message_chunk', messageId: id, content: { type: 'text', text: `é ${id}` } });
    for (let index = 0; index < 5; index++) say(`m${index}`);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    watchWrites().mockImplementationOnce((target, data) => {
      writeFileSync(target, String(data).slice(0, 20));
      throw new Error('ENOSPC');
    });
    transcript.replayed();
    warn.mockRestore();
    expect(readFileSync(file, 'utf8')).toBe('');
    expect(transcript.resident()).toBe(5);
    say('m5');
    expect(transcript.resident()).toBe(2);
    expect(readFileSync(file, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line).id)).toEqual(['m0', 'm1', 'm2', 'm3']);
    expect(transcript.history(6, 6).map(message => message.parts[0])).toEqual([0, 1, 2, 3, 4, 5].map(index => ({ type: 'text', text: `é m${index}` })));
    // No descriptor stays open: Windows refuses to delete a file that is.
    rmSync(file);
    expect(existsSync(file)).toBe(false);
  });

  describe.each([
    // Each reply counts 264 bytes: 100 characters at two bytes, plus 64 for the message.
    ['messages', { windowMessages: 2 }],
    ['bytes', { windowBytes: 600 }],
  ])('a read while history is still replaying, with a window of 2 by %s', (_unit, limits) => {
    const ids = ['m0', 'm1', 'm2', 'm3', 'm4'];
    it.each<[string, (transcript: ChatTranscript) => string[], string[]]>([
      ['snapshot', transcript => transcript.snapshot(5).messages.map(message => message.id), ['m3', 'm4']],
      ['history', transcript => transcript.history(5, 5).map(message => message.id), ids],
      ['all', transcript => [...transcript.all()].map(message => message.id), ids],
    ])('%s writes the backlog to disk and leaves only the window in memory', (_read, read, expected) => {
      const file = spool();
      const transcript = new ChatTranscript('panel', 1, { spoolFile: file, ...limits });
      transcript.startReplay();
      for (const id of ids) transcript.accept({ sessionUpdate: 'agent_message_chunk', messageId: id, content: { type: 'text', text: 'x'.repeat(100) } });
      expect(existsSync(file)).toBe(false);
      expect(read(transcript)).toEqual(expected);
      expect(transcript.resident()).toBe(2);
      expect(transcript.residentSize()).toBe(528);
      expect(readFileSync(file, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line).id)).toEqual(['m0', 'm1', 'm2']);
    });
  });

  it('writes replayed history in batches, stays bounded, and reads the same during and after the replay', () => {
    const transcript = new ChatTranscript('panel', 1, { spoolFile: spool(), windowMessages: 10 });
    transcript.startReplay();
    const writes = watchWrites();
    let most = 0;
    for (let index = 0; index < 1000; index++) {
      transcript.accept({ sessionUpdate: 'agent_message_chunk', messageId: `m${index}`, content: { type: 'text', text: `reply ${index}` } });
      most = Math.max(most, transcript.resident());
    }
    const ids = Array.from({ length: 1000 }, (_, index) => `m${index}`);
    expect(most).toBeLessThanOrEqual(300);
    // Whole batches of 256, with no write of a single message after each.
    expect(writes.mock.calls.map(([, data]) => String(data).trimEnd().split('\n').length)).toEqual([256, 256, 256]);
    expect(transcript.history(1000, 1000).map(message => message.id)).toEqual(ids);
    expect([...transcript.all()].map(message => message.id)).toEqual(ids);
    transcript.replayed();
    expect(transcript.resident()).toBe(10);
    expect(writes.mock.calls.length).toBeLessThan(10);
    expect(transcript.history(1000, 1000).map(message => message.id)).toEqual(ids);
  });

  it('counts live command output by what the step keeps of it', () => {
    const transcript = new ChatTranscript('panel', 1, { spoolFile: spool() });
    transcript.accept({ sessionUpdate: 'tool_call', toolCallId: 'x', title: 'pnpm test', kind: 'execute', status: 'in_progress' });
    const empty = transcript.residentSize();
    for (let index = 0; index < 100; index++) transcript.accept({ sessionUpdate: 'tool_call_update', toolCallId: 'x', _meta: { terminal_output_delta: 'x'.repeat(1000) } });
    // The step keeps the last 64 KiB characters, at two bytes each.
    expect(transcript.residentSize() - empty).toBe(131_072);
    transcript.accept({ sessionUpdate: 'tool_call_update', toolCallId: 'x', _meta: { terminal_output: 'done' } });
    expect(transcript.residentSize() - empty).toBe(8);
  });

  it('gives events that later updates and viewers never change', () => {
    const transcript = new ChatTranscript('panel', 1, { spoolFile: spool() });
    const viewer = transcript.snapshot(10);
    const created = transcript.accept({ sessionUpdate: 'tool_call', toolCallId: 'x', title: 'Read', status: 'pending', rawInput: { files: ['a'] } })!;
    const patched = transcript.accept({ sessionUpdate: 'tool_call_update', toolCallId: 'x', rawInput: { files: ['b'] }, status: 'completed' })!;
    const said = transcript.accept({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hel' } })!;
    transcript.accept({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'lo' } });
    const kept = structuredClone([created, patched, said]);
    [created, patched, said].reduce((current, event) => applyChatTabEvent(current, event).transcript, viewer);
    expect([created, patched, said]).toEqual(kept);
    expect(said.change).toMatchObject({ part: { text: 'Hel' } });
  });

  it('gives a viewer new objects for the changed message and part only', () => {
    const at = { panelId: 'panel', generation: 1 };
    const start: ChatTabTranscript = { ...at, revision: 0, start: 0, messages: [
      { id: 'user:1', role: 'user', parts: [{ type: 'text', text: 'Go' }] },
      { id: 'tool:x', role: 'assistant', parts: [{ type: 'tool', id: 'x', title: 'Run', status: 'in_progress', input: { command: 'ls' } }] },
      { id: 'a', role: 'assistant', parts: [{ type: 'thought', text: 'Hm' }, { type: 'text', text: 'Hel' }] },
    ] };
    const before = structuredClone(start);
    const text = applyChatTabEvent(start, { ...at, revision: 1, index: 2, change: { type: 'append', id: 'a', role: 'assistant', part: { type: 'text', text: 'lo' } } }).transcript;
    expect(text.messages[2].parts).toEqual([{ type: 'thought', text: 'Hm' }, { type: 'text', text: 'Hello' }]);
    expect(text.messages[2]).not.toBe(start.messages[2]);
    expect(text.messages[2].parts[0]).toBe(start.messages[2].parts[0]);
    expect(text.messages[0]).toBe(start.messages[0]);
    expect(text.messages[1]).toBe(start.messages[1]);
    const step = applyChatTabEvent(text, { ...at, revision: 2, index: 1, change: { type: 'tool', id: 'tool:x', patch: { terminalAppend: 'a.ts' } } }).transcript;
    expect(step.messages[1].parts[0]).toMatchObject({ terminal: 'a.ts', input: { command: 'ls' } });
    expect(step.messages[1].parts[0]).not.toBe(start.messages[1].parts[0]);
    expect(step.messages[2]).toBe(text.messages[2]);
    expect(start).toEqual(before);
  });

  it('replays the largest session seen (6,000 messages, 45 MB) inside a bounded memory window', () => {
    const transcript = new ChatTranscript('panel', 1, { spoolFile: spool() });
    const reply = 'y'.repeat(7_500);
    const started = Date.now();
    for (let index = 0; index < 3000; index++) {
      transcript.accept({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: `question ${index}` } });
      transcript.accept({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } });
    }
    expect(transcript.count()).toBe(6000);
    // Under the 64 MB per-tab budget (J16), counting text as UTF-16 in memory.
    expect(transcript.residentSize()).toBeLessThanOrEqual(24 * 1024 * 1024);
    expect(transcript.history(10, 2)).toHaveLength(2);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('streams command output as small appends into the step', () => {
    const transcript = new ChatTranscript('panel', 1, { spoolFile: spool() });
    transcript.accept({ sessionUpdate: 'tool_call', toolCallId: 'x', title: 'pnpm test', kind: 'execute', status: 'in_progress' });
    const viewer = transcript.snapshot(10);
    const first = transcript.accept({ sessionUpdate: 'tool_call_update', toolCallId: 'x', _meta: { terminal_output_delta: 'RUN v3\n' } });
    const second = transcript.accept({ sessionUpdate: 'tool_call_update', toolCallId: 'x', _meta: { terminal_output_delta: '✓ 6 tests\n' } });
    expect(second?.change).toEqual({ type: 'tool', id: 'tool:x', patch: { terminalAppend: '✓ 6 tests\n' } });
    const followed = [first!, second!].reduce((current, event) => applyChatTabEvent(current, event).transcript, viewer);
    expect(followed.messages[0].parts[0]).toMatchObject({ terminal: 'RUN v3\n✓ 6 tests\n' });
    expect(transcript.snapshot(10).messages[0].parts[0]).toMatchObject({ terminal: 'RUN v3\n✓ 6 tests\n' });
  });
});
