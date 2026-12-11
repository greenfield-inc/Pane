import { describe, expect, it } from 'vitest';
import { choiceForButton, compactText, type CompactCard } from '../../../../shared/approvalCompact';
import { PaneError } from '../../../../shared/paneError';
import { assertSame, forAll, PROPERTY_TEST_TIMEOUT_MS, showText, type Rng } from '../../../../shared/testing/propertyTest';
import type { NotifyChoice, NotifySubQuestion } from '../../../../shared/types/notify';
import { assertCard, bareIds, checkCard, type CardFields } from './cardCheck';
import { assertCompact, compactWarnings } from './compactCheck';

// An approval card is refused for three mistakes only (a title over 160 characters or on two lines,
// two recommended options in one question, and buttons with no subtitle, no consequence and no
// page), and its small text for phones is one line within
// 40, 80 and 12 characters whoever wrote it. These hold both to cards of any shape.

const TEXT = [
  'Merge', 'the billing', 'migration', 'now', 'or', 'wait', 'so', '?', ': ', ', ', '. ', ' ', '  ', ' - ', ' (', ')', '(the login fix)',
  'Q-12: ', 'Q-7', '#123', 'F-8', 'a1b2c3d', '0f3e9a7c21', '/Users/dev/app/src/index.ts', 'src/app.ts', 'UTF-8', 'SHA-256',
  '🙂', '👩‍💻', 'e\u0301', 'Größe', '日本語', '\u00a0', '\t',
];
const BREAKS = ['\n', '\r', '\r\n'];
const codePoints = (text: string) => [...text].length;
const hasBreak = (text: string) => /[\r\n]/u.test(text);

function text(rng: Rng, max: number, breaks = 0): string {
  return rng.list(0, max, () => (rng.bool(breaks) ? rng.pick(BREAKS) : rng.pick(TEXT))).join('');
}

/** `count` choices with different labels, `recommended` of them marked. */
function choices(rng: Rng, count: number, recommended: number): NotifyChoice[] {
  const marked = new Set<number>();
  while (marked.size < Math.min(recommended, count)) marked.add(rng.int(0, count - 1));
  return Array.from({ length: count }, (_, index) => {
    const choice: NotifyChoice = { label: `${rng.pick(['Approve', 'Deny', 'Wait', 'Ship it', 'Postgres table', 'Keep Redis, for now'])}${text(rng, 3)} ${index}` };
    if (rng.bool(0.5)) choice.detail = text(rng, 6, 0.1);
    if (marked.has(index)) choice.recommended = true;
    return choice;
  });
}

function refusalCode(card: CardFields): string | undefined {
  try {
    assertCard(card);
    return undefined;
  } catch (error) {
    if (error instanceof PaneError) return error.code;
    throw error;
  }
}

describe('checkCard, for a card of any shape', () => {
  it('refuses a title past 160 characters or with a line break, two recommended options in a question, and a bare card, and nothing else', async () => {
    const refused = { title: 0, recommended: 0, bare: 0, none: 0 };
    await forAll({
      runs: 600,
      seed: 0xca4d,
      generate: (rng) => {
        // Short and long titles alike: up to about 300 characters.
        const title = text(rng, rng.pick([4, 12, 30, 60]), rng.pick([0, 0, 0, 0.03]));
        const mostRecommended = rng.pick([0, 1, 1, 1, 2, 3]);
        const asked: NotifySubQuestion[] = rng.bool(0.3)
          ? rng.list(1, 4, () => ({ title: text(rng, 8, 0.05), choices: choices(rng, rng.int(0, 8), rng.int(0, mostRecommended)) }))
          : [];
        const card: CardFields = { title, context: rng.bool(0.7) ? text(rng, 30, 0.1) : undefined, choices: choices(rng, rng.int(0, 8), rng.int(0, mostRecommended)) };
        if (asked.length > 0) card.questions = asked;
        return card;
      },
      show: card => showText(JSON.stringify(card)),
    }, (card) => {
      // Several questions replace the card's own choices.
      const questions = card.questions?.length ? card.questions.map(question => question.choices) : [card.choices ?? []];
      // Buttons with nothing to decide from: no subtitle and no consequence (these cards have no page).
      const buttons = Boolean(card.questions?.length || card.choices?.length);
      const bare = buttons && !card.context?.trim() && !questions.some(asked => asked.some(choice => choice.detail?.trim()));
      const expected = hasBreak(card.title) || codePoints(card.title) > 160
        ? 'ERR_NOTIFY_TITLE'
        : questions.some(asked => asked.filter(choice => choice.recommended).length > 1) ? 'ERR_NOTIFY_RECOMMENDED'
          : bare ? 'ERR_NOTIFY_BARE' : undefined;
      const check = checkCard(card);
      assertSame(check.refusal?.code, expected, 'the refusal');
      assertSame(refusalCode(card), expected, 'what assertCard throws');
      if (check.refusal) assertSame(check.warnings, [], 'the warnings beside a refusal');
      refused[expected === 'ERR_NOTIFY_TITLE' ? 'title' : expected === 'ERR_NOTIFY_RECOMMENDED' ? 'recommended' : expected ? 'bare' : 'none'] += 1;
    });
    // The cards did land on every side of the rules.
    expect(Math.min(refused.title, refused.recommended, refused.none)).toBeGreaterThan(40);
    expect(refused.bare).toBeGreaterThan(5);
  }, PROPERTY_TEST_TIMEOUT_MS);
});

