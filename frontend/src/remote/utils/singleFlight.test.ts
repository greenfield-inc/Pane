import { expect, it, vi } from 'vitest';
import { singleFlight } from './singleFlight';

/** A read that ends when told to, answering which run it was. */
function heldRead() {
  const ends: Array<{ resolve: (answer: string) => void; reject: (error: Error) => void }> = [];
  const read = vi.fn((_host: { name: string }) => new Promise<string>((resolve, reject) => { ends.push({ resolve, reject }); }));
  return { ends, read, share: singleFlight(read) };
}
const settle = () => new Promise(resolve => setTimeout(resolve));

it('runs once more, and only once, for any number of calls made during a run', async () => {
  const { ends, read, share } = heldRead();
  const host = { name: 'pc' };
  const first = share(host);
  const during = [share(host), share(host), share(host)];
  expect(read).toHaveBeenCalledOnce();

  ends[0].resolve('old');
  expect(await first).toBe('old');
  await settle();
  expect(read).toHaveBeenCalledTimes(2);
  ends[1].resolve('new');
  // A call during a run may be about a change that run missed, so it gets the next answer.
  expect(await Promise.all(during)).toEqual(['new', 'new', 'new']);
  await settle();
  expect(read).toHaveBeenCalledTimes(2);
});

it('runs again for a call made during the second run, and starts at once when nothing runs', async () => {
  const { ends, read, share } = heldRead();
  const host = { name: 'pc' };
  void share(host);
  void share(host);
  ends[0].resolve('1');
  await settle();
  const third = share(host);
  ends[1].resolve('2');
  await settle();
  expect(read).toHaveBeenCalledTimes(3);
  ends[2].resolve('3');
  expect(await third).toBe('3');
  await settle();
  void share(host);
  expect(read).toHaveBeenCalledTimes(4);
});

it('still makes the next run when one fails', async () => {
  const { ends, read, share } = heldRead();
  const host = { name: 'pc' };
  const first = share(host);
  const next = share(host);
  ends[0].reject(new Error('dropped'));
  await expect(first).rejects.toThrow('dropped');
  await settle();
  ends[1].resolve('back');
  expect(await next).toBe('back');
  expect(read).toHaveBeenCalledTimes(2);
});

it('keeps two computers apart', () => {
  const { read, share } = heldRead();
  void share({ name: 'one' });
  void share({ name: 'two' });
  expect(read).toHaveBeenCalledTimes(2);
});
