import { leadingQn } from './leadingQn';
import { ANSWER_HINT, submissionReply, wordsNext } from './approvalTalk';
import type { NotifyItem, NotifyReply, NotifyTalkEntry } from './types/notify';

/**
 * The lines Pane types into an asking or reading tab about an approval (`answer: Q-39 → Yes (by you)`,
 * `reply: Q-20 → "…" (by you)`, `closed: Q-1 (by you): …`). Main types them (notifyQueue); a chat
 * tab matches its messages against them so it can show Pane's line as Pane's, not the person's (T-133).
 */

/** One line: a newline in an answer would submit early, and a control character is a key press. */
export function oneLine(text: string): string {
  return text.replace(/\p{Cc}+/gu, ' ');
}

/** A tab's close line, for one close or several waiting for the same tab: `closed: Q-1, Q-2 (by you): <reason>`. */
export function closedLine(refs: readonly string[], tail: string): string {
  return oneLine(`closed: ${refs.join(', ')} ${tail}`);
}

/** How a close by the person ends: `(by you)`, with its reason when they gave one. */
export function closedTail(reason: string): string {
  return `(by you)${reason ? `: ${reason}` : ''}`;
}

/**
 * How a tab line names an approval: its Q-n, else its title in quotes (cut at 80 characters). A question
 * that already ended is named in full: its asker may have used the Q-n again for another question.
 */
export function askerRef(item: Pick<NotifyItem, 'title' | 'askedEarlier'>): string {
  const quoted = `"${item.title.length > 80 ? `${item.title.slice(0, 79)}…` : item.title}"`;
  return item.askedEarlier ? `earlier question ${quoted}` : leadingQn(item.title) ?? quoted;
}

/** Without a Q-n, a line names the item's id too, so its reader can pass it to --took and --update. */
export function idTag(item: Pick<NotifyItem, 'title' | 'id'>): string {
  return leadingQn(item.title) ? '' : ` [id ${item.id}]`;
}

const answeredBy = (item: NotifyItem) => (item.answeredBy?.by === 'autopilot' ? 'Autopilot' : item.answeredBy?.by === 'orchestrator' ? 'the orchestrator' : 'you');

/** The line a tab receives: `answer: Q-39 → Yes (by you)`. */
export function answerLine(item: NotifyItem): string {
  return `answer: ${askerRef(item)} → ${item.answerSummary ?? ''}${idTag(item)} (by ${answeredBy(item)})`;
}

/** The person changed their answer: `correction: Q-39 → No (by you)`. */
export function correctionLine(item: NotifyItem, summary: string): string {
  return `correction: ${askerRef(item)} → ${summary} (by you)`;
}

/** The card's answer, for an orchestrator that recorded another one. */
export function correctedAnswerLine(item: NotifyItem): string {
  return answerLine(item).replace(/^answer:/u, 'correction:');
}

/** What an asker reads for a question the person sent their answer without. */
export const NOT_ANSWERED = 'Not answered';

/** Picks in question order; one left unpicked reads "—", so each pick stays beside its own question. */
export function picksText(picks: readonly string[]): string {
  return picks.map(pick => pick || '—').join(' · ');
}

const pickedTag = (picks: readonly string[] | undefined) => (picks?.length ? ` (picked: ${picksText(picks)})` : '');

/** The line a reader receives: `reply: Q-20 → "…" (picked: Yes · One train) (by you)`. */
export function replyLine(item: NotifyItem, reply: NotifyReply): string {
  return `reply: ${askerRef(item)} → "${reply.text}"${pickedTag(reply.picks)}${idTag(item)} (by you)`;
}

/**
 * The line for the person's words on a card that stays open: `comment: Q-20 → "…" […] (by you)`. A
 * submission keeps `reply:`, which every agent already reads; what to do with it is in the brackets.
 */
export function wordsLine(item: NotifyItem, said: NotifyTalkEntry): string {
  return typedWords(item, said, submissionReply(item, said).text, wordsNext(item, said));
}

function typedWords(item: NotifyItem, said: NotifyTalkEntry, text: string, next: string): string {
  return `${said.submitted ? 'reply' : 'comment'}: ${askerRef(item)} → "${text}"${pickedTag(said.picks)}${idTag(item)} [${next}] (by you)`;
}

/** What a Pane approval line in a chat is, and what it says when its record gives every part of it. */
export interface PaneApprovalLine {
  kind: 'answer' | 'reply' | 'comment' | 'closed' | 'correction';
  /** Absent when the record can't account for the whole line: it is shown as typed. */
  said?: ApprovalLineSaid;
}

