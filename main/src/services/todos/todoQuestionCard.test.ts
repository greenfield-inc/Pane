import { describe, expect, it } from 'vitest';
import type { CardFiles } from '../notify/cardAdmit';
import { clipText, hasCardFields, shortTitle, todoQuestionCard } from './todoQuestionCard';

/** No files on this disk: a card that names none is never refused for one. */
const NO_FILES: CardFiles = { kind: () => undefined, home: '/home/nobody' };

/** The T-63 question from the bug report (Nov 29): a 900-character paragraph listing (a)/(b)/(c). */
const QUESTION = "Scope/approach finding from the Codex review of #1740 (T-83 P1, F-2, Must-Fix). P1 bundles Agent Farm 0.3.0 for everyone, which isn't gated by the switch, since it's the package Pane ships. On a Mac with no agent-farm on PATH, main today falls back to Pane's bundled 0.2.34, so an old profile name like greenfield/free-range still works there. On 0.3.0 the old names are gone (T-83 D8: no aliases, no compatibility), so with Profiles OFF that fallback now fails. 'Off = main' (D-474) doesn't hold for that case. Options: (a) RECOMMENDED: accept it as an explicit D-474 exception, consistent with T-83 D8. With Profiles off, a chat that asks for a retired name gets a clear error naming the new profiles (orchestrator, business, seo) and the fix; the release notes say so. (b) Ship both: keep 0.2.34 bundled for the Profiles-off fallback, alongside 0.3.0. That's larger, with two copies to maintain, and against D8's simplicity. (c) Gate the bump itself behind the switch: off keeps 0.2.34, on uses 0.3.0. That's the same cost as (b) plus switching logic. Please settle with the person.";
const ESCALATION = "Scope finding F-2 on #1740, a Must-Fix. Pane will ship Agent Farm 0.3.0 for everyone, with or without the Profiles switch. On a Mac with no agent-farm of its own, main today falls back to Pane's bundled 0.2.34, so old profile names like greenfield/free-range still work there. In 0.3.0 those names are gone (D-486: no backwards compatibility), so with Profiles off, a Session asking for an old name fails. That breaks 'off = main' (D-474). This is the person's call, because it bends D-474.";
const CHOICES = [
  { label: 'Accept as an exception to D-474 (Profiles off keeps main as it is)', detail: 'A retired name gets a clear error naming the new profiles; release notes say so.', recommended: true },
  { label: 'Bundle 0.2.34 and 0.3.0', detail: 'Larger, with two copies to maintain.' },
  { label: 'Gate the upgrade behind the switch', detail: 'The same cost, plus switching logic.' },
];

