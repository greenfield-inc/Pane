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
    // After the leads, the rest newest first: an older plan no longer outranks newer work (F-5).
    expect(links.map(link => link.label)).toEqual(['plan.html', 'PR #16', 'explainer.html', 'qa.md', 'PR #15', 'PR #14']);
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

  it('puts decisions and designs right after the leads, ahead of older plans and PRs (F-5)', () => {
    const { links, more } = reviewLinks([{ attachments: [
      attachment('plan', 'plan.html', '/p/plan.html', 10),
      attachment('pr', 'PR #3', 'https://github.com/o/r/pull/3', 30),
      attachment('pr', 'PR #2', 'https://github.com/o/r/pull/2', 20),
      attachment('pr', 'PR #1', 'https://github.com/o/r/pull/1', 15),
      attachment('doc', 'explainer.html', '/p/explainer.html', 5),
      attachment('decision', 'D-9.md', '/p/D-9.md', 1),
    ] }], 5);
    expect(links.map(link => link.label)).toEqual(['plan.html', 'PR #3', 'explainer.html', 'D-9.md', 'PR #2']);
    expect(more).toBe(1);
  });

  it('keeps pages whose URLs differ only in path or query case apart; scheme and host still ignore case (F-4)', () => {
    const { links, more } = reviewLinks([{ attachments: [
      attachment('doc', 'Readme', 'https://example.com/docs/Readme', 1),
      attachment('doc', 'readme', 'https://example.com/docs/readme', 2),
      attachment('doc', 'Q upper', 'https://example.com/page?id=A', 3),
      attachment('doc', 'q lower', 'https://example.com/page?id=a', 4),
      attachment('doc', 'Readme again', 'HTTPS://EXAMPLE.COM/docs/Readme#top', 5),
    ] }], 10);
    expect(links.map(link => link.label)).toEqual(['Readme again', 'q lower', 'Q upper', 'readme']);
    expect(more).toBe(0);
  });

  it('leaves removed attachments out', () => {
    const removed = { ...attachment('plan', 'gone.md', '/g/gone.md', 1), removedAt: 2 };
    expect(reviewLinks([{ attachments: [removed] }])).toEqual({ links: [], more: 0 });
  });
});
