import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { NotifyItem } from '@shared/types/notify';

import { ownWordsBox, strandedWords } from '@/features/approvals/answerInPlace';

vi.mock('react', async () => (await import('@/testing/miniReact')).miniReact.hooks);
vi.mock('@/daemon', () => ({ useDaemon: () => ({ profile: { id: 'host-1' } }) }));
vi.mock('@/features/composer/composerDrafts', async () => {
  const { DraftStore } = await import('@/features/composer/draftStore');
  const saved = new Map<string, string>();
  return { composerDraftStore: new DraftStore({ read: key => saved.get(key) ?? '', write: (key, text) => void saved.set(key, text) }) };
});

const { askCard, cardIsOpen, restoreSentDraft, setBoxText, startLanding, addPath, addWords, useApprovalReply } = await import('./replyDrafts');

let count = 0;
let item: NotifyItem;
let box: string;
const reply = () => useApprovalReply(item);

beforeEach(() => {
  item = { id: `q-${++count}`, ui: 'approve', title: 'Run the migration?', state: 'waiting', createdAt: 1, source: { name: 'lead', agent: 'Claude' } };
  box = ownWordsBox(item, 0);
});

it('sends only what came last, a pick or words, in either order', () => {
  setBoxText(reply().card, box, 'No, staging is down', 0);
  reply().pick(0, 'Approve');
  expect(reply().read().answer).toEqual({ picks: ['Approve'] });
  // The words come back when the pick is taken off, and typing more of them takes the next pick off.
  reply().pick(0, '');
  expect(reply().read().answer).toEqual({ picks: [''], text: 'No, staging is down' });
  reply().pick(0, 'Approve');
  setBoxText(reply().card, box, 'No, wait', 0);
  expect(reply().read().answer).toEqual({ picks: [''], text: 'No, wait' });
});

it('closes a card once its question stops waiting, but never an Override', () => {
  const { card } = reply();
  expect(cardIsOpen('host-1', card, [item])).toBe(true);
  expect(cardIsOpen('host-1', card, [{ ...item, state: 'answered' }])).toBe(false);
  // A file for a question about the card is the same card's, and stops with it.
  expect(cardIsOpen('host-1', askCard(card), [item])).toBe(true);
  expect(cardIsOpen('host-1', askCard(card), [{ ...item, state: 'answered' }])).toBe(false);
  expect(cardIsOpen('host-1', card, [])).toBe(false);
  expect(cardIsOpen('host-1', useApprovalReply(item, true).card, [])).toBe(true);
});

it('keeps the pick under a note, and when nothing was typed', () => {
  reply().pick(0, 'Approve');
  setBoxText(reply().card, box, '', 0);
  setBoxText(reply().card, 'reply', 'after lunch');
  expect(reply().read().answer).toEqual({ picks: ['Approve'], text: 'after lunch' });
});

describe('an open question reworded after its reply was written', () => {
  const reword = () => { item = { ...item, title: 'Delete the old table on production?', version: 2 }; };
  const was = 'Run the migration?';
  const type = (text: string) => setBoxText(reply().card, 'reply', text, undefined, item.title);
  beforeEach(() => { item = { ...item, ui: 'ask', title: was, suggestions: ['Monday'] }; });

  it('holds the words, whole, until they are kept or edited', () => {
    type('Yes, go ahead');
    expect(reply().read().answer).toEqual({ picks: [], text: 'Yes, go ahead' });
    reword();
    expect(reply()).toMatchObject({ changed: true, canSend: false, text: 'Yes, go ahead' });
    expect(reply().read().answer).toBeNull();
    reply().keep();
    expect(reply()).toMatchObject({ changed: false, canSend: true, text: 'Yes, go ahead' });
    item = { ...item, title: 'Delete every table?' };
    expect(reply().canSend).toBe(false);
    type('Yes, go ahead, but only the old one');
    expect(reply()).toMatchObject({ changed: false, canSend: true });
  });

  it('holds a suggestion too, and sends one tapped for the new title while the old words wait behind it', () => {
    type('Yes');
    reply().suggest('Monday');
    reword();
    expect(reply()).toMatchObject({ changed: true, canSend: false });
    reply().suggest('Monday');
    expect(reply()).toMatchObject({ changed: false, canSend: true, text: 'Monday' });
    reply().suggest('');
    expect(reply()).toMatchObject({ changed: true, canSend: false, text: 'Yes' });
  });
});

