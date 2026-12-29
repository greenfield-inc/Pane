import type { NotifyChoice, NotifyItem, NotifyLink, NotifyTalkEntry, NotifyVersion } from './types/notify';
import { questionsOf } from './approvalReply';

/**
 * What was asked about an approval and what each new version changed, as the short conversation under
 * its options. The desktop, the browser and the phone draw the same rounds from the versions Pane keeps.
 */

/** One new version: what the person said, if anything, and what the asker answered and changed. */
export interface ApprovalRound {
  version: number;
  at: number;
  by: string;
  /** The person's own typed words. */
  said?: string;
  /** The question as the asker put it, when Pane has no words of the person's: never shown as theirs. */
  putAs?: string;
  /** The asker's own lines. */
  lines: string[];
  changes: VersionChange[];
  /** "Changed 2 options and 1 file"; absent when nothing on the card differs. */
  summary?: string;
}

/** One difference from the version before, behind "See what changed". */
export interface VersionChange {
  kind: 'Added' | 'Removed' | 'Replaced' | 'Renamed' | 'Reworded' | 'New picture' | 'Recommended';
  of: 'text' | 'question' | 'option' | 'file';
  /** What it is called now; for a removed one, what it was called. */
  label: string;
  /** The label it had, when it was replaced or renamed. */
  was?: string;
  /** Its words now, with the part that is new in `added`. */
  words?: ChangedWords;
}

interface ChangedWords {
  before: string;
  added: string;
  after: string;
}

/** Oldest first. Empty for an approval no version of which was updated. */
export function approvalRounds(item: NotifyItem): ApprovalRound[] {
  const versions: NotifyVersion[] = [...item.versions ?? [], currentVersion(item)];
  return versions.flatMap((version, at): ApprovalRound[] => {
    const { revision } = version;
    if (!revision) return [];
    const before = versions[at - 1];
    // Of more than 10 versions the middle ones fold away: across that gap the differences aren't this round's alone.
    const changes = before?.version === version.version - 1 ? versionChanges(item, before, version) : [];
    const round: ApprovalRound = { version: version.version, at: revision.at, by: revision.by, lines: revision.whatChanged, changes };
    if (revision.replied) round.said = revision.replied;
    else if (revision.asked) round.putAs = revision.asked;
    const summary = changesSummary(changes);
    if (summary) round.summary = summary;
    return [round];
  });
}

/**
 * The rounds and everything said between them, oldest first. Words a version answered show in its round.
 * A round needs no `putAs` where the person's own words since the round before are there to read.
 */
export function approvalTimeline(item: NotifyItem): Array<{ at: number; round: ApprovalRound } | { at: number; said: NotifyTalkEntry }> {
  const said = (item.talk ?? []).filter(entry => entry.version === undefined).map(entry => ({ at: entry.at, said: entry }));
  const timeline = [...approvalRounds(item).map(round => ({ at: round.at, round })), ...said].sort((a, b) => a.at - b.at);
  let commented = false;
  for (const entry of timeline) {
    if ('said' in entry) commented ||= entry.said.by === undefined && entry.said.text !== '';
    else {
      if (commented) delete entry.round.putAs;
      commented = false;
    }
  }
  return timeline;
}

