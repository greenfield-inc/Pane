import { expect, it } from 'vitest';

import { firstMessageWaiting, noteFirstMessage } from './firstMessage';

it('stands in for a new chat until the conversation has begun, then never again', () => {
  noteFirstMessage('p', 'Fix the header');
  expect(firstMessageWaiting('other', { rows: 0, queued: 0 })).toBeUndefined();
  expect(firstMessageWaiting('p', { rows: 0, queued: 0 })).toBe('Fix the header');
  expect(firstMessageWaiting('p', { rows: 1, queued: 0 })).toBeUndefined();
  // A cleared chat is empty again: the message doesn't come back.
  expect(firstMessageWaiting('p', { rows: 0, queued: 0 })).toBeUndefined();
});

it('gives way to the chat\'s own queue', () => {
  noteFirstMessage('q', 'Match this');
  expect(firstMessageWaiting('q', { rows: 0, queued: 1 })).toBeUndefined();
});
