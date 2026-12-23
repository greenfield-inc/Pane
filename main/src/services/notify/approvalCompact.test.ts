import { describe, expect, it } from 'vitest';
import { choiceForButton, compactText, cutAtWord, keepShorts } from '../../../../shared/approvalCompact';
import { FIXTURES, withAgentText } from '../../test/compactFixtures';

const choices = (...labels: string[]) => labels.map(label => ({ label }));

describe('compactText over the six real cards (V-F1)', () => {
  for (const [qn, fixture] of Object.entries(FIXTURES)) {
    it(`${qn} as posted gives the plan's cut-down text`, () => {
      const text = compactText(fixture.card);
      expect(text.headline).toEqual({ text: fixture.cut.headline, from: 'cut' });
      expect(text.subhead).toEqual({ text: fixture.cut.subhead, from: 'cut' });
      expect(text.words).toEqual(fixture.cut.words.map(word => ({ text: word, from: 'cut' })));
      expect(text.open).toBe(fixture.cut.open);
    });

    it(`${qn} with the agent's text returns it unchanged`, () => {
      const text = compactText(withAgentText(fixture));
      expect(text.headline).toEqual({ text: fixture.agent.headline, from: 'agent' });
      expect(text.subhead).toEqual({ text: fixture.agent.subhead, from: 'agent' });
      if (fixture.agent.words) expect(text.words).toEqual(fixture.agent.words.map(word => ({ text: word, from: 'agent' })));
      expect(text.open).toBe(fixture.cut.open);
    });
  }

  it('mixes the parts: the agent\'s headline with a cut-down subhead and words', () => {
    const text = compactText({ ...FIXTURES['Q-13'].card, compact: { headline: 'Merge the desktop launch animation?' } });
    expect(text.headline.from).toBe('agent');
    expect(text.subhead).toEqual({ text: 'CI green.', from: 'cut' });
    expect(text.words.map(word => word.from)).toEqual(['cut', 'cut', 'cut']);
  });

  it('has no subhead for a card with no subtitle', () => {
    expect(compactText({ title: 'Ship it?' }).subhead).toBeUndefined();
  });

  it('keeps a title that is only a Q-number readable', () => {
    expect(compactText({ title: 'Q-9' }).headline.text).toBe('Q-9');
  });

  it('falls back to the full label when two cut-down words would read the same', () => {
    const text = compactText({ title: 'Which?', choices: choices('Merge now, carefully', 'Merge now, fast') });
    expect(text.words.map(word => word.text)).toEqual(['Merge now, carefully', 'Merge now, fast']);
  });

  it('cuts at a word and marks the cut', () => {
    expect(cutAtWord('short', 40)).toBe('short');
    expect(cutAtWord('Pick a borderless glass direction for Pane', 40)).toBe('Pick a borderless glass direction for…');
  });
});

describe('choiceForButton (S-4)', () => {
  const q13 = withAgentText(FIXTURES['Q-13']);

  it('reads an agent\'s word as its choice, and a label as itself', () => {
    expect(choiceForButton(q13, 'Fix first')).toBe('Fix focus, then merge');
    expect(choiceForButton(q13, 'Fix focus, then merge')).toBe('Fix focus, then merge');
  });

  it('reads a cut-down word as its choice', () => {
    expect(choiceForButton(FIXTURES['Q-13'].card, 'Merge as is')).toBe('Merge #1848 as is');
  });

  it('names nothing for text that is no button', () => {
    expect(choiceForButton(q13, 'Ship')).toBeUndefined();
  });
});

describe('keepShorts (S-9)', () => {
  it('keeps a reworded choice\'s word, and takes a new one when given', () => {
    const before = withAgentText(FIXTURES['Q-13']).choices;
    const after = keepShorts(before, [
      { label: 'Merge #1848 as is' },
      { label: 'Fix focus first, then merge', was: 'Fix focus, then merge' },
      { label: 'Hold', short: 'Wait' },
    ]);
    expect(after.map(choice => choice.short)).toEqual(['Merge', 'Fix first', 'Wait']);
  });
});
