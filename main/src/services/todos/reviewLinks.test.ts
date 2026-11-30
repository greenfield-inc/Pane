import { describe, expect, it } from 'vitest';
import type { TodoAttachment, TodoAttachmentKind } from '../../../../shared/types/todos';
import { reviewLinks } from './reviewLinks';

let nextId = 1;
function attachment(kind: TodoAttachmentKind, label: string, target: string, addedAt: number): TodoAttachment {
  return { id: nextId++, todoNumber: 1, kind, label, target, addedBy: 'agent', source: 'attached', addedAt };
}

describe('reviewLinks', () => {
  it('lists each file or page once, keeping its newest label', () => {
    const { links, more } = reviewLinks([{ attachments: [
      attachment('pr', '#1767 Measure another machine', 'https://github.com/o/r/pull/1767', 1),
      attachment('pr', 'PR #1767', 'https://github.com/o/r/pull/1767/', 5),
      attachment('doc', 'index.html', '/a/index.html', 2),
      attachment('doc', 'index.html', '/a/index.html', 3),
    ] }]);
    expect(links).toEqual([{ label: 'PR #1767', url: 'https://github.com/o/r/pull/1767/' }, { label: 'index.html', path: '/a/index.html' }]);
    expect(more).toBe(0);
  });

  it('leads with the newest plan, PR and explainer, even under a run of newer PRs', () => {
    const prs = [10, 11, 12, 13, 14, 15, 16].map(n => attachment('pr', `PR #${n}`, `https://github.com/o/r/pull/${n}`, 100 + n));
    const { links, more } = reviewLinks([
      { attachments: [attachment('doc', 'explainer.html', '/x/explainer.html', 1), attachment('findings', 'qa.md', '/x/qa.md', 500), ...prs] },
      { from: { number: 2, relation: 'sub' }, attachments: [attachment('plan', 'old-plan.html', '/x/old-plan.html', 2), attachment('plan', 'plan.html', '/x/plan.html', 3)] },
    ]);
    expect(links.map(link => link.label)).toEqual(['plan.html', 'PR #16', 'explainer.html', 'old-plan.html', 'PR #15', 'PR #14']);
    expect(more).toBe(5);
  });

  it('ranks decisions and designs ahead of findings and docs, newest first within each', () => {
    const { links } = reviewLinks([{ attachments: [
      attachment('findings', 'old.md', '/f/old.md', 1),
      attachment('doc', 'new.md', '/f/new.md', 9),
      attachment('decision', 'build.md', '/f/build.md', 2),
      attachment('design', 'mock.png', '/f/mock.png', 3),
    ] }]);
    expect(links.map(link => link.label)).toEqual(['mock.png', 'build.md', 'new.md', 'old.md']);
  });

  it('leaves removed attachments out', () => {
    const removed = { ...attachment('plan', 'gone.md', '/g/gone.md', 1), removedAt: 2 };
    expect(reviewLinks([{ attachments: [removed] }])).toEqual({ links: [], more: 0 });
  });
});
