import { useId, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { applyPick, COMPOSER_MENU_TEXT, commandRows, commandText, fileReference, isMidMessageSlash, matchedParts, messageReferences, moveMarks, type ComposerMark, type ComposerTrigger } from '../../../../shared/composerMentions';
import { sessionMentionPrompt, type SessionMention } from '../../../../shared/sessionMentions';
import type { ChatTabClient, ChatTabView } from '../../../../shared/types/chatTab';
import type { ChatTabViewer } from '../../../../shared/chatTabViewer';
import type { ChatMenuCommand } from './chatCommands';
import { rowId, type ComposerMenu, type ComposerRow } from './composerRows';
import { useComposerTrigger } from './useComposerTrigger';
import { useFileSearch, type FileSearch } from './useFileSearch';

import { useSessionMentionRows } from './useSessionMentionRows';

type PickedMark = ComposerMark & { session?: SessionMention };
export type PickedReferences = { text: string; marks: PickedMark[] };
const savedPicks = new WeakMap<object, PickedReferences>();
const NO_SKILLS = new Set<string>();
const EMPTY_PICKS: PickedReferences = { text: '', marks: [] };

/** Dialogs give the open composer's menu first use of Escape. */
/**
 * A refused message's picks back with its owner's draft (T-209): `text` is the box's new text, the
 * refused text first, then what was typed since, whose picks move along with it.
 */
export function restorePicks(owner: ChatTabViewer, refused: PickedReferences, text: string): void {
  const since = savedPicks.get(owner) ?? EMPTY_PICKS;
  const offset = text.length - since.text.length;
  const moved = since.text && text.endsWith(since.text) ? since.marks.map(mark => ({ ...mark, start: mark.start + offset, end: mark.end + offset })) : [];
  const kept = refused.text && text.startsWith(refused.text) ? refused.marks : [];
  savedPicks.set(owner, { text, marks: [...kept, ...moved] });
}

export function preventComposerMenuEscape(event: KeyboardEvent): void {
  if (event.target instanceof HTMLTextAreaElement && event.target.hasAttribute('data-composer-menu-open')) event.preventDefault();
}

function fileMenu(trigger: ComposerTrigger, search: FileSearch): ComposerMenu {
  const status = search.status === 'searching' || search.query !== trigger.query ? COMPOSER_MENU_TEXT.searchingFiles : search.status === 'failed' ? COMPOSER_MENU_TEXT.filesFailed : COMPOSER_MENU_TEXT.noFiles;
  // Rows of the query before, while this one's search runs: only those it still matches.
  const rows = search.query === trigger.query ? search.rows : search.rows.filter(file => matchedParts(file.path, trigger.query).some(part => part.matched));
  return { trigger, rows: rows.map(file => ({ id: `file:${file.path}`, file })), status };
}

function commandMenu(trigger: ComposerTrigger, commands: readonly ChatMenuCommand[], view: ChatTabView | undefined): ComposerMenu | undefined {
  const rows = commandRows(trigger, commands, view?.mentions);
  if (!rows) return undefined;
  return {
    trigger, rows: rows.map(command => ({ id: `${command.source ?? 'agent'}:${command.name}`, command })),
    status: !view || (view.status === 'starting' && !view.commands.length) ? COMPOSER_MENU_TEXT.loadingSkills : COMPOSER_MENU_TEXT.noSkills,
  };
}

/** The message box's @, $ and / menu and its highlighted references. */
export function useComposerMenu({ client, panelId, view, draft, commands = [], skills = NO_SKILLS, input, setText, runPaneCommand, sessions, hostId, draftOwner }: {
  client?: ChatTabClient; panelId?: string; view?: ChatTabView; draft: string;
  sessions?: boolean; hostId?: string;
  /** The chat viewer keeps its draft when the panel unmounts. Keep its picks with it. */
  draftOwner?: object;
  commands?: readonly ChatMenuCommand[]; skills?: ReadonlySet<string>; input: RefObject<HTMLTextAreaElement | null>;
  setText: (text: string) => void;
  /** Runs one of Pane's own commands, picked as a row. */
  runPaneCommand?: (command: ChatMenuCommand) => void;
}) {
  const id = useId();
  const state = useComposerTrigger(draft);
  const { trigger } = state;
  const search = useFileSearch(client, panelId, trigger?.kind === 'file' && view?.mentions?.files ? trigger.query : undefined);
  const { rows: sessionRows, activeMachineId } = useSessionMentionRows(trigger?.kind === 'file' && sessions ? trigger.query : undefined);
  const mentionMenu = (at: ComposerTrigger): ComposerMenu | undefined => {
    const files = view?.mentions?.files ? fileMenu(at, search) : undefined;
    if (!sessionRows.length && !sessions) return files;
    return { trigger: at, rows: [...sessionRows, ...(files?.rows ?? [])], status: files?.status ?? 'No matching Sessions.' };
  };
  const menu = !trigger ? undefined : trigger.kind === 'file' ? mentionMenu(trigger) : commandMenu(trigger, commands, view);
  /** The row chosen by key or pointer, for as long as the same word is searched. */
  const [chosen, setChosen] = useState<{ search: string; id: string }>();
  const searchKey = trigger ? `${trigger.kind}:${trigger.rangeStart}:${trigger.query}` : '';
  const midMessage = !!trigger && isMidMessageSlash(trigger);
  const chosenRow = chosen?.search === searchKey ? menu?.rows.find(row => row.id === chosen.id) : undefined;
  const active = chosenRow ?? (midMessage ? undefined : menu?.rows[0]);
  const choose = (row: ComposerRow) => setChosen({ search: searchKey, id: row.id });

  /** Picked references, for the text they are in; text from elsewhere (a restored draft) marks what reads as one. */
  const [localPicks, setPicked] = useState(EMPTY_PICKS);
  const picked = draftOwner ? savedPicks.get(draftOwner) ?? EMPTY_PICKS : localPicks;
  const rememberPicks = (next: PickedReferences) => {
    if (draftOwner) savedPicks.set(draftOwner, next);
    setPicked(next);
  };
  const marksOf = (text: string): PickedMark[] => {
    if (picked.text === text) return picked.marks;
    const sessions = moveMarks(picked.marks.filter(mark => mark.session), picked.text, text);
    return [...sessions, ...messageReferences(text, skills).filter(mark => (
      !sessions.some(session => session.start < mark.end && session.end > mark.start)
    ))].sort((a, b) => a.start - b.start);
  };

  const pick = (row: ComposerRow) => {
    if (!trigger) return;
    if ('command' in row && row.command.source === 'pane') { runPaneCommand?.(row.command); return; }
    const session = 'session' in row ? row.session : undefined;
    const reference = 'file' in row ? fileReference(row.file) : 'command' in row ? commandText(row.command) : `@${row.session.name.replace(/[\r\n]+/g, ' ')}`;
    const next = applyPick(draft, trigger, reference);
    const isReference = !('command' in row) || !!row.command.skill;
    const marks = [...moveMarks(marksOf(draft), draft, next.text), ...(isReference ? [{ ...next.mark, session }] : [])].sort((a, b) => a.start - b.start);
    rememberPicks({ text: next.text, marks });
    setText(next.text);
    const box = input.current;
    if (!box) return;
    // Set here, not on React's next render, so the text and caret show in the same frame.
    box.value = next.text;
    box.focus({ preventScroll: true });
    box.setSelectionRange(next.cursor, next.cursor);
  };

  return {
    menu, active, pick, dismiss: state.dismiss,
    clearPicks: () => rememberPicks(EMPTY_PICKS),
    /** The draft's picks, for a message being sent: they go with it, and what is typed next starts with none. */
    takePicks: (): PickedReferences => {
      const taken = { text: draft, marks: marksOf(draft) };
      // Only the saved picks when there are some (what the box reads): no render of its own in the Enter frame.
      if (draftOwner) savedPicks.set(draftOwner, EMPTY_PICKS);
      else setPicked(EMPTY_PICKS);
      return taken;
    },
    hover: (row: ComposerRow) => { if (!midMessage && row !== active) choose(row); },
    marks: marksOf(draft),
    prompt: (text: string) => sessionMentionPrompt(text, marksOf(draft).flatMap(mark => (
      mark.session && text.slice(mark.start, mark.end) === draft.slice(mark.start, mark.end) ? [mark.session] : []
    )), hostId ?? activeMachineId),
    listId: id,
    /** Names the list and the chosen row to a screen reader. */
    inputProps: {
      'data-composer-menu-open': menu ? '' : undefined,
      'aria-autocomplete': 'list' as const,
      'aria-haspopup': 'listbox' as const,
      'aria-controls': menu?.rows.length ? id : undefined,
      'aria-activedescendant': menu && active ? rowId(id, active, menu.rows) : undefined,
    },
    changed: (box: HTMLTextAreaElement, pasted: boolean) => {
      rememberPicks({ text: box.value, marks: moveMarks(marksOf(draft), draft, box.value) });
      state.edited(box.value, box.selectionStart, pasted);
    },
    caretMoved: (box: HTMLTextAreaElement) => {
      if (box.value === draft) state.caretMoved(box.value, box.selectionStart, box.selectionEnd);
    },
    /** Handles a key the open menu takes; true when it did. */
    keyDown: (event: ReactKeyboardEvent): boolean => {
      if (!menu) return false;
      if (event.key === 'Escape') { event.preventDefault(); state.dismiss(); return true; }
      if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || !menu.rows.length) return false;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        const from = active ? menu.rows.indexOf(active) : step > 0 ? -1 : menu.rows.length;
        choose(menu.rows[(from + step + menu.rows.length) % menu.rows.length]);
        return true;
      }
      const target = event.key === 'Tab' ? active ?? menu.rows[0] : event.key === 'Enter' ? active : undefined;
      if (!target) return false;
      // A command typed in full is sent, as without a menu.
      if (event.key === 'Enter' && 'command' in target && !target.command.skill && draft === commandText(target.command)) return false;
      event.preventDefault();
      pick(target);
      return true;
    },
  };
}
