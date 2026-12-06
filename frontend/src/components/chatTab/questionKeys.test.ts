import { describe, expect, it } from 'vitest';
import { isQuestionSubmitKey } from './questionKeys';

const key = (over: Partial<{ key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }>) => ({ key: 'Enter', metaKey: false, ctrlKey: false, shiftKey: false, ...over });

describe('a question card\'s send key', () => {
  it('⌘↩ and Ctrl+Enter send', () => {
    expect(isQuestionSubmitKey(key({ metaKey: true }))).toBe(true);
    expect(isQuestionSubmitKey(key({ ctrlKey: true }))).toBe(true);
  });

  it('⌘⇧↩ is left to Expand or Collapse Tab, and a plain Enter never sends', () => {
    expect(isQuestionSubmitKey(key({ metaKey: true, shiftKey: true }))).toBe(false);
    expect(isQuestionSubmitKey(key({ ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isQuestionSubmitKey(key({}))).toBe(false);
  });
});
