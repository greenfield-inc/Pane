import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { PaneError } from '../../../shared/paneError';
import {
  byPosition,
  findSessionGroup,
  isSessionGroupGlyph,
  mergeSessionGroups,
  sessionGroupSchema,
  SESSION_GROUP_GLYPHS,
  nextSessionGroupColor,
  sessionGroupGlyph,
  sessionGroupLetter,
  type SessionGroup,
  type SessionGroupGlyph,
  type SessionGroupIconInput,
  type SessionGroupInput,
} from '../../../shared/types/sessionGroups';
import { NO_GROUP_ID, type SaveRule } from '../../../shared/types/paneCloud';
import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';

const fileSchema = boundary.object({ version: boundary.literal(1), groups: boundary.array(boundary.json) });

/**
 * This computer's Session Groups (docs/SESSIONS.md, "Session Groups"), in `<PANE_DIR>/session-groups.json`.
 * A deleted group stays as a marker so sync deletes it on the other computers too. Emits `changed`.
 */
export class SessionGroupStore extends EventEmitter {
  private groups: SessionGroup[] | null = null;

  constructor(private readonly filePath: string, private readonly now: () => number = Date.now) {
    super();
  }

  /** Live groups, in tile order. */
  list(): SessionGroup[] {
    return this.all().filter(group => !group.deleted);
  }

  /** Every group, deleted markers included: what sync sends. */
  all(): SessionGroup[] {
    this.groups ??= this.read();
    return this.groups.map(group => ({ ...group, icon: { ...group.icon } }));
  }

  /** A live group by id or name, or a refusal naming what exists. */
  get(selector: string): SessionGroup {
    const group = findSessionGroup(this.all(), selector);
    if (!group) {
      const names = this.list().map(item => item.name);
      throw new PaneError('ERR_GROUP_NOT_FOUND', `No Session Group is named or has the id "${selector}".${names.length ? ` Groups: ${names.join(', ')}.` : ' There are no groups yet.'}`, 'Pick one from `runpane groups list`, or make one with `runpane groups create --name <name>`.');
    }
    return group;
  }

  /** `save`: the Pane Cloud rule it starts with. */
  create(input: SessionGroupInput, save?: SaveRule): SessionGroup {
    const name = input.name?.trim();
    if (!name) throw new PaneError('ERR_GROUP_NAME_REQUIRED', 'A Session Group needs a name.', 'Give it a name, such as --name "Storefront".');
    this.refuseTakenName(name);
    const live = this.list();
    const updatedAt = this.now();
    const group: SessionGroup = {
      id: randomUUID(),
      name,
      ...iconFields(input.icon ?? { kind: 'letter', letter: sessionGroupLetter(name) }, name, updatedAt, undefined),
      color: input.color ?? nextSessionGroupColor(live.length),
      position: live.reduce((highest, item) => Math.max(highest, item.position), -1) + 1,
      ...(save && { save }),
      updatedAt,
      ...(input.description?.trim() && { description: input.description.trim() }),
      // Kept exactly as written: Pane never reformats what someone wrote for their agents.
      ...(input.instructions?.trim() && { instructions: input.instructions }),
    };
    this.save([...this.all(), group]);
    return group;
  }

  update(selector: string, input: SessionGroupInput): SessionGroup {
    const current = this.get(selector);
    const name = input.name?.trim() ?? current.name;
    if (!name) throw new PaneError('ERR_GROUP_NAME_REQUIRED', 'A Session Group needs a name.', 'Give it a name.');
    if (name !== current.name) this.refuseTakenName(name, current.id);
    const updatedAt = Math.max(this.now(), current.updatedAt + 1);
    const next: SessionGroup = {
      ...current,
      name,
      color: input.color ?? current.color,
      updatedAt,
    };
    if (input.icon) Object.assign(next, iconFields(input.icon, name, updatedAt, current.glyph));
    // A group showing its name's first letter, here or on an older Pane behind its icon, follows a rename.
    else if (current.icon.kind === 'letter' && current.icon.letter === sessionGroupLetter(current.name) && sessionGroupLetter(name) !== current.icon.letter) {
      const letter = sessionGroupLetter(name);
      next.icon = { kind: 'letter', letter };
      const glyph = sessionGroupGlyph(current);
      if (glyph) next.glyph = { name: glyph, letter, at: updatedAt };
    }
    const description = input.description === undefined ? current.description : input.description.trim();
    const instructions = input.instructions === undefined ? current.instructions : input.instructions;
    if (description) next.description = description; else delete next.description;
    if (instructions?.trim()) next.instructions = instructions; else delete next.instructions;
    this.save(this.all().map(group => (group.id === current.id ? next : group)));
    return next;
  }

