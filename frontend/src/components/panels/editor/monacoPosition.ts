/**
 * Cursor/scroll persistence for a Monaco editor tab: debounced saves while
 * the user moves, a restore once the editor has laid out, and text changes
 * from elsewhere that leave both where they are.
 */
import type * as monaco from 'monaco-editor';
import type { EditorPanelState } from '../../../../../shared/types/panels';
import { textEdits } from '../../../../../shared/utils/mergeText';
import { debounce } from '../../../utils/debounce';

export interface PositionTracker {
  /** Drop any queued save — used when the tab is re-targeted to another file. */
  cancel: () => void;
}

export function trackEditorPosition(
  editor: monaco.editor.IStandaloneCodeEditor,
  onStateChange: (state: Partial<EditorPanelState>) => void,
): PositionTracker {
  const saveCursor = debounce((position: monaco.IPosition) => {
    onStateChange({ cursorPosition: { line: position.lineNumber, column: position.column } });
  }, 500);
  const saveScroll = debounce((scrollTop: number) => {
    onStateChange({ scrollPosition: scrollTop });
  }, 500);

  editor.onDidChangeCursorPosition?.((e) => saveCursor(e.position));
  editor.onDidScrollChange?.((e) => {
    if (e.scrollTop !== undefined) saveScroll(e.scrollTop);
  });

  return {
    cancel: () => {
      saveCursor.cancel();
      saveScroll.cancel();
    },
  };
}

export function restoreEditorPosition(
  editor: monaco.editor.IStandaloneCodeEditor,
  state: EditorPanelState | undefined,
): void {
  if (state?.cursorPosition) {
    const { line, column } = state.cursorPosition;
    // Small delay so the editor has content and layout before it reveals.
    setTimeout(() => {
      editor.setPosition({ lineNumber: line, column });
      editor.revealPositionInCenter({ lineNumber: line, column });
    }, 50);
  }
  if (state?.scrollPosition !== undefined) {
    const scrollTop = state.scrollPosition;
    setTimeout(() => editor.setScrollTop(scrollTop), 100);
  }
}

/** Puts `text` in the editor by changing only what differs, so the cursor, selection and scroll stay put. */
export function showInMonaco(editor: monaco.editor.IStandaloneCodeEditor | null, text: string): void {
  const model = editor?.getModel();
  if (!editor || !model) return;
  const shown = model.getValue();
  if (shown === text) return;
  const edits = textEdits(shown, text).map(edit => {
    const start = model.getPositionAt(edit.start);
    const end = model.getPositionAt(edit.end);
    return { range: { startLineNumber: start.lineNumber, startColumn: start.column, endLineNumber: end.lineNumber, endColumn: end.column }, text: edit.text };
  });
  // Its own undo step, apart from what the person typed.
  model.pushStackElement();
  model.pushEditOperations(editor.getSelections(), edits, () => null);
  model.pushStackElement();
}
