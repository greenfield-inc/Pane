/** ⌘↩ (Ctrl+Enter) sends a question card's answer; ⌘⇧↩ is Expand or Collapse Tab (T-161), not Submit. */
export function isQuestionSubmitKey(event: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }): boolean {
  return event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.shiftKey;
}