const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s/u;
const INDENTED = /^\s/u;
const FENCE = /^\s*(```|~~~)/u;

/** Whether two lines one after the other are one Markdown block: a list, a table or a quote. */
function sameBlock(line: string, next: string): boolean {
  if (LIST_ITEM.test(next) || INDENTED.test(next)) return LIST_ITEM.test(line) || INDENTED.test(line);
  return ['|', '>'].some(mark => line.trimStart().startsWith(mark) && next.startsWith(mark));
}

/** An agent's words as the Markdown each app draws. A line of plain words is a paragraph of its own, which Markdown would join to the one before. */
export function answerMarkdown(text: string): string {
  const lines: string[] = [];
  let fence: string | undefined;
  for (const line of text.split('\n')) {
    const before = lines.at(-1);
    if (!fence && before?.trim() && line.trim() && !sameBlock(before, line)) lines.push('');
    lines.push(line);
    const mark = FENCE.exec(line)?.[1];
    if (mark && !fence) fence = mark;
    else if (mark === fence) fence = undefined;
  }
  return lines.join('\n');
}

/** An agent's words for a place that draws no Markdown, without its marks. */
export function plainAnswer(text: string): string {
  return text
    .replace(/^\s*(?:```|~~~).*\n?/gmu, '')
    .replace(/^#{1,6}\s+/gmu, '')
    .replace(/^(\s*)[-*+]\s+/gmu, '$1• ')
    .replace(/!?\[([^\]\n]*)\]\([^()\s]*\)/gu, '$1')
    .replace(/(\*{1,2})(?=\S)([^\n]*?\S)\1/gu, '$2')
    .replace(/`([^`\n]+)`/gu, '$1');
}

/** A longer talk folds the messages before these. */
const SHOWN_MESSAGES = 6;

/** Where a long talk starts showing, and how many messages are folded before that. */
export function foldedTalk(timeline: ReturnType<typeof approvalTimeline>) {
  const messages = (entries: typeof timeline) => entries.reduce((total, entry) => total + ('round' in entry && entry.round.said ? 2 : 1), 0);
  const from = Math.max(0, timeline.findIndex((_, at) => at === timeline.length - 1 || messages(timeline.slice(at)) <= SHOWN_MESSAGES));
  return { from, earlier: messages(timeline.slice(0, from)) };
}

/** A message of more than `over` lines, as drawn, shows its first `shown` until the person opens it. */
export const LONG_MESSAGE = { over: 8, shown: 6 };

/** Where the agent's newest reply is, which never folds; -1 without one. */
export function newestReply(timeline: ReturnType<typeof approvalTimeline>): number {
  return timeline.map(entry => 'round' in entry || entry.said.by !== undefined).lastIndexOf(true);
}

/** Beside a submission's words: what went with them. */
export function submittedNote(said: NotifyTalkEntry): string | undefined {
  const picks = said.picks?.filter(Boolean) ?? [];
  return said.submitted && (picks.length > 0 ? `Submitted with ${picks.map(pick => `“${pick}”`).join(' and ')}` : 'Submitted');
}

function currentVersion(item: NotifyItem): NotifyVersion {
  const { title, context, choices, questions, links, revision } = item;
  return { version: item.version ?? 1, title, context, choices, questions, links, revision, at: revision?.at ?? item.createdAt };
}

function versionChanges(item: NotifyItem, before: NotifyVersion, now: NotifyVersion): VersionChange[] {
  const changes: VersionChange[] = [];
  if (before.title !== now.title) changes.push({ kind: 'Reworded', of: 'text', label: 'Title', words: addedWords(before.title, now.title) });
  if ((before.context ?? '') !== (now.context ?? '')) changes.push({ kind: 'Reworded', of: 'text', label: 'Description', words: addedWords(before.context ?? '', now.context ?? '') });
  const asked = questionsOf({ ui: item.ui, title: before.title, choices: before.choices, questions: before.questions });
  const asks = questionsOf({ ui: item.ui, title: now.title, choices: now.choices, questions: now.questions });
  const several = asked.length > 1 || asks.length > 1;
  const left = new Set(asked);
  // A question keeps its title from version to version; one reworded in place is known by its position.
  const pairs = asks.map((question, at) => {
    const same = asked.find(old => old.title === question.title) ?? (asks.some(other => other.title === asked[at]?.title) ? undefined : asked[at]);
    if (same) left.delete(same);
    return { question, same };
  });
  for (const { question, same } of pairs) {
    if (!same) changes.push({ kind: 'Added', of: 'question', label: question.title });
    else {
      if (several && same.title !== question.title) changes.push({ kind: 'Reworded', of: 'question', label: question.title });
      changes.push(...choiceChanges(same.choices, question.choices));
    }
  }
  for (const question of left) changes.push({ kind: 'Removed', of: 'question', label: question.title });
  changes.push(...linkChanges(before.links ?? [], now.links ?? []));
  if (now.revision?.explainer) changes.push({ kind: now.revision.explainer, of: 'file', label: 'Explainer' });
  return changes;
}

function choiceChanges(before: NotifyChoice[], now: NotifyChoice[]): VersionChange[] {
  const matches = now.map(choice => before.find(old => old.label === (choice.was ?? choice.label)) ?? before.find(old => old.label === choice.label));
  const gone = before.filter(old => !matches.includes(old));
  const changes = now.flatMap((choice, at): VersionChange[] => {
    const old = matches[at];
    if (!old) {
      // A new option where a dropped one stood took its place.
      const placeOf = gone.indexOf(before[at]);
      if (placeOf === -1) return [{ kind: 'Added', of: 'option', label: choice.label }];
      const [replaced] = gone.splice(placeOf, 1);
      return [{ kind: 'Replaced', of: 'option', label: choice.label, was: replaced.label }];
    }
    const found: VersionChange[] = [];
    if (old.label !== choice.label) found.push({ kind: 'Renamed', of: 'option', label: choice.label, was: old.label });
    if ((old.detail ?? '') !== (choice.detail ?? '')) found.push({ kind: 'Reworded', of: 'option', label: choice.label, words: addedWords(old.detail ?? '', choice.detail ?? '') });
    if (old.image !== choice.image && choice.image) found.push({ kind: 'New picture', of: 'option', label: choice.label });
    if (!old.recommended && choice.recommended) found.push({ kind: 'Recommended', of: 'option', label: choice.label });
    return found;
  });
  return [...changes, ...gone.map((old): VersionChange => ({ kind: 'Removed', of: 'option', label: old.label }))];
}

function linkChanges(before: NotifyLink[], now: NotifyLink[]): VersionChange[] {
  const same = (a: NotifyLink, b: NotifyLink) => a.label === b.label && targetOf(a) === targetOf(b);
  const added = now.filter(link => !before.some(old => same(old, link)));
  const removed = before.filter(link => !now.some(other => same(link, other)));
  // The same name or the same target is one file that changed, not one dropped and one added.
  const changes = added.map((link): VersionChange => {
    const at = removed.findIndex(old => old.label === link.label || targetOf(old) === targetOf(link));
    if (at === -1) return { kind: 'Added', of: 'file', label: link.label };
    const [old] = removed.splice(at, 1);
    return old.label === link.label ? { kind: 'Replaced', of: 'file', label: link.label } : { kind: 'Renamed', of: 'file', label: link.label, was: old.label };
  });
  return [...changes, ...removed.map((link): VersionChange => ({ kind: 'Removed', of: 'file', label: link.label }))];
}

function targetOf(link: NotifyLink): string {
  if ('path' in link) return link.path;
  return 'url' in link ? link.url : link.approval;
}

/** `now`, split at the words that weren't in `before`: what the two start and end with is the same. */
function addedWords(before: string, now: string): ChangedWords {
  const old = before.split(/(?<=\s)/u);
  const words = now.split(/(?<=\s)/u);
  const same = (a: string | undefined, b: string | undefined) => a !== undefined && a.trim() === b?.trim();
  let start = 0;
  while (start < words.length && same(words[start], old[start])) start += 1;
  let end = 0;
  while (end < words.length - start && end < old.length - start && same(words[words.length - 1 - end], old[old.length - 1 - end])) end += 1;
  return { before: words.slice(0, start).join(''), added: words.slice(start, words.length - end).join(''), after: end ? words.slice(-end).join('') : '' };
}

function changesSummary(changes: readonly VersionChange[]): string | undefined {
  const count = (of: VersionChange['of'], one: string) => {
    const total = new Set(changes.filter(change => change.of === of).map(change => change.label)).size;
    return total ? [`${total} ${one}${total === 1 ? '' : 's'}`] : [];
  };
  const parts = [...(changes.some(change => change.of === 'text') ? ['the wording'] : []), ...count('question', 'question'), ...count('option', 'option'), ...count('file', 'file')];
  return parts.length ? `Changed ${inWords(parts)}` : undefined;
}

function inWords(parts: readonly string[]): string {
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}
