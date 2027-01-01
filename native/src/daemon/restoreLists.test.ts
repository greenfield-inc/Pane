import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, expect, it } from 'vitest';

import { readListsAgain } from './restoreLists';

const HOST = 'mbp';
const DROPPED = 1_000;
const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
const watching: (() => void)[] = [];
const settled = () => new Promise(resolve => { setTimeout(resolve, 0); });

/** A list some screen reads. Its reads are answered by hand, in any order. */
function list(channel: string, { onScreen = true, answeredAt }: { onScreen?: boolean; answeredAt?: number } = {}) {
  const queryKey = [HOST, channel];
  const answers: ((answer: string) => void)[] = [];
  if (answeredAt !== undefined) queryClient.setQueryData(queryKey, 'nothing', { updatedAt: answeredAt });
  const observer = new QueryObserver(queryClient, { queryKey, queryFn: () => new Promise<string>(resolve => { answers.push(resolve); }), meta: { onScreen } });
  watching.push(observer.subscribe(() => undefined));
  return { answers, data: () => queryClient.getQueryData(queryKey), marked: () => queryClient.getQueryState(queryKey)?.isInvalidated };
}

afterEach(() => {
  watching.splice(0).forEach(stop => stop());
  queryClient.clear();
});

it.each(['notify:remote-snapshot', 'permission:getPending', 'runpane:workspace:state', 'sessions:get-all-with-projects'])('reads %s once more when it answered after the drop but before the stream opened', async channel => {
  const waiting = list(channel, { answeredAt: DROPPED + 1 });
  const read = readListsAgain(queryClient, HOST, DROPPED);
  await settled();
  expect(waiting.answers).toHaveLength(1);
  waiting.answers[0]?.('a question');
  await read;
  expect(waiting.data()).toBe('a question');
});

it.each([undefined, DROPPED - 1])('does not go by a read of what waits that was sent before the stream opened (last answer: %s)', async answeredAt => {
  const waiting = list('notify:remote-snapshot', { answeredAt });
  if (answeredAt !== undefined) void queryClient.refetchQueries({ queryKey: [HOST] });
  await settled();
  expect(waiting.answers).toHaveLength(1);
  const read = readListsAgain(queryClient, HOST, DROPPED);
  await settled();
  expect(waiting.answers).toHaveLength(2);
  waiting.answers[1]?.('a question');
  waiting.answers[0]?.('nothing');
  await read;
  await settled();
  expect(waiting.data()).toBe('a question');
});

it('reads any other list only when its answer is from before the drop, and joins a read on its way', async () => {
  const answered = list('answered', { answeredAt: DROPPED + 1 });
  const missed = list('missed', { answeredAt: DROPPED - 1 });
  const onItsWay = list('on its way');
  await settled();
  void readListsAgain(queryClient, HOST, DROPPED);
  await settled();
  expect([answered, missed, onItsWay].map(each => each.answers.length)).toEqual([0, 1, 1]);
});

it('leaves the lists of a screen out of view marked, to be read once it is in view', async () => {
  const waiting = list('notify:remote-snapshot', { onScreen: false, answeredAt: DROPPED + 1 });
  const missed = list('missed', { onScreen: false, answeredAt: DROPPED - 1 });
  const answered = list('answered', { onScreen: false, answeredAt: DROPPED + 1 });
  await readListsAgain(queryClient, HOST, DROPPED);
  expect([waiting, missed, answered].map(each => each.answers.length)).toEqual([0, 0, 0]);
  expect([waiting, missed, answered].map(each => each.marked())).toEqual([true, true, false]);
});