interface CompactCase {
  card: CompactCard;
  broken: boolean;
}

/** A card Pane would post, with its small text left to Pane, written well by the agent, or written badly (`broken`). */
function compactCase(rng: Rng): CompactCase {
  const title = `${rng.pick(['', 'Q-12: ', 'Q-7 '])}${text(rng, 14)}`.slice(0, 160);
  const count = rng.int(0, 8);
  const card: CompactCard = { title, choices: choices(rng, count, 1) };
  if (rng.bool(0.8)) card.context = text(rng, 40, 0.1);
  if (rng.bool(0.2)) card.questions = rng.list(2, 4, () => ({ title: text(rng, 6), choices: choices(rng, rng.int(2, 4), 1) }));
  let broken = false;
  /** One line within `max`, or one of the three ways a field breaks the rule. */
  const field = (max: number): string => {
    const good = `${rng.pick(['Merge', 'Ship', 'Wait', 'OK'])}${text(rng, 4)}`.replace(/\s+/gu, ' ').trim();
    if (rng.bool(0.8)) return [...good].slice(0, max).join('').trim();
    broken = true;
    return rng.pick([' ', '', `${good}\n${good}`, `${good}\rmore`, 'x'.repeat(max + 1), '🙂'.repeat(max + 1)]);
  };
  if (rng.bool(0.5)) card.compact = { headline: field(40) };
  if (rng.bool(0.4)) card.compact = { ...card.compact, subhead: field(80) };
  // Several questions replace the card's own choices, so only theirs are read.
  for (const choice of card.questions?.flatMap(question => question.choices) ?? card.choices ?? []) {
    if (rng.bool(0.3)) choice.short = field(12);
  }
  return { card, broken };
}

describe('a card\'s small text, for a card of any shape', () => {
  it('is refused when the agent\'s own breaks a limit, and otherwise is one line within 40, 80 and 12 characters, each button naming its own choice', async () => {
    const seen = { refused: 0, cut: 0, agent: 0 };
    await forAll({ runs: 500, seed: 0xc0a9, generate: compactCase, show: value => showText(JSON.stringify(value)) }, ({ card, broken }) => {
      let refused = false;
      try {
        assertCompact(card);
      } catch (error) {
        if (!(error instanceof PaneError) || error.code !== 'ERR_NOTIFY_COMPACT') throw error;
        refused = true;
      }
      if (broken) assertSame(refused, true, 'a field past its limit, empty or on two lines was refused');
      seen.refused += refused ? 1 : 0;
      // A refused card is never shown. Two of the agent's own words can also clash; that refusal is its own rule.
      if (refused) return;

      const small = compactText(card);
      const oneLine = (part: string, max: number, what: string) => {
        assertSame(hasBreak(part), false, `a line break in ${what} ${showText(part)}`);
        assertSame(codePoints(part) <= max, true, `${what} ${showText(part)} is within ${max} characters`);
      };
      oneLine(small.headline.text, 40, 'the headline');
      assertSame(small.headline.text.trim() !== '' || card.title.trim() === '', true, 'a title with words gives a headline with words');
      if (small.subhead) {
        oneLine(small.subhead.text, 80, 'the subhead');
        assertSame(small.subhead.text.trim() !== '', true, 'the subhead has words');
      }
      seen[small.headline.from] += 1;

      const asked = card.choices ?? [];
      if (card.questions?.length) {
        assertSame([small.words, small.open], [[], `Open · ${card.questions.length} questions`], 'several questions open the card instead of showing buttons');
        return;
      }
      assertSame(small.open, asked.length > 2 ? `Open · ${asked.length} choices` : null, 'the Open label');
      assertSame(small.words.length, asked.length, 'one button word per choice');
      small.words.forEach((word, index) => {
        // A cut-down word that would read as another choice falls back to its own label, whatever its length.
        if (word.from === 'agent' || word.text !== asked[index].label) oneLine(word.text, 12, `the button word of "${asked[index].label}"`);
        assertSame(choiceForButton(card, word.text), asked[index].label, `the choice the button "${word.text}" answers for`);
        assertSame(choiceForButton(card, asked[index].label), asked[index].label, 'the choice its own label answers for');
      });
      assertSame(new Set(small.words.map(word => word.text)).size, asked.length, 'different words on every button');
      compactWarnings(card);
    });
    expect(Math.min(seen.refused, seen.cut, seen.agent)).toBeGreaterThan(50);
  }, PROPERTY_TEST_TIMEOUT_MS);
});

