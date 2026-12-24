import { expect, it } from 'vitest';

import { clearChat, clearQuestion } from './chatClear';

/** A chat whose steps note themselves in `did`, in the order they happen. */
function chat({ question, answer = true, connected = [true, true] }: { question?: string; answer?: boolean; connected?: boolean[] } = {}) {
  const did: string[] = [];
  const step = async <T,>(name: string, result: T) => { did.push(name); return result; };
  return {
    did,
    clearing: clearChat({
      whenConnected: async () => { did.push('connected'); if (!connected.shift()) throw new Error('Nothing was sent.'); },
      question: () => step('read', question),
      ask: asked => step(`ask: ${asked}`, answer),
      clear: () => step('clear', undefined),
    }),
  };
}

it('clears a chat with nothing running without asking, once the computer is connected', async () => {
  const { did, clearing } = chat();
  await clearing;
  expect(did).toEqual(['connected', 'read', 'clear']);
});

it('asks before it stops anything, also what began while the connection was away', async () => {
  const yes = chat({ question: 'Stop it?' });
  await yes.clearing;
  expect(yes.did).toEqual(['connected', 'read', 'ask: Stop it?', 'connected', 'clear']);
  const no = chat({ question: 'Stop it?', answer: false });
  await no.clearing;
  expect(no.did).toEqual(['connected', 'read', 'ask: Stop it?']);
});

it('clears nothing when the connection does not come back, before or after the question', async () => {
  const before = chat({ connected: [false] });
  await expect(before.clearing).rejects.toThrow('Nothing was sent.');
  expect(before.did).toEqual(['connected']);
  const after = chat({ question: 'Stop it?', connected: [true, false] });
  await expect(after.clearing).rejects.toThrow('Nothing was sent.');
  expect(after.did).toEqual(['connected', 'read', 'ask: Stop it?', 'connected']);
});

it('says what a clear would stop: the turn, the background tasks, or both', () => {
  const tasks = (count: number) => Array.from({ length: count }, (_, at) => ({ id: `t${at}`, kind: 'bash', startedAt: '2026-01-01T00:00:00Z' }));
  expect(clearQuestion(undefined, 'Claude')).toBeUndefined();
  expect(clearQuestion({ status: 'idle' }, 'Claude')).toBeUndefined();
  expect(clearQuestion({ status: 'idle', tasks: [] }, 'Claude')).toBeUndefined();
  expect(clearQuestion({ status: 'idle', tasks: tasks(1) }, 'Claude')).toBe('1 background task will stop. Clearing starts a fresh conversation.');
  expect(clearQuestion({ status: 'idle', tasks: tasks(2) }, 'Claude')).toBe('2 background tasks will stop. Clearing starts a fresh conversation.');
  expect(clearQuestion({ status: 'working' }, 'Claude')).toBe('Claude is working. Clearing stops this turn and starts a fresh conversation.');
  expect(clearQuestion({ status: 'blocked', tasks: tasks(2) }, 'Claude')).toBe('Claude is working. Clearing stops this turn and 2 background tasks, and starts a fresh conversation.');
});
