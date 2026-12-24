import { expect, it } from 'vitest';

import { clearChat } from './chatClear';

/** A chat whose steps note themselves in `did`, in the order they happen. */
function chat({ working = false, answer = true, connected = [true, true] }: { working?: boolean; answer?: boolean; connected?: boolean[] } = {}) {
  const did: string[] = [];
  const step = async <T,>(name: string, result: T) => { did.push(name); return result; };
  return {
    did,
    clearing: clearChat({
      whenConnected: async () => { did.push('connected'); if (!connected.shift()) throw new Error('Nothing was sent.'); },
      working: () => step('read', working),
      ask: () => step('ask', answer),
      clear: () => step('clear', undefined),
    }),
  };
}

it('clears an idle chat without asking, once the computer is connected', async () => {
  const { did, clearing } = chat();
  await clearing;
  expect(did).toEqual(['connected', 'read', 'clear']);
});

it('asks before it stops a turn, also one that began while the connection was away', async () => {
  const yes = chat({ working: true });
  await yes.clearing;
  expect(yes.did).toEqual(['connected', 'read', 'ask', 'connected', 'clear']);
  const no = chat({ working: true, answer: false });
  await no.clearing;
  expect(no.did).toEqual(['connected', 'read', 'ask']);
});

it('clears nothing when the connection does not come back, before or after the question', async () => {
  const before = chat({ connected: [false] });
  await expect(before.clearing).rejects.toThrow('Nothing was sent.');
  expect(before.did).toEqual(['connected']);
  const after = chat({ working: true, connected: [true, false] });
  await expect(after.clearing).rejects.toThrow('Nothing was sent.');
  expect(after.did).toEqual(['connected', 'read', 'ask', 'connected']);
});
