import { useEffect, useRef, useState } from 'react';
import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { Focus, Placeholder } from '@tiptap/extensions';
import { Bold, ChevronDown, Code, Italic, Link, List, ListChecks, ListOrdered, Quote, Strikethrough } from 'lucide-react';
import { openLink } from '../../utils/openLink';
import { cn } from '../../utils/cn';
import { Dropdown } from '../ui/Dropdown';
import { instructionExtensions, parseInstructions, serializeInstructions } from './instructionsMarkdown';

const PLACEHOLDER = 'Write what every agent here should know, or paste Markdown';
const HINTS = [['#', 'Heading'], ['-', 'List'], ['**', 'Bold'], ['`', 'Code']];

/** A web address that links to itself goes on doing so as it is edited, so it is saved as the address it shows. */
const FollowingAddresses = Extension.create({
  name: 'followingAddresses',
  addProseMirrorPlugins: () => [new Plugin({
    appendTransaction: (transactions, before, after) => {
      const link = after.schema.marks.link;
      const { tr } = after;
      const mapped = (position: number, side: 1 | -1) => transactions.reduce((at, transaction) => transaction.mapping.map(at, side), position);
      before.doc.descendants((node, position) => {
        if (!node.text || link.isInSet(node.marks)?.attrs.href !== node.text) return;
        const from = mapped(position, 1);
        const to = Math.max(from, mapped(position + node.nodeSize, 1));
        const text = after.doc.textBetween(from, to, '\n', '\n');
        if (text === node.text) return;
        tr.removeMark(from, to, link);
        const address = /^https?:\/\/\S+/i.exec(text)?.[0];
        if (address) tr.addMark(from, from + address.length, link.create({ href: address }));
      });
      return tr.docChanged ? tr : null;
    },
  })],
});

interface InstructionsEditorProps {
  /** The Markdown as saved. */
  value: string;
  autoFocus: boolean;
  onChange: (markdown: string) => void;
}

/**
 * The group's instructions. Markdown the rich editor can write back character for character opens in
 * it; anything else (HTML, comments, tables) opens as plain text, so Pane never rewrites the file.
 */
export default function InstructionsEditor({ value, autoFocus, onChange }: InstructionsEditorProps) {
  // Read once per mount: the page mounts it again when another computer changes the instructions.
  const [parsed] = useState(() => parseInstructions(value));
  // Markdown pasted into the rich editor that it can't hold, with the text around it.
  const [plain, setPlain] = useState<string | null>(parsed ? null : value);
  if (plain !== null || !parsed) return <PlainEditor value={plain ?? value} autoFocus={autoFocus || parsed !== null} onChange={onChange} />;
  return <RichEditor value={value} parsed={parsed} autoFocus={autoFocus} onChange={onChange} onPlain={markdown => { setPlain(markdown); onChange(markdown); }} />;
}

function PlainEditor({ value, autoFocus, onChange }: InstructionsEditorProps) {
  const [text, setText] = useState(value);
  return (
    <>
      <textarea aria-label="Instructions" data-testid="group-instructions-plain" autoFocus={autoFocus} spellCheck={false} value={text}
        onChange={event => { setText(event.target.value); onChange(event.target.value); }}
        className="block min-h-[240px] w-full resize-none bg-transparent font-mono text-[13.5px] leading-[22px] text-text-primary [field-sizing:content] focus:outline-none" />
      <p className="mt-4 text-[13px] text-text-tertiary">Shown as plain text, because it has Markdown this editor would change, such as HTML or a table.</p>
    </>
  );
}

