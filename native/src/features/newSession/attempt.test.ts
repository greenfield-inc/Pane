import { expect, it } from 'vitest';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';

import { withAttempt } from './attempt';

const lost = () => Promise.reject(new RemoteUnconfirmedResultError('may exist'));
const idOf = async (draft: object, target: string, end: () => Promise<unknown>) => {
  let id = '';
  await withAttempt(draft, target, attempt => { id = attempt.id; return end(); }).catch(() => undefined);
  return id;
};

it('sends an unconfirmed create again under the same id, until the computer answers', async () => {
  const draft = { text: 'hello' };
  const first = await idOf(draft, 'mac', lost);
  expect(await idOf(draft, 'mac', lost)).toBe(first);
  expect(await idOf(draft, 'mac', () => Promise.resolve())).toBe(first);
  expect(await idOf(draft, 'mac', () => Promise.resolve())).not.toBe(first);
});

it('starts anew after a refusal, an edit, or on another computer', async () => {
  const draft = { text: 'hello' };
  const refused = await idOf(draft, 'mac', () => Promise.reject(new Error('refused')));
  const first = await idOf(draft, 'mac', lost);
  expect(first).not.toBe(refused);
  expect(await idOf({ ...draft }, 'mac', lost)).not.toBe(first);
  expect(await idOf(draft, 'mini', lost)).not.toBe(first);
  expect(await idOf(draft, 'mac', lost)).toBe(first);
});