describe('bareIds', () => {
  const STANDARDS = ['UTF-8', 'SHA-256', 'ISO-8601', 'AES-128', 'RSA-2048', 'MD-5', 'ES-2021', 'GPT-4', 'TLS-1.3', 'HTTP-2', 'COVID-19', 'utf-8', 'sha-256', 'x-1'];
  const IDS = ['#1698', 'F-8', 'Q-12', 'PANE-515', 'D-342.2'];
  const WORDS = ['merge', 'ship', 'the', 'encoding', 'check', 'with', 'after', 'and'];
  const DESCRIBED = [' (the login fix)', ': login', ' — login timeout', ', the login fix', ' - login'];

  it('takes a standard\'s name for no id, finds an id left unexplained, and passes one explained beside it', async () => {
    await forAll({
      runs: 400,
      seed: 0xba4e,
      generate: rng => ({
        before: rng.list(0, 6, () => rng.pick([...WORDS, ...STANDARDS])).join(' '),
        id: rng.pick(IDS),
        described: rng.bool() ? rng.pick(DESCRIBED) : '',
        after: rng.list(0, 6, () => rng.pick([...WORDS, ...STANDARDS])).join(' '),
      }),
    }, ({ before, id, described, after }) => {
      assertSame(bareIds(`${before} ${after}`), [], 'ids among words and standards');
      assertSame(bareIds(`${before} ${id}${described} ${after}`.trim()), described ? [] : [id], `the bare ids around ${id}${described}`);
    });
  }, PROPERTY_TEST_TIMEOUT_MS);

  it('checks a card and cuts its small text in time that grows with the text, however the text repeats', () => {
    const repeats = 2_000;
    const run = 12_000;
    const hostile = [
      `items ${'1, '.repeat(repeats)}`, `items 1${' and 1'.repeat(repeats)} and`, 'A-1.'.repeat(repeats), `A-1${'.1'.repeat(repeats)}x`,
      `${'('.repeat(repeats)}#1${' (a'.repeat(repeats)}`, `#1${' '.repeat(run)}x`, `F-8${' '.repeat(run)}(${'ab '.repeat(repeats)}`,
      ` /${'a/'.repeat(repeats)}`, ' ./'.repeat(repeats), `${'a'.repeat(41)} `.repeat(repeats / 40), `a${' '.repeat(run)}x`, `a${' ,;:.-'.repeat(repeats)}`,
      `${'('.repeat(run)})${'('.repeat(run)}`, '. '.repeat(repeats), `${' '.repeat(run)}Q-${'1'.repeat(run)}${' '.repeat(run)}x`,
    ];
    const started = performance.now();
    for (const long of hostile) {
      bareIds(long);
      const card = { title: 'Merge the billing migration now?', context: long, choices: [{ label: long, detail: long }, { label: 'Wait' }], compact: { headline: long, subhead: long } };
      checkCard(card);
      compactText({ ...card, title: long, compact: undefined });
      compactWarnings(card);
    }
    // A subtitle with a run of spaces this long took 5 s to cut before each step read the text once; all of these now take a fraction of one.
    expect(performance.now() - started).toBeLessThan(3_000);
  }, PROPERTY_TEST_TIMEOUT_MS);
});