function RichEditor({ value, parsed, autoFocus, onChange, onPlain }: InstructionsEditorProps & { parsed: NonNullable<ReturnType<typeof parseInstructions>>; onPlain: (markdown: string) => void }) {
  // What the file says now: a change that leaves it the same saves nothing.
  const written = useRef(value);
  const latest = useRef({ onChange, onPlain });
  useEffect(() => { latest.current = { onChange, onPlain }; });
  const editorRef = useRef<Editor | null>(null);
  const editor = useEditor({
    extensions: [...instructionExtensions, FollowingAddresses, Placeholder.configure({ placeholder: PLACEHOLDER }), Focus.configure({ className: 'has-focus', mode: 'deepest' })],
    content: parsed.document,
    autofocus: autoFocus ? 'end' : false,
    editorProps: {
      attributes: { class: 'group-instructions', 'aria-label': 'Instructions', role: 'textbox', 'aria-multiline': 'true', 'data-testid': 'group-instructions' },
      handleClick: (_view, _position, event) => {
        const link = event.target instanceof Element ? event.target.closest('a') : null;
        if (!link || !(event.metaKey || event.ctrlKey)) return false;
        void openLink(link.href, undefined);
        return true;
      },
      // The editor starts the next list item itself, so a mark typed there by habit is not a list inside it.
      handleTextInput: (view, from, _to, text) => {
        const { $from } = view.state.selection;
        if (text !== ' ' || $from.node(-1)?.type.name !== 'listItem' || !/^([-*+]|\d+\.)$/.test($from.parent.textContent)) return false;
        view.dispatch(view.state.tr.delete($from.start(), from));
        return true;
      },
      // Copied text is Markdown, here and in other apps, so pasting it keeps its formatting.
      clipboardTextSerializer: slice => slice.content.childCount === 1 && slice.content.firstChild?.type.spec.code
        ? slice.content.firstChild.textContent
        : serializeInstructions({ type: 'doc', content: slice.content.toJSON() }),
      handlePaste: (view, event) => {
        const text = event.clipboardData?.getData('text/plain').replace(/\r\n?/g, '\n');
        // Inside code, and with Paste and Match Style, text is only text.
        if (!text?.trim() || view.state.selection.$from.parent.type.spec.code) return false;
        const pasted = parseInstructions(text);
        const content = pasted?.document.content ?? [];
        if (pasted) {
          const only = content.length === 1 && content[0].type === 'paragraph' ? content[0].content : content;
          return editorRef.current?.commands.insertContent(only ?? []) ?? false;
        }
        // The paste would change on the way in: put it, as it is, into the file and go on as plain text.
        const mark = 'panepastegoeshere';
        const around = view.state.tr.insertText(mark).doc.toJSON();
        latest.current.onPlain(serializeInstructions(around).replace(mark, () => text));
        return true;
      },
    },
    onUpdate: ({ editor: changed }) => {
      const body = serializeInstructions(changed.getJSON());
      const markdown = body && body + parsed.ending;
      if (markdown === written.current) return;
      written.current = markdown;
      latest.current.onChange(markdown);
    },
  });
  useEffect(() => { editorRef.current = editor; }, [editor]);
  const empty = useEditorState({ editor, selector: ({ editor: current }) => current.isEmpty });
  return (
    <>
      <EditorContent editor={editor} />
      {empty && (
        <div aria-hidden="true" className="mt-5 flex gap-5 text-[13px] text-text-tertiary">
          {HINTS.map(([mark, name]) => <span key={name} className="flex items-center gap-1.5"><kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded bg-surface-hover px-1 font-mono text-[12px]">{mark}</kbd>{name}</span>)}
        </div>
      )}
      <FormatBar editor={editor} />
    </>
  );
}

const BAR_BUTTON = 'flex h-8 min-w-8 items-center justify-center rounded-md text-text-secondary hover:bg-surface-hover hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive aria-pressed:bg-surface-selected aria-pressed:text-text-primary';

/** Shown over selected text. */
function FormatBar({ editor }: { editor: Editor }) {
  const [link, setLink] = useState<string | null>(null);
  const on = useEditorState({
    editor,
    selector: ({ editor: current }) => ({
      heading: [1, 2, 3].find(level => current.isActive('heading', { level })) ?? 0,
      bold: current.isActive('bold'), italic: current.isActive('italic'), strike: current.isActive('strike'), code: current.isActive('code'), link: current.isActive('link'),
      bullets: current.isActive('bulletList'), numbers: current.isActive('orderedList'), tasks: current.isActive('taskList'), quote: current.isActive('blockquote'),
    }),
  });
  const run = () => editor.chain().focus();
  const button = (label: string, Icon: typeof Bold, pressed: boolean, onClick: () => void) => (
    <button key={label} type="button" aria-label={label} title={label} aria-pressed={pressed} onClick={onClick} className={BAR_BUTTON}><Icon className="h-4 w-4" aria-hidden="true" /></button>
  );
  const saveLink = () => {
    const address = link?.trim();
    const href = address && (/^[a-z][a-z0-9+.-]*:|^[./#]/i.test(address) ? address : `https://${address}`);
    if (href) run().extendMarkRange('link').setLink({ href }).run();
    else run().extendMarkRange('link').unsetLink().run();
    setLink(null);
  };
  const blocks = [
    { id: '0', label: 'Text', onClick: () => run().setParagraph().run() },
    ...([1, 2, 3] as const).map(level => ({ id: String(level), label: `Heading ${level}`, onClick: () => run().setHeading({ level }).run() })),
  ];
  return (
    <BubbleMenu editor={editor} options={{ placement: 'top', onHide: () => setLink(null) }}
      className="pane-glass z-[60] flex items-center gap-0.5 p-1" role="toolbar" aria-label="Format">
      {link !== null ? (
        <input autoFocus aria-label="Link address" placeholder="Paste a link, then Return" value={link} onChange={event => setLink(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); saveLink(); }
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setLink(null); editor.commands.focus(); }
          }}
          className="h-8 w-[300px] bg-transparent px-2 text-[13px] text-text-primary placeholder:text-text-tertiary focus:outline-none" />
      ) : (
        <>
          <Dropdown position="bottom-left" width="sm" menuLabel="Text style" selectedId={String(on.heading)} selectedMark="check" items={blocks}
            trigger={<button type="button" className={cn(BAR_BUTTON, 'gap-1 px-2 text-[13px]')}>{blocks[on.heading].label}<ChevronDown className="h-3.5 w-3.5" aria-hidden="true" /></button>} />
          {button('Bold', Bold, on.bold, () => run().toggleBold().run())}
          {button('Italic', Italic, on.italic, () => run().toggleItalic().run())}
          {button('Strikethrough', Strikethrough, on.strike, () => run().toggleStrike().run())}
          {button('Code', Code, on.code, () => run().toggleCode().run())}
          {button('Link', Link, on.link, () => setLink(String(editor.getAttributes('link').href ?? '')))}
          <span className="mx-1 h-5 w-px bg-border-primary" />
          {button('Bullet list', List, on.bullets, () => run().toggleBulletList().run())}
          {button('Numbered list', ListOrdered, on.numbers, () => run().toggleOrderedList().run())}
          {button('Checklist', ListChecks, on.tasks, () => run().toggleTaskList().run())}
          {button('Quote', Quote, on.quote, () => run().toggleBlockquote().run())}
        </>
      )}
    </BubbleMenu>
  );
}
