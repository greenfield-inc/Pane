import { describe, expect, it } from 'vitest';

import { keepDuoSplit, keptDuoSplit } from './duoStore';

describe("each Session's split on the Duo", () => {
  it('reopens the split a Session had, and forgets one that closed', () => {
    keepDuoSplit('pane-a', { left: 'chat-a', right: 'web-a' });
    keepDuoSplit('pane-b', { left: 'chat-b', right: 'term-b' });
    expect(keptDuoSplit('pane-a')).toEqual({ left: 'chat-a', right: 'web-a' });
    keepDuoSplit('pane-a', null);
    expect(keptDuoSplit('pane-a')).toBeUndefined();
    expect(keptDuoSplit('pane-b')).toEqual({ left: 'chat-b', right: 'term-b' });
  });
});