/*
 * Every order of: what stands when a recording or a file starts, what happens while it is on its way, and
 * how it ends. A row says what Send would then send; `null` is nothing, `held` a reply that waits for the
 * person because its question was reworded. Whatever a row doesn't send must still be there to see.
 */
const PATH = '/pane/a.png';
const APPROVE = { picks: ['Approve'] };
const DENY = { picks: ['Deny'] };
const own = (text: string) => ({ picks: [''], text });
const said = (text: string) => ({ picks: [], text });
type Sends = object | null | 'held';
type Ends = [words: Sends, file: Sends, nothing: Sends];
const retitle = (title: string) => {
  const { versions = [], ...now } = item;
  // SAFETY: a version carries what an item asked then; these are the fields read from it.
  item = { ...now, title, version: (item.version ?? 1) + 1, versions: [...versions, { ...now, version: item.version ?? 1 }] as unknown as NotifyItem['versions'] };
};
const OLD = 'Run the migration?';
const NEW = 'Delete the old table on production?';

/** Own words for an option question, or the reply of an open one, typed as the composer and the full approval do. */
const typeNow = (text: string) => (item.ui === 'ask' ? setBoxText(reply().card, 'reply', text, undefined, item.title) : setBoxText(reply().card, ownWordsBox(item, 0), text, 0));
const begin = () => startLanding(item.ui === 'ask' ? { card: reply().card, box: 'reply', asked: item.title } : { card: reply().card, box: ownWordsBox(item, 0), replaces: 0 }, () => item);
const sends = (): Sends => (reply().changed ? 'held' : reply().read().answer);

/** Everything typed or landed is in the answer, shown to copy, held, or back once the pick or suggestion in front is taken off. */
function expectAllThere(texts: string[]) {
  const shown = () => JSON.stringify([reply().read().answer, reply().text, strandedWords(item, reply().draft)]);
  const front = shown();
  if (item.ui === 'ask') reply().suggest('');
  else reply().pick(0, '');
  const behind = shown();
  for (const text of texts) expect(front + behind).toContain(text);
}

const MEANWHILE: Record<string, { run: () => void; text?: string }> = {
  'nothing': { run: () => undefined },
  'a new pick': { run: () => void reply().pick(0, 'Deny') },
  'a pick and back': { run: () => { reply().pick(0, 'Deny'); reply().pick(0, ''); } },
  'a new suggestion': { run: () => reply().suggest('Tuesday') },
  'the suggestion off': { run: () => reply().suggest('') },
  'typing': { run: () => typeNow('No'), text: 'No' },
  'typing, cleared': { run: () => { typeNow('No'); typeNow(''); } },
  'a new title': { run: () => retitle(NEW) },
  'a title and back': { run: () => { retitle(NEW); retitle(OLD); } },
};
const STARTS: Record<string, { run: () => void; text?: string }> = {
  'nothing': { run: () => undefined },
  'a pick': { run: () => void reply().pick(0, 'Approve') },
  'a pick over words': { run: () => { typeNow('older'); reply().pick(0, 'Approve'); }, text: 'older' },
  'a suggestion': { run: () => reply().suggest('Monday') },
  'a suggestion over words': { run: () => { typeNow('older'); reply().suggest('Monday'); }, text: 'older' },
  'typed words': { run: () => typeNow('older'), text: 'older' },
};