/** A line's parts for a chat to draw, taken from the approval's record and never cut out of the line. */
export interface ApprovalLineSaid {
  /** "You commented on". */
  lead: string;
  title: string;
  /** The person's words with their own line breaks, the answer, or the reason for a close. May be empty. */
  words: string;
  /** What was picked with a reply. */
  picked?: string;
  /** The approval to open; absent when the line names several. */
  itemId?: string;
}

const KINDS = ['answer', 'reply', 'comment', 'correction'] as const;
const LINE = /^(answer|reply|comment|correction): (Q-[0-9]+|(?:earlier question )?"[^\n]*?") → [^\n]*\(by [^\n()]+\)$/u;
// From the first quote to the last is one part, as titles can hold `", "`.
const CLOSED = /^closed: ((?:Q-[0-9]+, )*(?:Q-[0-9]+|"[^\n]*?"(?:, Q-[0-9]+)*)) \(by [^\n()]+\)/u;

/** Only the shape: a line shaped like Pane's proves nothing by itself (the person can type one). */
function lineKindOf(text: string): { kind: PaneApprovalLine['kind']; refs: string[] } | undefined {
  const line = LINE.exec(text);
  const kind = line ? KINDS.find(known => known === line[1]) : undefined;
  if (line && kind) return { kind, refs: [line[2]] };
  const closed = CLOSED.exec(text);
  return closed ? { kind: 'closed', refs: closed[1].split(', ') } : undefined;
}

/** The tabs Pane types an approval's lines into: the asker's, its reply's reader's, and the orchestrator that relayed it. */
export function typesInto(item: NotifyItem, panelId: string): boolean {
  return item.source.panelId === panelId || item.reply?.reader?.panelId === panelId || item.relayedBy?.panelId === panelId || (item.talk ?? []).some(said => said.reader?.panelId === panelId);
}

/** The text as typed: Pane's line is one line, so only the ends' whitespace may differ. */
const same = (a: string, b: string) => oneLine(a).trim() === oneLine(b).trim();

/** Whether `typed` carries these words of the person's. What follows them in brackets depends on when it was typed. */
function isWordsLine(item: NotifyItem, said: NotifyTalkEntry, typed: string): boolean {
  return said.by === undefined && typed.startsWith(oneLine(`${said.submitted ? 'reply' : 'comment'}: ${askerRef(item)} → "${said.text}`));
}

/** The item as its lines named it: under its title now and, since the agent can reword a card later, under each earlier one. */
function namings(item: NotifyItem): NotifyItem[] {
  // Another machine's item has that machine's id in front here, which its own lines don't.
  const prefix = `${item.machineId}:`;
  const id = item.id.startsWith(prefix) ? item.id.slice(prefix.length) : item.id;
  const titles = new Set([item.title, ...(item.versions ?? []).map(version => version.title)]);
  // A line that went out before its question ended has the Q-n, so such a card is known by both.
  const ended = item.askedEarlier ? [true as const, undefined] : [undefined];
  return [...titles].flatMap(title => ended.map(askedEarlier => ({ ...item, id, title, askedEarlier })));
}

type Spoken = Pick<ApprovalLineSaid, 'lead' | 'words' | 'picked'>;
const pickedPart = (picks: readonly string[] | undefined) => (picks?.length ? { picked: picksText(picks) } : null);

/** The parts of the line this talk entry was typed as; undefined unless they make up all of `typed`. */
function talkSaid(item: NotifyItem, said: NotifyTalkEntry, typed: string): Spoken | undefined {
  if (said.by !== undefined) return undefined;
  // Picks sent alone go with the comments still open at the time: the latest one, or it and some before it.
  const before = (item.talk ?? []).slice(0, (item.talk ?? []).indexOf(said)).filter(other => other.by === undefined && other.text).map(other => other.text);
  const texts = said.text ? [said.text] : ['', ...before.map((_, from) => before.slice(from).join('\n'))];
  // The bracket depends on what the card was then, so each one Pane writes counts.
  const nexts = [wordsNext(item, { ...said, picks: undefined }), wordsNext({ ...item, hardToUndo: true }, said)].flatMap(next => [next, next.replace(ANSWER_HINT, '')]);
  const words = texts.find(text => nexts.some(next => same(typedWords(item, said, text, next), typed)));
  return words === undefined ? undefined : { lead: said.submitted ? 'You replied to' : 'You commented on', words, ...pickedPart(said.picks) };
}

