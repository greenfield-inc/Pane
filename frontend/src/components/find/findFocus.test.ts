// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest';
import { closeFind, openFind, registerFindTarget, resetFindForTests, type FindAdapter } from './findController';

function adapter(calls: string[]): FindAdapter {
  return {
    mode: () => 'text',
    search: () => ({ current: 1, total: 1 }),
    step: () => ({ current: 1, total: 1 }),
    clear: () => { calls.push('clear'); },
    restoreFocus: () => { calls.push('restoreFocus'); },
  };
}

beforeEach(() => resetFindForTests());

it('gives focus back to what had it before the bar opened (a page, a button), else to the surface', () => {
  const calls: string[] = [];
  const root = document.createElement('div');
  registerFindTarget('approvals', { root: () => root, adapter: adapter(calls) });
  const before = document.createElement('button');
  document.body.appendChild(before);
  before.focus();
  openFind('approvals');
  before.blur();
  closeFind('approvals');
  expect(document.activeElement).toBe(before);
  expect(calls).not.toContain('restoreFocus');

  // Gone by the time the bar closes: the surface takes focus instead.
  before.focus();
  openFind('approvals');
  before.remove();
  closeFind('approvals');
  expect(calls.at(-1)).toBe('restoreFocus');
});