const OPTIONS: Record<string, Record<string, Ends>> = {
  'nothing': {
    'nothing': [own('hello'), own(PATH), null],
    'a new pick': [DENY, DENY, DENY],
    'a pick and back': [own('hello'), own(PATH), null],
    'typing': [own('No hello'), own(`No\n${PATH}`), own('No')],
    'typing, cleared': [own('hello'), own(PATH), null],
    'a new title': [null, null, null],
    'a title and back': [own('hello'), own(PATH), null],
  },
  'a pick': {
    'nothing': [own('hello'), own(PATH), APPROVE],
    'a new pick': [DENY, DENY, DENY],
    'a pick and back': [own('hello'), own(PATH), null],
    'typing': [own('No hello'), own(`No\n${PATH}`), own('No')],
    'typing, cleared': [own('hello'), own(PATH), APPROVE],
    'a new title': [null, null, null],
    'a title and back': [own('hello'), own(PATH), APPROVE],
  },
  'a pick over words': {
    'nothing': [own('older hello'), own(`older\n${PATH}`), APPROVE],
    'a new pick': [DENY, DENY, DENY],
    'a pick and back': [own('older hello'), own(`older\n${PATH}`), own('older')],
    'typing': [own('No hello'), own(`No\n${PATH}`), own('No')],
    'typing, cleared': [own('hello'), own(PATH), APPROVE],
    'a new title': [null, null, null],
    'a title and back': [own('older hello'), own(`older\n${PATH}`), APPROVE],
  },
  'typed words': {
    'nothing': [own('older hello'), own(`older\n${PATH}`), own('older')],
    'a new pick': [DENY, DENY, DENY],
    'a pick and back': [own('older hello'), own(`older\n${PATH}`), own('older')],
    'typing': [own('No hello'), own(`No\n${PATH}`), own('No')],
    'typing, cleared': [own('hello'), own(PATH), null],
    'a new title': [null, null, null],
    'a title and back': [own('older hello'), own(`older\n${PATH}`), own('older')],
  },
};
const OPEN: Record<string, Record<string, Ends>> = {
  'nothing': {
    'nothing': [said('hello'), said(PATH), null],
    'a new suggestion': [said('Tuesday'), said('Tuesday'), said('Tuesday')],
    'typing': [said('No hello'), said(`No\n${PATH}`), said('No')],
    'typing, cleared': [said('hello'), said(PATH), null],
    'a new title': ['held', 'held', null],
    'a title and back': [said('hello'), said(PATH), null],
  },
  'a suggestion': {
    'nothing': [said('Monday hello'), said(`Monday\n${PATH}`), said('Monday')],
    'a new suggestion': [said('Tuesday'), said('Tuesday'), said('Tuesday')],
    'the suggestion off': [said('hello'), said(PATH), null],
    'typing': [said('No hello'), said(`No\n${PATH}`), said('No')],
    'typing, cleared': [said('hello'), said(PATH), null],
    'a new title': ['held', 'held', 'held'],
    'a title and back': [said('Monday hello'), said(`Monday\n${PATH}`), said('Monday')],
  },
  'a suggestion over words': {
    'nothing': [said('Monday hello'), said(`Monday\n${PATH}`), said('Monday')],
    'a new suggestion': [said('Tuesday'), said('Tuesday'), said('Tuesday')],
    'the suggestion off': [said('older hello'), said(`older\n${PATH}`), said('older')],
    'typing': [said('No hello'), said(`No\n${PATH}`), said('No')],
    'typing, cleared': [said('hello'), said(PATH), null],
    'a new title': ['held', 'held', 'held'],
    'a title and back': [said('Monday hello'), said(`Monday\n${PATH}`), said('Monday')],
  },
  'typed words': {
    'nothing': [said('older hello'), said(`older\n${PATH}`), said('older')],
    'a new suggestion': [said('Tuesday'), said('Tuesday'), said('Tuesday')],
    'typing': [said('No hello'), said(`No\n${PATH}`), said('No')],
    'typing, cleared': [said('hello'), said(PATH), null],
    'a new title': ['held', 'held', 'held'],
    'a title and back': [said('older hello'), said(`older\n${PATH}`), said('older')],
  },
};

