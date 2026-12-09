import { useLayoutEffect, useRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { Compartment, EditorState, Prec, StateEffect, StateField, Transaction, Annotation, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap, placeholder as placeholderText, type DecorationSet } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, insertNewline, isolateHistory } from '@codemirror/commands';
import type { ComposerMark } from '../../../../shared/composerMentions';
import { bulletMarkers, type BulletEdit } from './composerBullets';
import { BULLET_LEVEL_EM, BULLET_LOOKS } from './BulletLines';

/**
 * The chat input's element, as the code around it uses it: a text box with a value and a
 * selection, like the <textarea> it replaced (T-198). It is the editor's contenteditable element,
 * so focus, `document.activeElement` and `[data-chat-composer]` lookups find it as before.
 */
export interface ComposerBox extends HTMLElement {
  /** The draft as plain markdown. Setting it replaces the text and puts the caret at its end, as a textarea does; it is not an edit to undo. */
  value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly readOnly: boolean;
  setSelectionRange(start: number, end: number): void;
  /** Makes an edit as typing would: one step for undo, and the change handler sees it. */
  applyEdit(edit: BulletEdit): void;
}

/** The composer whose text the editor shows and edits (assistant-ui's thread composer). */
export interface EditorComposer {
  getState(): { text: string; isEditing: boolean };
  subscribe(callback: () => void): () => void;
}

/** A change from outside (the composer, a pick, a restored draft): not typing, so no change event and no undo step. */
const outside = Annotation.define<boolean>();
/** The editor drawn as the text box it replaced: the box's font, padding and colours (chatTab.css sizes it). */
const textBoxTheme = EditorView.theme({
  '&': { flex: '1 1 auto', minWidth: '0' },
  '&.cm-focused': { outline: 'none' },
  // It shrinks below its text's height (the input's max height), then scrolls.
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: 'inherit', overflowX: 'hidden', overflowY: 'auto', minHeight: '0' },
  '.cm-content': { padding: '0', caretColor: 'var(--chat-foreground)' },
  '.cm-line': { padding: '0' },
  '.cm-line.chat-bullet-line': { paddingLeft: 'var(--chat-bullet-indent)' },
  '.cm-placeholder': { color: 'var(--chat-muted-foreground)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--chat-foreground)' },
});
/** Default keys a plain text box doesn't have: moving and copying lines, indent and comment commands, a blank line on Mod-Enter. */
const NOT_A_TEXT_BOX = new Set(['Mod-Enter', 'Alt-ArrowUp', 'Alt-ArrowDown', 'Shift-Alt-ArrowUp', 'Shift-Alt-ArrowDown', 'Shift-Mod-k', 'Mod-[', 'Mod-]', 'Mod-Alt-\\', 'Shift-Mod-\\', 'Mod-/', 'Alt-A', 'Shift-Alt-a', 'Mod-i', 'Ctrl-m', 'Shift-Mod-m', 'Alt-l', 'Mod-l']);

class BulletWidget extends WidgetType {
  constructor(readonly level: number) { super(); }
  eq(other: BulletWidget) { return other.level === this.level; }
  toDOM() {
    const bullet = document.createElement('span');
    bullet.className = 'chat-bullet';
    bullet.dataset.level = String(this.level % BULLET_LOOKS);
    return bullet;
  }
  ignoreEvent() { return false; }
}

/**
 * Bullet lines: the marker and its indent ("  - ") are drawn as one round bullet, and the line
 * hangs, so its wrapped lines start under its text (padding-left with a negative text-indent).
 * The text itself stays "  - item"; only the drawing changes.
 */
function bulletDecorations(state: EditorState): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  for (const { index, level } of bulletMarkers(state.doc.toString())) {
    const line = state.doc.lineAt(index);
    const indent = `${(level + 1) * BULLET_LEVEL_EM}em`;
    ranges.push(Decoration.line({ class: 'chat-bullet-line', attributes: { style: `--chat-bullet-indent:${indent}` } }).range(line.from));
    ranges.push(Decoration.replace({ widget: new BulletWidget(level) }).range(line.from, index + 2));
  }
  return Decoration.set(ranges, true);
}

const bullets = StateField.define<DecorationSet>({
  create: bulletDecorations,
  update: (decorations, transaction) => transaction.docChanged ? bulletDecorations(transaction.state) : decorations,
  provide: field => EditorView.decorations.from(field),
});

const setMarks = StateEffect.define<readonly ComposerMark[]>();
/** The @, $ and / references, highlighted as the old text box's layer drew them. */
const marks = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (decorations, transaction) => {
    let next = decorations.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(setMarks)) continue;
      const length = transaction.state.doc.length;
      next = Decoration.set(effect.value.flatMap(({ start, end }) => (
        start < end && end <= length ? [Decoration.mark({ tagName: 'mark', class: 'chat-mark' }).range(start, end)] : []
      )), true);
    }
    return next;
  },
  provide: field => EditorView.decorations.from(field),
});

