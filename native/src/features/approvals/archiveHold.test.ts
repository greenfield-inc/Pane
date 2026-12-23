import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useToastStore } from '@/ui/toast';

import { archivedLine, createArchiveHold, dismissWithUndo, notArchivedLine, withoutHeld } from './archiveHold';

const deploy = { key: 'mac:question:q1', id: 'q1', title: 'Deploy to staging?' };
const rename = { key: 'mac:question:q2', id: 'q2', title: 'Rename the table?' };

describe('createArchiveHold', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('hides a swiped row for five seconds, then closes it', () => {
    const close = vi.fn(() => new Promise(() => {}));
    const hold = createArchiveHold(close);
    hold.archive(deploy);
    expect(hold.snapshot().hidden.has(deploy.key)).toBe(true);
    vi.advanceTimersByTime(4_999);
    expect(close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(close).toHaveBeenCalledWith('q1', undefined);
    // Still hidden while the close is in flight.
    expect(hold.snapshot().held).toEqual([]);
    expect(hold.snapshot().hidden.has(deploy.key)).toBe(true);
  });

  it('sends nothing after Undo and shows the rows again', () => {
    const close = vi.fn(() => Promise.resolve());
    const hold = createArchiveHold(close);
    hold.archive(deploy);
    hold.archive(rename);
    hold.undo();
    vi.advanceTimersByTime(10_000);
    expect(close).not.toHaveBeenCalled();
    expect(hold.snapshot().hidden.size).toBe(0);
  });

  it('restarts the timer on a second archive and closes both together', () => {
    const close = vi.fn(() => Promise.resolve());
    const hold = createArchiveHold(close);
    hold.archive(deploy);
    vi.advanceTimersByTime(3_000);
    hold.archive(rename);
    vi.advanceTimersByTime(3_000);
    expect(close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    expect(close.mock.calls).toEqual([['q1', undefined], ['q2', undefined]]);
  });

  it('shows the row again with why its close failed, until the person dismisses it', async () => {
    const hold = createArchiveHold(() => Promise.reject(new Error('studio-mac is offline.')));
    hold.archive(deploy);
    hold.archive(rename);
    hold.flush();
    await vi.runAllTimersAsync();
    expect(hold.snapshot().hidden.has(deploy.key)).toBe(false);
    expect(hold.snapshot().failed.get(deploy.key)).toBe('studio-mac is offline.');
    hold.dismiss(deploy.key);
    expect([...hold.snapshot().failed.keys()]).toEqual([rename.key]);
  });
});

describe('notArchivedLine', () => {
  it('says why a close was refused, on Home and on History alike', () => {
    expect(notArchivedLine('The computer is offline.')).toBe('Not archived: The computer is offline.');
    expect(notArchivedLine('')).toBe('Not archived.');
  });
});

describe('archivedLine', () => {
  it('names one approval and counts several', () => {
    expect(archivedLine([deploy])).toBe('Archived Deploy to staging?');
    expect(archivedLine([deploy, rename])).toBe('Archived 2 approvals');
  });
});

describe('dismissWithUndo', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useToastStore.setState({ queue: [] });
  });
  afterEach(() => vi.useRealTimers());
  const toast = () => useToastStore.getState().queue[0];

  it('says what was dismissed, with Undo, and closes it five seconds later', () => {
    const close = vi.fn(() => Promise.resolve());
    const hold = createArchiveHold(close);
    dismissWithUndo(hold, 'mac', deploy);
    expect(toast()).toMatchObject({ message: 'Dismissed Deploy to staging?', duration: 5_000, action: { label: 'Undo' } });
    expect(hold.snapshot().hidden.has(deploy.key)).toBe(true);
    vi.advanceTimersByTime(5_000);
    expect(close).toHaveBeenCalledWith('q1', undefined);
  });

  it('closes with the reason it was given: the words recorded into it as it was dismissed', () => {
    const close = vi.fn(() => Promise.resolve());
    dismissWithUndo(createArchiveHold(close), 'mac', deploy, 'Not this sprint.');
    vi.advanceTimersByTime(5_000);
    expect(close).toHaveBeenCalledWith('q1', 'Not this sprint.');
  });

  it('Undo takes the toast away and closes nothing', () => {
    const close = vi.fn(() => Promise.resolve());
    const hold = createArchiveHold(close);
    dismissWithUndo(hold, 'mac', deploy);
    toast()?.action?.onPress();
    expect(useToastStore.getState().queue).toEqual([]);
    expect(hold.snapshot().hidden.has(deploy.key)).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(close).not.toHaveBeenCalled();
  });
});

describe('the dismiss toast follows its hold', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useToastStore.setState({ queue: [] });
  });
  afterEach(() => vi.useRealTimers());

  it('leaves when a list’s own Undo brings the approval back', () => {
    const hold = createArchiveHold(() => Promise.resolve());
    dismissWithUndo(hold, 'mac', deploy);
    hold.undo();
    expect(useToastStore.getState().queue).toEqual([]);
  });

  it('leaves the moment the close goes out early, when Undo could no longer stop it', () => {
    const hold = createArchiveHold(() => new Promise(() => {}));
    dismissWithUndo(hold, 'mac', deploy);
    hold.flush();
    expect(useToastStore.getState().queue).toEqual([]);
  });
});

describe('withoutHeld', () => {
  it('leaves out this machine’s held questions and keeps the rest', () => {
    const item = (id: string) => ({ id, title: id, ui: 'options', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' } }) as never;
    const state = { machine: 'host', epoch: 'e1', revision: 1, enabled: true, queue: [], hidden: [], items: [item('q1'), item('q2')] } as never;
    const shown = withoutHeld(state, new Set(['mac:question:q1', 'studio:question:q2']), 'mac');
    expect(shown?.items.map(entry => entry.id)).toEqual(['q2']);
  });
});