describe.each([['a question with options', 'approve', OPTIONS], ['an open question', 'ask', OPEN]] as const)('on %s', (_name, ui, table) => {
  beforeEach(() => { item = { ...item, ui, title: OLD, ...(ui === 'ask' ? { suggestions: ['Monday', 'Tuesday'] } : {}) }; });
  const rows = Object.entries(table).flatMap(([start, orders]) => Object.entries(orders).flatMap(([meanwhile, ends]) => (['words', 'a file', 'nothing'] as const).map((end, at) => ({ start, meanwhile, end, sent: ends[at] }))));
  it.each(rows)('starts with $start, then $meanwhile, and $end lands', ({ start, meanwhile, end, sent }) => {
    STARTS[start].run();
    const landing = begin();
    MEANWHILE[meanwhile].run();
    if (end === 'words') landing.land(addWords('hello'));
    else if (end === 'a file') landing.land(addPath(PATH));
    else landing.end();
    expect(sends()).toEqual(sent);
    const replaced = meanwhile.startsWith('typing') && !start.startsWith('a suggestion over');
    expectAllThere([end === 'words' ? 'hello' : end === 'a file' ? PATH : '', MEANWHILE[meanwhile].text ?? '', replaced ? '' : STARTS[start].text ?? '']);
  });
});

describe('two on their way for one question', () => {
  const two = () => [begin(), begin()];
  it('puts the pick back only once neither brought anything', () => {
    reply().pick(0, 'Approve');
    const [first, second] = two();
    first.end();
    expect(sends()).toBeNull();
    second.end();
    expect(sends()).toEqual(APPROVE);
  });

  it('keeps it off when either did, in either order', () => {
    for (const order of [[0, 1], [1, 0]]) {
      typeNow('');
      reply().pick(0, 'Approve');
      const both = two();
      both[order[0]].end();
      both[order[1]].land(addPath(PATH));
      expect(sends()).toEqual(own(PATH));
    }
  });

  it('puts back a pick made between them when the second brings nothing, whatever the first does', () => {
    for (const firstLands of [true, false]) for (const firstEnds of [true, false]) {
      typeNow('');
      reply().pick(0, 'Approve');
      const first = begin();
      reply().pick(0, 'Deny');
      const second = begin();
      const endFirst = () => (firstLands ? first.land(addPath(PATH)) : first.end());
      if (firstEnds) endFirst();
      second.end();
      if (!firstEnds) endFirst();
      expect(sends()).toEqual(DENY);
    }
  });

  it('adds to a suggestion what was started after it, and keeps apart what was started before, in either order', () => {
    for (const order of [[0, 1], [1, 0]]) {
      item = { ...item, id: `q-${++count}`, ui: 'ask', suggestions: ['Monday', 'Tuesday'] };
      typeNow('older');
      const first = begin();
      reply().suggest('Monday');
      const second = begin();
      const land = [() => first.land(addPath('/first')), () => second.land(addPath('/second'))];
      for (const at of order) land[at]();
      expect(sends()).toEqual(said('Monday\n/second'));
      expect(strandedWords(item, reply().draft)).toMatchObject([{ text: 'older\n/first', why: 'You wrote this before you tapped a suggestion.' }]);
      // Another suggestion sets all of it aside, and taking that off brings all of it back.
      reply().suggest('Tuesday');
      expect(sends()).toEqual(said('Tuesday'));
      reply().suggest('');
      expect(sends()).toEqual(said('older\n/first\nMonday\n/second'));
    }
  });
});

it('treats a suggestion tapped off and on again as a new one', () => {
  item = { ...item, ui: 'ask', suggestions: ['Monday'] };
  reply().suggest('Monday');
  const landing = begin();
  reply().suggest('');
  reply().suggest('Monday');
  landing.land(addWords('hello'));
  expect(sends()).toEqual(said('Monday'));
  reply().suggest('');
  expect(sends()).toEqual(said('hello'));
});

it('lets Retry take off the pick its failure put back, but never one the person made', () => {
  reply().pick(0, 'Approve');
  const landing = begin();
  landing.end();
  expect(sends()).toEqual(APPROVE);
  landing.again();
  expect(sends()).toBeNull();
  landing.end();
  expect(sends()).toEqual(APPROVE);
  reply().pick(0, 'Deny');
  landing.again();
  landing.land(addPath(PATH));
  expect(sends()).toEqual(DENY);
  reply().pick(0, '');
  expect(sends()).toEqual(own(PATH));
});