/** What the person (or whoever answered) said on this item, when `typed` is exactly that line. */
function spokenOn(item: NotifyItem, kind: PaneApprovalLine['kind'], typed: string): Spoken | undefined {
  const by = answeredBy(item);
  const answered = (line: string, verb: string) => (item.answerSummary !== undefined && same(line, typed)
    ? { lead: `${by[0].toUpperCase()}${by.slice(1)} ${verb}`, words: item.answerSummary } : undefined);
  switch (kind) {
    case 'answer': return answered(answerLine(item), 'answered');
    case 'correction': {
      const correction = item.corrections?.find(({ summary }) => same(correctionLine(item, summary), typed));
      return correction ? { lead: 'You corrected', words: correction.summary } : answered(correctedAnswerLine(item), 'corrected');
    }
    case 'reply':
    case 'comment': {
      const { reply } = item;
      if (reply && same(replyLine(item, reply), typed)) return { lead: 'You replied to', words: reply.text, ...pickedPart(reply.picks) };
      for (const said of item.talk ?? []) {
        const spoken = talkSaid(item, said, typed);
        if (spoken) return spoken;
      }
      return undefined;
    }
    case 'closed':
      return item.closed && same(closedLine([askerRef(item)], closedTail(item.closed.reason)), typed) ? { lead: 'You closed', words: item.closed.reason } : undefined;
  }
}

/** The parts of a close of several approvals. A title can hold a comma, so the names come from the records. */
function closedSaid(items: readonly NotifyItem[], typed: string): ApprovalLineSaid | undefined {
  for (const { closed } of items) {
    if (!closed) continue;
    const together = items.filter(item => item.closed?.reason === closed.reason);
    const refs = together.map(item => oneLine(askerRef(item)));
    const tail = oneLine(` ${closedTail(closed.reason)}`).trimEnd();
    const titles: string[] = [];
    let rest = typed.slice('closed: '.length);
    while (rest !== tail) {
      const at = refs.findIndex(ref => rest.startsWith(`${ref}, `) || rest === `${ref}${tail}`);
      if (at < 0) break;
      titles.push(together[at].title);
      rest = rest.slice(refs[at].length);
      if (rest !== tail) rest = rest.slice(2);
    }
    if (rest === tail && titles.length > 0) return { lead: 'You closed', title: titles.join(', '), words: closed.reason };
  }
  return undefined;
}

/** The line, when the records account for all of it; without its parts when they don't agree on which card it was. */
function wholeLine(kind: PaneApprovalLine['kind'], typed: string, items: readonly NotifyItem[]): PaneApprovalLine | undefined {
  const found = items.flatMap(item => {
    for (const named of namings(item)) {
      const spoken = spokenOn(named, kind, typed);
      if (spoken) return [{ ...spoken, title: named.title, itemId: item.id }];
    }
    return [];
  });
  if (found.length === 0) {
    const said = kind === 'closed' ? closedSaid(items, typed) : undefined;
    return said && { kind, said };
  }
  const [first, ...others] = found;
  if (others.length === 0) return { kind, said: first };
  // Two cards with one Q-n and the same words: which one was meant isn't known.
  return others.every(other => other.title === first.title) ? { kind, said: { ...first, itemId: undefined } } : { kind };
}

/**
 * A message typed into this tab that Pane's approval records vouch for: an approval this tab asks,
 * reads or relayed has the line's ref and the state it reports, and for an answer or a reply, the
 * exact text Pane types. Undefined for anything else, which stays the person's own message.
 */
export function paneApprovalLine(text: string, panelId: string, items: readonly NotifyItem[]): PaneApprovalLine | undefined {
  const typed = text.trim();
  const parsed = lineKindOf(typed);
  if (!parsed) return undefined;
  const { kind, refs } = parsed;
  const typedHere = approvalsTypedInto(items, panelId);
  const whole = wholeLine(kind, typed, typedHere);
  if (whole) return whole;
  // Vouched for, but not in every part: the line stays as typed.
  const id = /\[id ([^\]\s]+)\] \(by [^\n()]+\)/u.exec(typed)?.[1];
  const mine = typedHere.flatMap(namings).filter(item => !id || item.id === id);
  const named = (ref: string) => mine.filter(item => askerRef(item) === ref);
  const vouched = kind === 'reply' || kind === 'comment' ? named(refs[0]).some(item => (item.talk ?? []).some(entry => isWordsLine(item, entry, typed)))
    : kind === 'correction' ? named(refs[0]).some(item => (item.corrections?.length ?? 0) > 0 || item.reply?.fixed !== undefined || item.relayedBy !== undefined)
      : kind === 'closed' && refs.every(ref => named(ref).some(item => item.closed !== undefined || item.state === 'expired'));
  return vouched ? { kind } : undefined;
}

/** The approvals whose lines Pane types into this tab. */
export function approvalsTypedInto(items: readonly NotifyItem[], panelId: string): NotifyItem[] {
  return items.filter(item => typesInto(item, panelId));
}