const lineBreak = (view: EditorView) => view.state.readOnly || insertNewline(view);

function composerText(composer: EditorComposer): string {
  const state = composer.getState();
  return state.isEditing ? state.text : '';
}

function attributes(values: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(values).flatMap(([name, value]) => value === undefined ? [] : [[name, value]]));
}

/** What a text box offers a phone's keyboard by default; CodeMirror turns these off. */
const TEXT_BOX_INPUT = { spellcheck: 'true', autocorrect: 'on', autocapitalize: 'sentences', writingsuggestions: 'true' };

interface TextBoxHooks {
  isReadOnly: () => boolean;
  /** The text was replaced from outside: a change of the person's still waiting to be told is out of date. */
  replaced: () => void;
  /** Forgets the undo history: it is of a text that is no longer there. */
  forgetHistory: () => void;
}

function textBox(view: EditorView, { isReadOnly, replaced, forgetHistory }: TextBoxHooks): ComposerBox {
  const clamp = (position: number) => Math.max(0, Math.min(position, view.state.doc.length));
  const element = view.contentDOM;
  Object.defineProperties(element, {
    value: {
      configurable: true,
      get: () => view.state.doc.toString(),
      set: (text: string) => {
        if (text === view.state.doc.toString()) return;
        replaced();
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: text.length }, annotations: [outside.of(true), Transaction.addToHistory.of(false)] });
        // As a textarea's value does: undo would otherwise replay old deletions into the new text.
        forgetHistory();
      },
    },
    selectionStart: { configurable: true, get: () => view.state.selection.main.from },
    selectionEnd: { configurable: true, get: () => view.state.selection.main.to },
    readOnly: { configurable: true, get: isReadOnly },
    setSelectionRange: { configurable: true, value: (start: number, end: number) => view.dispatch({ selection: { anchor: clamp(start), head: clamp(end) }, scrollIntoView: true }) },
    applyEdit: {
      configurable: true,
      value: (edit: BulletEdit) => !isReadOnly() && view.dispatch({
        changes: { from: edit.start, to: edit.end, insert: edit.insert },
        // In the text after the edit, which bulletKey computed it for.
        selection: { anchor: edit.selectionStart, head: edit.selectionEnd },
        userEvent: 'input', scrollIntoView: true,
        // Its own undo step, never merged with the typing around it.
        annotations: isolateHistory.of('full'),
      }),
    },
  });
  // SAFETY: defineProperties above has just given the element every member ComposerBox adds to HTMLElement.
  return element as ComposerBox;
}

export interface ChatComposerEditorProps {
  ref: RefObject<ComposerBox | null>;
  composer: EditorComposer;
  readOnly: boolean;
  placeholder: string;
  /** Attributes on the editable element: its label, data-chat-composer, the menu's aria-* (undefined leaves one out). */
  attributes: Record<string, string | undefined>;
  marks: readonly ComposerMark[];
  /** The person changed the text: typed, pasted (`pasted`), dropped, cut, undone. */
  onChange: (box: ComposerBox, pasted: boolean) => void;
  /** The caret or selection moved. */
  onSelect: (box: ComposerBox) => void;
  /** A key, before the editor's own handling; call preventDefault to take it. */
  onKeyDown: (event: KeyboardEvent, box: ComposerBox) => void;
  /** A paste, before the editor inserts its text; call preventDefault to take it. */
  onPaste: (event: ClipboardEvent) => void;
}

/**
 * The chat's message input: a CodeMirror editor holding the draft as plain markdown (T-198). It
 * draws bullet lines as round bullets that hang their wrapped lines, which a textarea cannot.
 * The draft, copy and send stay "- item"; the composer stays the source of the text.
 */