it('leaves the pick on a reworded question alone when a file for the old one is retried', () => {
  reply().pick(0, 'Approve');
  const landing = begin();
  landing.end();
  retitle(NEW);
  reply().pick(0, 'Deny');
  landing.again();
  landing.land(addPath(PATH));
  expect(sends()).toEqual(DENY);
  expect(strandedWords(item, reply().draft)).toMatchObject([{ text: PATH }]);
});

it('keeps a pick made on another question while one was put back', () => {
  const choices = [{ label: 'Yes' }, { label: 'No' }];
  item = { ...item, ui: 'options', title: 'Ship it?', questions: [{ title: 'Merge?', choices }, { title: 'Announce it?', choices }] };
  reply().pick(0, 'Yes');
  const landing = begin();
  retitle('Ship it today?');
  reply().pick(1, 'No');
  landing.end();
  expect(sends()).toEqual({ picks: ['Yes', 'No'] });
});

it('gives back on Undo what was sent, with what landed since behind or after it', () => {
  typeNow('older');
  reply().pick(0, 'Approve');
  const { sent } = reply().read();
  reply().clear(sent);
  const landing = begin();
  landing.land(addPath(PATH));
  restoreSentDraft('host-1', item.id);
  expect(sends()).toEqual(APPROVE);
  reply().pick(0, '');
  expect(sends()).toEqual(own(`older\n${PATH}`));
});

it('keeps a draft changed while its answer was on its way', () => {
  reply().pick(0, 'Approve');
  const { sent } = reply().read();
  const landing = begin();
  reply().clear(sent);
  landing.end();
  expect(sends()).toEqual(APPROVE);
});

it('adds to what was typed over a suggestion tapped since', () => {
  item = { ...item, ui: 'ask', suggestions: ['Monday'] };
  const landing = begin();
  reply().suggest('Monday');
  typeNow('Monday at noon');
  landing.land(addWords('please'));
  expect(sends()).toEqual(said('Monday at noon please'));
});

it('gives back an open question’s reply on Undo, with what landed since after it', () => {
  item = { ...item, ui: 'ask' };
  typeNow('older');
  const { sent } = reply().read();
  const landing = begin();
  reply().clear(sent);
  landing.land(addPath(PATH));
  restoreSentDraft('host-1', item.id);
  expect(sends()).toEqual(said(`older\n${PATH}`));
});

describe('the full approval changes the same draft while something is on its way', () => {
  // Its boxes type with no question to take a pick off: a picked question shows no box for own words there.
  const typeInFull = (text: string) => setBoxText(reply().card, item.ui === 'ask' ? 'reply' : ownWordsBox(item, 0), text, undefined, item.ui === 'ask' ? item.title : undefined);

  it('keeps words typed there, and adds what lands to them', () => {
    reply().pick(0, 'Approve');
    const [file, recording] = [begin(), begin()];
    typeInFull('No');
    recording.end();
    file.land(addPath(PATH));
    expect(sends()).toEqual(own(`No\n${PATH}`));
  });

  it('does not put an old pick in front of words typed there', () => {
    reply().pick(0, 'Approve');
    const landing = begin();
    typeInFull('No');
    landing.end();
    expect(sends()).toEqual(own('No'));
  });

  it('sends a note typed there with the pick that goes back', () => {
    reply().pick(0, 'Approve');
    const landing = begin();
    setBoxText(reply().card, 'reply', 'after lunch');
    landing.end();
    expect(sends()).toEqual({ picks: ['Approve'], text: 'after lunch' });
  });

  it('keeps what is typed there on an open question, and holds what lands for its old title', () => {
    item = { ...item, ui: 'ask', suggestions: ['Monday'] };
    const landing = begin();
    retitle(NEW);
    typeInFull('No');
    landing.land(addPath(PATH));
    expect(sends()).toBe('held');
    expect(reply().text).toBe(`No\n${PATH}`);
    reply().keep();
    expect(sends()).toEqual(said(`No\n${PATH}`));
  });
});
