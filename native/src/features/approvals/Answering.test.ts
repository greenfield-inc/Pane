import { expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { miniReact } from '@/testing/miniReact';

vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);
vi.mock('@/features/hosts/useConnectionPresence', () => ({ useConnectionPresence: () => ({ live: true }) }));

const { useRetitled } = await import('./Answering');

it('ends the typing when the open question being answered is reworded, not when another is opened', () => {
  const box = miniReact.create();
  let ended = 0;
  const show = (item?: NotifyItem) => miniReact.render(box, () => useRetitled(item, () => { ended += 1; }));
  const ask: NotifyItem = { id: 'q-1', ui: 'ask', title: 'Run it on staging?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' } };
  show();
  show(ask);
  show({ ...ask, context: 'CI is green.' });
  show({ ...ask, id: 'q-2', title: 'Ship it?' });
  show(ask);
  expect(ended).toBe(0);
  show({ ...ask, title: 'Run it on production?' });
  expect(ended).toBe(1);
});
