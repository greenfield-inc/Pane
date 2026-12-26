import { useEffect, useLayoutEffect, useRef, type ComponentProps, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { File, Folder, Sparkle, SquareSlash } from 'lucide-react';
import { COMPOSER_MENU_TEXT, commandLabel, isMidMessageSlash, matchedParts, type ComposerTrigger } from '../../../../shared/composerMentions';
import { usePortalContainer } from '../../contexts/PortalContainerContext';
import { MachineMark } from '../machines/MachineMark';
import { agentIdIcon } from '../ui/brandIconRegistry';
import { rowId, type ComposerMenu, type ComposerRow } from './composerRows';

const LISTS = { file: 'Files', skill: 'Skills', command: 'Agent commands' } as const;

function Matched({ text, query }: { text: string; query: string }) {
  return <>{matchedParts(text, query).map((part, index) => part.matched ? <b key={index}>{part.text}</b> : part.text)}</>;
}

function Row({ row, trigger }: { row: ComposerRow; trigger: ComposerTrigger }): ReactNode {
  if ('file' in row) {
    const { path, isDirectory, changed } = row.file;
    const slash = path.lastIndexOf('/');
    const Icon = isDirectory ? Folder : File;
    return <>
      <Icon className="chat-command-icon" aria-hidden />
      <span className="chat-command-name"><Matched text={path.slice(slash + 1)} query={trigger.query} />{isDirectory && '/'}</span>
      {slash > 0 && <span className="chat-command-description">{path.slice(0, slash)}</span>}
      {changed && <span className="chat-command-source">Changed</span>}
    </>;
  }
  if ('session' in row) return <>
    <span className="chat-command-icon">{agentIdIcon(row.session.orchestrator.agent)}</span>
    <span className="chat-command-name"><Matched text={row.session.name} query={trigger.query} /></span>
    <span className="chat-command-machine">
      <MachineMark letters={row.machine.letters} slot={row.machine.slot} size="row" />
      {row.machine.name}
    </span>
  </>;
  const { command } = row;
  const label = commandLabel(trigger, command);
  const Icon = command.skill ? Sparkle : SquareSlash;
  return <>
    <Icon className="chat-command-icon" aria-hidden />
    <span className="chat-command-name">{label[0]}<Matched text={label.slice(1)} query={trigger.query} /></span>
    {command.description && <span className="chat-command-description">{command.description}</span>}
    {command.source === 'pane' && <span className="chat-command-source">Pane</span>}
  </>;
}

/**
 * The one menu of @ files, $ skills and / commands, above the message box. Arrow keys and Enter
 * stay in the composer; a pointer picks a row directly.
 */
export function ChatComposerMenu({ id, menu, active, onHover, onPick }: {
  id: string; menu: ComposerMenu; active: ComposerRow | undefined;
  onHover: (row: ComposerRow) => void; onPick: (row: ComposerRow) => void;
}) {
  const { trigger, rows, status } = menu;
  const list = useRef<HTMLUListElement>(null);
  const activeId = active?.id;
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); }, [activeId]);
  const hint = isMidMessageSlash(trigger) && !active;
  const groups = rows.some(row => 'session' in row) ? [
    { label: 'Sessions', items: rows.filter(row => 'session' in row) },
    { label: 'Files', items: rows.filter(row => 'file' in row) },
  ] : [{ label: undefined, items: rows }];
  const option = (row: ComposerRow) => <li key={row.id} id={rowId(id, row, rows)} role="option" aria-selected={row.id === activeId}
    onMouseMove={() => onHover(row)} onMouseDown={event => { event.preventDefault(); onPick(row); }}><Row row={row} trigger={trigger} /></li>;
  return <div className="chat-commands">
    {rows.length > 0 && <ul ref={list} id={id} role="listbox" aria-label={groups.length > 1 ? 'Mentions' : LISTS[trigger.kind]}>
      {groups.map(({ label, items }) => label ? items.length > 0 && <li key={label} className="chat-command-group" role="presentation">
        <div className="chat-command-heading" aria-hidden="true">{label}</div>
        <ul role="group" aria-label={label}>{items.map(option)}</ul>
      </li> : items.map(option))}
    </ul>}
    {rows.length === 0 && status && <p className="chat-commands-status" role="status">{status}</p>}
    {hint && rows.length > 0 && <p className="chat-commands-hint">{COMPOSER_MENU_TEXT.midMessageHint}</p>}
  </div>;
}

/**
 * The same menu for a message box in a dialog. It lies over the box in the dialog's portal layer, so the
 * dialog neither clips it nor scrolls, and opens above it as in a chat, or below when that side has more room.
 */
export function DialogComposerMenu({ input, ...menu }: { input: RefObject<HTMLElement | null> } & ComponentProps<typeof ChatComposerMenu>) {
  const layer = usePortalContainer();
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const place = () => {
      if (!frame.current || !input.current || !layer) return;
      const box = input.current.getBoundingClientRect();
      const over = layer.getBoundingClientRect();
      const above = box.top - over.top;
      const below = over.bottom - box.bottom;
      // 18rem and the gap: the tallest the menu gets.
      const opensBelow = above < 302 && below > above;
      frame.current.toggleAttribute('data-below', opensBelow);
      Object.assign(frame.current.style, { left: `${box.left - over.left}px`, top: `${above}px`, width: `${box.width}px`, height: `${box.height}px` });
      frame.current.style.setProperty('--composer-room', `${(opensBelow ? below : above) - 14}px`);
    };
    place();
    // The box grows with its text, and the dialog moves as it does.
    const resized = new ResizeObserver(place);
    if (input.current) resized.observe(input.current);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    return () => {
      resized.disconnect();
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
    };
  }, [input, layer]);
  return layer && createPortal(<div ref={frame} className="chat-popover chat-commands-frame"><ChatComposerMenu {...menu} /></div>, layer);
}