describe('to-do question cards (T-147)', () => {
  it('turns a bare escalation into a short title, a short subtitle and the full text in the Explainer', () => {
    const card = todoQuestionCard({ question: QUESTION, escalation: { by: 'Pane Development orchestrator', text: ESCALATION }, files: NO_FILES });
    expect(card.title).toBe('Scope/approach finding from the Codex review of #1740 (T-83 P1, F-2, Must-Fix)');
    expect([...card.title].length).toBeLessThanOrEqual(100);
    expect(card.title).not.toMatch(/\n/);
    expect(card.context).toBe("Pane Development orchestrator couldn't settle it: Scope finding F-2 on #1740, a Must-Fix");
    expect([...(card.context ?? '')].length).toBeLessThanOrEqual(240);
    expect(card.summarySections).toEqual([
      { heading: 'The question', text: QUESTION },
      { heading: "Why Pane Development orchestrator couldn't settle it", text: ESCALATION },
    ]);
    expect(card.choices).toBeUndefined();
    expect(card.warnings).toEqual([expect.stringContaining('Pass --title, --context and --choices')]);
  });

  it('makes the escalation’s own fields the card, with its buttons, and still puts the full text in the Explainer', () => {
    const card = { title: 'Ship Agent Farm 0.3.0 to everyone, breaking old profile names with Profiles off?', context: 'Old names fail on 0.3.0, which bends D-474 (off = main).', choices: CHOICES };
    const built = todoQuestionCard({ question: QUESTION, card, escalation: { by: 'Pane Development orchestrator', text: ESCALATION }, files: NO_FILES });
    expect(built).toMatchObject({ title: card.title, context: card.context, choices: CHOICES });
    expect(built.summarySections.map(section => section.heading)).toEqual(['The question', "Why Pane Development orchestrator couldn't settle it"]);
    expect(built.warnings).toEqual([]);
  });

  it('takes questions or choices, never both, and keeps Pane’s subtitle when the escalation gives only a title', () => {
    const questions = [
      { title: 'Profiles off', choices: [{ label: 'Error', detail: 'Clear error', recommended: true }, { label: 'Fallback', detail: 'Keep 0.2.34' }] },
      { title: 'Release notes', choices: [{ label: 'Say so', detail: 'One line', recommended: true }, { label: 'Skip', detail: 'Nothing' }] },
    ];
    const built = todoQuestionCard({ question: QUESTION, card: { title: 'Requester title for the person', questions, choices: CHOICES }, escalation: { by: 'R', text: ESCALATION }, files: NO_FILES });
    expect(built).toMatchObject({ title: 'Requester title for the person', context: "R couldn't settle it: Scope finding F-2 on #1740, a Must-Fix", questions });
    expect(built.choices).toBeUndefined();
  });

  it('refuses what notify refuses: a title over 160 characters or with a line break, two recommended options', () => {
    expect(() => todoQuestionCard({ question: 'Q?', card: { title: 'x'.repeat(161) }, files: NO_FILES })).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_TITLE' }));
    expect(() => todoQuestionCard({ question: 'Q?', card: { title: 'Line one\nline two' }, escalation: { by: 'R', text: 'no' }, files: NO_FILES })).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_TITLE' }));
    const twice = CHOICES.map(choice => ({ ...choice, recommended: true }));
    expect(() => todoQuestionCard({ question: 'Q?', card: { title: 'Pick one', choices: twice }, files: NO_FILES })).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_RECOMMENDED' }));
  });

  it('refuses a bare card as notify does (D-1): buttons on the question alone, with no subtitle and no consequence', () => {
    const labels = [{ label: 'EUR' }, { label: 'USD' }];
    expect(() => todoQuestionCard({ question: 'Which currency?', card: { choices: labels }, files: NO_FILES })).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_BARE' }));
    // Any one of a subtitle or a consequence posts it, and so does an escalation, whose text Pane shows in full.
    expect(todoQuestionCard({ question: 'Which currency?', card: { choices: labels, context: 'Invoices go out Monday and the EU customers asked for euros.' }, files: NO_FILES }).choices).toEqual(labels);
    expect(todoQuestionCard({ question: 'Which currency?', card: { choices: [{ label: 'EUR', detail: 'EU customers pay no conversion fee.' }, { label: 'USD' }] }, files: NO_FILES }).choices).toHaveLength(2);
    expect(todoQuestionCard({ question: 'Which currency?', card: { choices: labels }, escalation: { by: 'Billing orchestrator', text: 'The plan names neither currency.' }, files: NO_FILES }).choices).toEqual(labels);
  });

  it('warns as notify warns: no subtitle, no recommendation, options without a consequence', () => {
    const card = todoQuestionCard({ question: 'Which currency?', card: { title: 'Which currency should invoices use?', choices: [{ label: 'EUR' }, { label: 'USD' }] }, files: NO_FILES });
    expect(card.warnings).toEqual([
      expect.stringContaining('No subtitle'),
      expect.stringContaining('No option is recommended'),
      expect.stringContaining('no consequence'),
    ]);
  });

  it('asks a short question as it is, with no Explainer sections, and says why it comes to you', () => {
    const card = todoQuestionCard({ question: 'Which currency?', fallbackContext: 'Billing rewrite orchestrator is gone, so this comes to you.', files: NO_FILES });
    expect(card).toMatchObject({ title: 'Which currency?', context: 'Billing rewrite orchestrator is gone, so this comes to you.', summarySections: [] });
  });

  it('puts the rest of a long direct question in the subtitle, cut to 240 characters', () => {
    const card = todoQuestionCard({ question: QUESTION, files: NO_FILES });
    expect(card.title).toBe('Scope/approach finding from the Codex review of #1740 (T-83 P1, F-2, Must-Fix)');
    expect([...(card.context ?? '')].length).toBeLessThanOrEqual(240);
    expect(card.context?.startsWith('P1 bundles Agent Farm 0.3.0')).toBe(true);
    expect(card.summarySections).toEqual([{ heading: 'The question', text: QUESTION }]);
  });

  it('cuts a one-sentence question at a word, never past 100 characters', () => {
    const title = shortTitle(`Should we ${'really '.repeat(30)}ship it`);
    expect([...title].length).toBeLessThanOrEqual(100);
    expect(title.endsWith('…')).toBe(true);
    expect(clipText('One. Two three four five six seven.', 12)).toBe('One. Two…');
  });

  it('counts only fields with something in them as given', () => {
    expect(hasCardFields({})).toBe(false);
    expect(hasCardFields({ title: '  ', choices: [] })).toBe(false);
    expect(hasCardFields({ title: 'T', choices: CHOICES })).toBe(true);
  });
});