export function ChatComposerEditor({ ref, composer, readOnly, placeholder, attributes: shown, marks: references, onChange, onSelect, onKeyDown, onPaste }: ChatComposerEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const box = useRef<ComposerBox | null>(null);
  const compartments = useRef({ readOnly: new Compartment(), placeholder: new Compartment(), attributes: new Compartment(), history: new Compartment() });
  // The person's change or caret move, told to the chat once the editor's update is over (React
  // can't commit inside it), and before the next key, so a key sees the menu and draft it made.
  const pending = useRef<(() => void) | null>(null);
  const tell = useRef(() => {
    const call = pending.current;
    pending.current = null;
    if (call) flushSync(call);
  });
  // The latest props, for handlers the editor keeps from its creation.
  const latest = useRef({ readOnly, onChange, onSelect, onKeyDown, onPaste });
  useLayoutEffect(() => { latest.current = { readOnly, onChange, onSelect, onKeyDown, onPaste }; });

  useLayoutEffect(() => {
    const parent = host.current;
    if (!parent) return undefined;
    const { readOnly: readOnlyPart, placeholder: placeholderPart, attributes: attributesPart, history: historyPart } = compartments.current;
    const extensions: Extension[] = [
      historyPart.of(history()),
      textBoxTheme,
      // An error in an editor handler is logged, not lost in window.onerror.
      EditorView.exceptionSink.of(error => console.error('[ChatComposerEditor]', error)),
      EditorView.lineWrapping,
      bullets, marks,
      readOnlyPart.of(EditorState.readOnly.of(latest.current.readOnly)),
      placeholderPart.of(placeholderText(placeholder)),
      attributesPart.of(EditorView.contentAttributes.of(attributes({ ...TEXT_BOX_INPUT, ...shown }))),
      EditorView.editorAttributes.of({ class: 'chat-input chat-composer-editor' }),
      Prec.highest(EditorView.domEventHandlers({
        keydown: event => {
          if (!box.current) return false;
          // The editor has just read in any typing still in the page: the chat hears of it first.
          tell.current();
          latest.current.onKeyDown(event, box.current);
          return event.defaultPrevented;
        },
        paste: event => {
          latest.current.onPaste(event);
          return event.defaultPrevented;
        },
        // Files dropped on the input attach through the chat's own drop handler; the editor would read them in as text.
        drop: event => !!event.dataTransfer?.files.length,
      })),
      // Enter is the chat's (send, or the next bullet) before it gets here; what reaches the editor is a plain line break, as in a textarea.
      // insertNewline does not check readOnly: a locked draft (dictation, a send waiting) takes no line break.
      Prec.high(keymap.of([{ key: 'Enter', run: lineBreak, shift: lineBreak }])),
      keymap.of([...defaultKeymap.filter(binding => !binding.key || !NOT_A_TEXT_BOX.has(binding.key)), ...historyKeymap]),
      EditorView.updateListener.of(update => {
        const current = box.current;
        if (!current) return;
        const typed = update.transactions.some(transaction => transaction.docChanged && !transaction.annotation(outside));
        if (typed) {
          const pasted = update.transactions.some(transaction => transaction.isUserEvent('input.paste') || transaction.isUserEvent('input.drop'));
          pending.current = () => latest.current.onChange(current, pasted);
        } else if (update.transactions.some(transaction => transaction.selection && !transaction.annotation(outside))) {
          pending.current ??= () => latest.current.onSelect(current);
        } else {
          return;
        }
        queueMicrotask(tell.current);
      }),
    ];
    const editor = new EditorView({ parent, state: EditorState.create({ doc: composerText(composer), extensions }) });
    view.current = editor;
    box.current = textBox(editor, {
      isReadOnly: () => latest.current.readOnly,
      replaced: () => { pending.current = null; },
      forgetHistory: () => {
        editor.dispatch({ effects: historyPart.reconfigure([]) });
        editor.dispatch({ effects: historyPart.reconfigure(history()) });
      },
    });
    ref.current = box.current;
    // The composer is the text's source: a send clears it, a restored draft or a pick sets it.
    const unsubscribe = composer.subscribe(() => {
      const text = composerText(composer);
      if (box.current && text !== box.current.value) box.current.value = text;
    });
    return () => {
      unsubscribe();
      pending.current = null;
      ref.current = null;
      box.current = null;
      view.current = null;
      editor.destroy();
    };
    // The editor is made once per composer; the props below change it in place.
  }, [composer, ref]);

  useLayoutEffect(() => {
    view.current?.dispatch({ effects: compartments.current.readOnly.reconfigure(EditorState.readOnly.of(readOnly)) });
  }, [readOnly]);
  useLayoutEffect(() => {
    view.current?.dispatch({ effects: compartments.current.placeholder.reconfigure(placeholderText(placeholder)) });
  }, [placeholder]);
  const shownKey = JSON.stringify(shown);
  useLayoutEffect(() => {
    view.current?.dispatch({ effects: compartments.current.attributes.reconfigure(EditorView.contentAttributes.of(attributes({ ...TEXT_BOX_INPUT, ...shown }))) });
    // shownKey stands for shown, a new object each render.
  }, [shownKey]);
  const marksKey = references.map(({ start, end }) => `${start}-${end}`).join(',');
  useLayoutEffect(() => {
    view.current?.dispatch({ effects: setMarks.of(references) });
    // marksKey stands for references, often a new array with the same ranges.
  }, [marksKey]);

  return <div ref={host} className="chat-composer-editor-host" />;
}