  /** Pane Cloud: where a group's Sessions are saved, or with `NO_GROUP_ID` those in no group. Leaves its other edits' time alone. */
  setSaveRule(id: string, to: string | null): void {
    const groups = this.all();
    const current = groups.find(group => group.id === id);
    const save: SaveRule = { to, at: Math.max(this.now(), (current?.save?.at ?? 0) + 1) };
    if (current) this.save(groups.map(group => (group.id === id ? { ...group, save } : group)));
    else if (id === NO_GROUP_ID) this.save([...groups, { id, name: 'No group', icon: { kind: 'letter', letter: 'N' }, color: '#73726e', position: 0, save, updatedAt: 0, deleted: true }]);
  }

  delete(selector: string): SessionGroup {
    const current = this.get(selector);
    const marker: SessionGroup = { ...current, deleted: true, updatedAt: Math.max(this.now(), current.updatedAt + 1) };
    delete marker.instructions;
    if (marker.icon.kind === 'image') marker.icon = { kind: 'letter', letter: [...current.name][0] };
    this.save(this.all().map(group => (group.id === current.id ? marker : group)));
    return current;
  }

  /** Puts the named groups in this order, first to last; groups not named keep their places after them. */
  reorder(ids: readonly string[]): SessionGroup[] {
    const live = this.list();
    const named = ids.map(id => live.find(group => group.id === id)).filter((group): group is SessionGroup => group !== undefined);
    const rest = live.filter(group => !ids.includes(group.id));
    const now = this.now();
    const positions = new Map([...named, ...rest].map((group, index) => [group.id, index]));
    this.save(this.all().map(group => {
      const position = positions.get(group.id);
      return position === undefined || position === group.position ? group : { ...group, position, updatedAt: Math.max(now, group.updatedAt + 1) };
    }));
    return this.list();
  }

  /** Takes another computer's groups: newer changes replace these. True when anything changed here. */
  apply(groups: readonly SessionGroup[]): boolean {
    const current = this.all();
    const merged = mergeSessionGroups(current, groups);
    if (JSON.stringify(merged) === JSON.stringify([...current].sort(byPosition))) return false;
    this.save(merged);
    return true;
  }

  private refuseTakenName(name: string, except?: string): void {
    if (this.list().some(group => group.id !== except && group.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      throw new PaneError('ERR_GROUP_NAME_TAKEN', `A Session Group named "${name}" already exists.`, 'Pick another name, or edit that group.');
    }
  }

  private read(): SessionGroup[] {
    let text: string;
    try {
      text = fs.readFileSync(this.filePath, 'utf8');
    } catch {
      return [];
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      console.warn(`[Session Groups] ${this.filePath} is not JSON; starting with no groups.`);
      return [];
    }
    const file = decodeOptionalBoundary(parsed, fileSchema);
    // A group that can't be read is dropped; the others stay.
    return (file?.groups ?? []).flatMap(entry => decodeOptionalBoundary(entry, sessionGroupSchema) ?? []).sort(byPosition);
  }

  private save(groups: SessionGroup[]): void {
    const sorted = [...groups].sort(byPosition);
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const temporary = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify({ version: 1, groups: sorted }, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temporary, this.filePath);
    this.groups = sorted;
    this.emit('changed');
  }
}

/** An icon as sent, as a group stores it: a picked icon keeps the name's first letter for older Panes. */
function iconFields(icon: SessionGroupIconInput, name: string, at: number, replaced: SessionGroupGlyph | undefined): Pick<SessionGroup, 'icon' | 'glyph'> {
  const letter = sessionGroupLetter(name);
  if (icon.kind === 'glyph' && !isSessionGroupGlyph(icon.glyph)) {
    throw new PaneError('ERR_GROUP_ICON_UNKNOWN', `Pane has no icon named "${icon.glyph}". Nothing was changed.`, `Pick one of: ${SESSION_GROUP_GLYPHS.join(', ')}.`);
  }
  if (icon.kind === 'glyph') return { icon: { kind: 'letter', letter }, glyph: { name: icon.glyph, letter, at } };
  return { icon, ...(replaced && { glyph: { name: null, letter, at } }) };
}

let store: { directory: string; store: SessionGroupStore } | null = null;

/** This computer's group store, in Pane's app folder. */
export function sessionGroupStore(directory: string): SessionGroupStore {
  if (store?.directory !== directory) store = { directory, store: new SessionGroupStore(path.join(directory, 'session-groups.json')) };
  return store.store;
}
