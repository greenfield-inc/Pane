import { describe, expect, it } from 'vitest';
import type { NotifyItem } from '../../../shared/types/notify';
import { personSent, splitAttached, withoutPaths } from '../../../shared/attachedFiles';

const kept = (name: string) => `/home/mara/.pane/files/pane-1_1766850000000_ab12cd/${name}`;

describe('splitAttached', () => {
  it('takes the attached files off a comment and leaves its words', () => {
    expect(splitAttached(`Like these.\n\nBoth.\n${kept('Header, wide.png')}\n${kept('brief.pdf')}`)).toEqual({ words: 'Like these.\n\nBoth.', files: [
      { path: kept('Header, wide.png'), name: 'Header, wide.png', image: true }, { path: kept('brief.pdf'), name: 'brief.pdf', image: false },
    ] });
    expect(splitAttached(kept('a.png')).words).toBe('');
  });

  it('gives a file Pane renamed a plain name, on every system', () => {
    expect(splitAttached('/home/mara/.pane/images/pane-1_2_1766850000000_ab12cd.jpeg').files[0]).toMatchObject({ name: 'Image.jpeg', image: true });
    expect(splitAttached('C:\\Users\\mara\\.pane\\files\\pane-1_1766850000000_ab12cd.pdf').files[0]).toMatchObject({ name: 'File.pdf', image: false });
    expect(splitAttached('C:\\Users\\mara\\.pane\\files\\pane-1_1766850000000_ab12cd\\a.png').files[0]).toMatchObject({ name: 'a.png', image: true });
  });

  it('takes them out from between comments read as one text', () => {
    expect(splitAttached(`One\n${kept('a.png')}\nTwo\n${kept('b.png')}`)).toMatchObject({ words: 'One\nTwo', files: [{ name: 'a.png' }, { name: 'b.png' }] });
  });

  it('takes them out of an answer, whose note stands in quotes after the pick', () => {
    const file = [{ name: 'a.png', path: kept('a.png') }];
    expect(splitAttached(`Approved — "Like this\n${kept('a.png')}"`)).toMatchObject({ words: 'Approved — "Like this"', files: file });
    expect(splitAttached(`Grid · List — "${kept('a.png')}"`)).toMatchObject({ words: 'Grid · List', files: file });
    expect(splitAttached(`Use — "fast" — "${kept('b.png')}\n${kept('a.png')}"`)).toMatchObject({ words: 'Use — "fast"', files: [{ name: 'b.png' }, { name: 'a.png' }] });
    expect(splitAttached('Approved — "Like this"')).toEqual({ words: 'Approved — "Like this"', files: [] });
  });

  it('is quoted in a line as its words, or its files’ names when it has none', () => {
    expect(withoutPaths(`Approved — "Like this\n${kept('a.png')}"`)).toBe('Approved — "Like this"');
    expect(withoutPaths(`${kept('a.png')}\n${kept('brief.pdf')}`)).toBe('a.png, brief.pdf');
    expect(withoutPaths('Ship it')).toBe('Ship it');
  });

  it.each([`Look at ${kept('a.png')} again`, '/home/mara/projects/files/header.png', 'files/pane-1_1766850000000_ab12cd/a.png', 'No files here.\n'])('leaves what the person typed as text: %s', text => {
    expect(splitAttached(text)).toEqual({ words: text, files: [] });
  });
});

describe('personSent', () => {
  const file = kept('a.png');
  const card = (next: Partial<NotifyItem>): NotifyItem => ({ id: 'n1', ui: 'options', title: 'Which one?', source: { name: 'api', agent: 'Claude' }, state: 'waiting', createdAt: 1, ...next });
  const talk = (text: string) => [{ id: 't1', at: 2, text }];
  const before = { version: 1, title: 'Which one?', at: 1 };
  const revised = (replied: string) => ({ asked: '', whatChanged: [], by: 'api', at: 3, replied });

  it.each<[string, Partial<NotifyItem>]>([
    ['a comment', { talk: talk(`Like this\n${file}`) }],
    ['a comment on an earlier version', { versions: [{ ...before, choices: [{ label: 'Red' }] }], revision: revised(file) }],
    ['an answer with a pick', { state: 'answered', choices: [{ label: 'Red' }], answerSummary: `Red — "${file}"`, answeredBy: { by: 'you' } }],
    ['a card whose context names it', { context: `See\n${file}`, talk: talk(file) }],
  ])('takes a file the person attached: %s', (_, next) => {
    expect(personSent(card(next), file)).toBe(true);
  });

  it.each<[string, Partial<NotifyItem>]>([
    ['a suggestion', { suggestions: [file], talk: talk(file) }],
    ['a suggestion with more words', { suggestions: [file], talk: talk(`${file}\nyes`) }],
    ['a suggestion joined with another comment', { suggestions: [file], revision: revised(`${file}\nand this`) }],
    ['the card’s title', { title: `Which?\n${file}`, talk: talk(`Which?\n${file}\nRed`) }],
    ['a question’s title', { questions: [{ title: `Color?\n${file}\nWhich`, choices: [{ label: 'Red' }] }], reply: { id: 'r1', at: 2, state: 'answer', text: `Color?\n${file}\nWhich → Red: darker` } }],
    ['a question’s option', { questions: [{ title: 'Color?', choices: [{ label: file }] }], answerSummary: file, answeredBy: { by: 'you' } }],
    ['an earlier version’s option', { versions: [{ ...before, choices: [{ label: file }] }], corrections: [{ summary: file, by: 'you', at: 3 }] }],
    ['an earlier version’s question', { versions: [{ ...before, questions: [{ title: file, choices: [{ label: 'Red' }] }] }], revision: revised(file) }],
  ])('never takes text the agent wrote: %s', (_, next) => {
    expect(personSent(card(next), file)).toBe(false);
  });
});
