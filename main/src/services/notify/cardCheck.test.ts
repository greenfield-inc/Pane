import { describe, expect, it } from 'vitest';
import { PaneError } from '../../../../shared/paneError';
import { agentFacingLinks, assertCard, bareIds, checkCard } from './cardCheck';

const subtitle = 'The one-day check passed: option A holds. Approving the cover sheet needs this answer.';
/** The card's explainer: every card here has one unless the test is about a card without it. */
const summaryPage = '/Users/me/q/explainer.html';
const choices = [{ label: 'Keep it', detail: 'They lose only this account’s orgs.', recommended: true }, { label: 'Sign them out', detail: 'Matches today’s docs.' }];

describe('checking an approval card', () => {
  it('accepts a card that keeps the contract, with no warnings', () => {
    expect(checkCard({ summaryPage, title: 'Okta sign-out: keep other orgs’ sessions?', context: subtitle, choices })).toEqual({ warnings: [] });
  });

  it('refuses a title over 160 characters, saying what happened and what to do', () => {
    const result = checkCard({ summaryPage, title: 'x'.repeat(200), context: subtitle, choices });
    expect(result.refusal?.code).toBe('ERR_NOTIFY_TITLE');
    expect(result.refusal?.message).toContain('200 characters');
    expect(result.refusal?.next).toMatch(/--context/u);
  });

  it('refuses a title with a line break', () => {
    expect(checkCard({ summaryPage, title: 'Ship it?\nCI is green.', context: subtitle, choices }).refusal?.code).toBe('ERR_NOTIFY_TITLE');
  });

  it('refuses two recommended options, in choices or in any one question', () => {
    const both = choices.map(choice => ({ ...choice, recommended: true }));
    expect(checkCard({ summaryPage, title: 'Ship it?', context: subtitle, choices: both }).refusal?.code).toBe('ERR_NOTIFY_RECOMMENDED');
    const questions = [{ title: 'First?', choices }, { title: 'Second?', choices: both }];
    const refusal = checkCard({ summaryPage, title: 'Two choices', context: subtitle, questions }).refusal;
    expect(refusal?.code).toBe('ERR_NOTIFY_RECOMMENDED');
    expect(refusal?.message).toContain('Second?');
  });

  describe('a bare card: buttons with no subtitle, no consequence on any option and no page (D-1, 2026-12-10)', () => {
    const labels = [{ label: 'Raise to P1' }, { label: 'Keep P2, resolve the thread' }];
    const title = 'Raise the release-bot monitors to P1, or keep P2?';

    it('is refused, saying what the person would have seen and what to add', () => {
      const { refusal } = checkCard({ title, choices: labels });
      expect(refusal?.code).toBe('ERR_NOTIFY_BARE');
      expect(refusal?.message).toContain('no subtitle, no consequence on any option and no page');
      expect(refusal?.message).toContain('was not posted');
      expect(refusal?.next).toMatch(/--context.*"detail"/u);
      expect(checkCard({ title: 'Two things', questions: [{ title: 'First?', choices: labels }, { title: 'Second?', choices: labels }] }).refusal?.code).toBe('ERR_NOTIFY_BARE');
    });

    it('is posted, with its warnings, once it has any one of them', () => {
      expect(checkCard({ title, choices: labels, context: subtitle }).refusal).toBeUndefined();
      expect(checkCard({ title, choices: [{ label: 'Raise to P1', detail: 'On-call is paged on weekdays.' }, labels[1]] }).refusal).toBeUndefined();
      expect(checkCard({ title, choices: labels, summaryPage }).refusal).toBeUndefined();
      expect(checkCard({ title, choices: labels, links: [{ label: 'Plan', path: '/Users/me/q/plan.html' }] }).refusal).toBeUndefined();
      expect(checkCard({ title: 'Two things', questions: [{ title: 'First?', why: 'Old emails use it.', choices: labels }, { title: 'Second?', choices: labels }] }).refusal).toBeUndefined();
      expect(checkCard({ title, choices: labels, context: subtitle }).warnings).toContainEqual(expect.stringMatching(/^Some options have no consequence/u));
    });

    it('is not a card without buttons, one whose background Pane shows itself, or the fields of an update alone', () => {
      expect(checkCard({ title: 'Which region should the replica go in?' }).refusal).toBeUndefined();
      expect(checkCard({ title, choices: labels }, { background: true }).refusal).toBeUndefined();
      expect(checkCard({ title, choices: labels }, { partial: true }).refusal).toBeUndefined();
      // A link that is not a page explains nothing.
      expect(checkCard({ title, choices: labels, links: [{ label: 'brief.md', path: '/Users/me/q/brief.md' }] }).refusal?.code).toBe('ERR_NOTIFY_BARE');
    });
  });

  it('warns, without refusing, on a 120-character title and a card with no subtitle', () => {
    const result = checkCard({ summaryPage, title: `${'word '.repeat(23)}ok?`, choices });
    expect(result.refusal).toBeUndefined();
    expect(result.warnings).toEqual([
      expect.stringMatching(/^The title is 1\d\d characters/u),
      expect.stringMatching(/^No subtitle/u),
    ]);
  });

  it('warns on a long subtitle, no recommendation, too many options and bare options', () => {
    const many = ['A', 'B', 'C', 'D', 'E'].map(label => ({ label }));
    const result = checkCard({ summaryPage, title: 'Which build?', context: `${'Long. '.repeat(45)}See /Users/me/repo/plan.html.`, choices: many });
    // Paths the card names are admission's (cardAdmit.ts): attached, refused or warned about there.
    expect(result.warnings.map(warning => warning.split(' ').slice(0, 3).join(' '))).toEqual([
      'The subtitle is',
      'No option is',
      'A question has',
      'Some options have',
    ]);
  });

  it('warns, without refusing, on a title that names items only by id', () => {
    const result = checkCard({ summaryPage, title: 'Move the 3 overdue security P0s (items 141, 142, 143) from Tue 11/24 to Mon 11/30 in the tracker?', context: subtitle, choices });
    expect(result.refusal).toBeUndefined();
    expect(result.warnings).toEqual([expect.stringMatching(/^The title names items 141, 142, 143 only by id/u)]);
    expect(checkCard({ summaryPage, title: 'Merge #1698 and close F-8?', context: subtitle, choices }).warnings).toEqual([expect.stringContaining('#1698, F-8')]);
  });

  it('takes an id with a description beside it, and the title\'s Q-n prefix, as named', () => {
    for (const title of [
      'Q-12: Revoke staging\'s access to production Spanner?',
      'Merge #1698 (the login timeout fix) today?',
      'Merge the login timeout fix (#1698) today?',
      'Close F-8: the flaky sign-in test, now passing?',
      'Answer Q-12, the Spanner access question, before the release?',
      'Encode the export as UTF-8 and hash it with SHA-256?',
    ]) expect(checkCard({ summaryPage, title, context: subtitle, choices }).warnings, title).toEqual([]);
  });

  it('warns on options, and questions, that name items only by id', () => {
    const bare = [{ label: 'Move items 141, 142', detail: 'They move to Mon 11/30.', recommended: true }, { label: 'Keep them', detail: 'They stay overdue.' }];
    expect(checkCard({ summaryPage, title: 'Reschedule the security fixes?', context: subtitle, choices: bare }).warnings).toEqual([expect.stringMatching(/^Some options name items 141, 142 only by id/u)]);
    const named = [{ label: 'Move them', detail: 'Moves #1698 (the login fix) and F-8 (the flaky test) to Monday.', recommended: true }, { label: 'Keep them', detail: 'They stay overdue.' }];
    expect(checkCard({ summaryPage, title: 'Reschedule the security fixes?', context: subtitle, choices: named }).warnings).toEqual([]);
    const questions = [{ title: 'Close Q-12?', choices }, { title: 'Ship it?', choices: [{ label: 'Ship', detail: 'Ships D-40.', recommended: true }, { label: 'Hold', detail: 'Waits.' }] }];
    expect(checkCard({ summaryPage, title: 'Two questions', context: subtitle, questions }).warnings).toEqual([expect.stringContaining('Q-12, D-40 only by id')]);
  });

  it('finds bare ids: one per id, each list as one', () => {
    expect(bareIds('items 141, 142 and 143, then #9 and #9 again, and PANE-12')).toEqual(['items 141, 142 and 143', '#9', 'PANE-12']);
    expect(bareIds('item 141 (staging access), version 2.5, Tue 11/24, sign-in, P0s, x86-64')).toEqual([]);
  });

  it('warns, without refusing, when no HTML page explains the decision', () => {
    const result = checkCard({ title: 'Ship the login timeout fix today?', context: subtitle, choices });
    expect(result.refusal).toBeUndefined();
    expect(result.warnings).toEqual([expect.stringMatching(/^No HTML page explains this decision: link the plan, design or page that does, or give the card an Explainer page.*--summary-file.*summary in needs_you/u)]);
    expect(checkCard({ title: 'Ship the login timeout fix today?', context: subtitle, choices, summaryPage: '  ' }).warnings).toHaveLength(1);
    const pr = { label: 'PR #1790', url: 'https://github.com/org/repo/pull/1790' };
    expect(checkCard({ title: 'Ship the login timeout fix today?', context: subtitle, choices, links: [pr, { label: 'Plan', path: '/Users/me/q/plan.md' }] }).warnings).toHaveLength(1);
  });

  it('takes a linked HTML page, such as the plan it approves, as the explainer', () => {
    for (const plan of [
      { label: 'Plan', path: '/Users/me/q/plan.html' },
      { label: 'Design', path: '/Users/me/q/design.HTM#options' },
      { label: 'Plan', url: 'https://example.com/plans/login.html?v=2' },
    ]) expect(checkCard({ title: 'Approve the login timeout plan?', context: subtitle, choices, links: [plan] }).warnings, plan.label).toEqual([]);
  });

  it('warns when the links are all or mostly files written for agents, naming them', () => {
    const brief = { label: 'Brief', path: '/Users/me/q/brief.md' };
    const status = { label: 'Status', path: '/Users/me/q/status.json' };
    const log = { label: 'Build log', path: '/Users/me/q/build.log#L40' };
    const pr = { label: 'PR #1790', url: 'https://github.com/org/repo/pull/1790' };
    const mockups = { label: 'Mock-ups', path: '/Users/me/q/mockups.html' };
    const only = checkCard({ summaryPage, title: 'Ship the login timeout fix today?', context: subtitle, choices, links: [brief, status] }).warnings;
    expect(only).toEqual([expect.stringMatching(/^The card's links are all files written for agents \(Brief, Status\): attach what the person reviews/u)]);
    const mostly = checkCard({ summaryPage, title: 'Ship the login timeout fix today?', context: subtitle, choices, links: [brief, log, status, pr, mockups] }).warnings;
    expect(mostly).toEqual([expect.stringContaining('are mostly files written for agents (Brief, Build log, Status)')]);
  });

  it('takes links that are mostly what the person reviews, even with one agent file among them', () => {
    expect(agentFacingLinks([
      { label: 'PR #1790', url: 'https://github.com/org/repo/pull/1790' },
      { label: 'Mock-ups', path: '/Users/me/q/mockups.html' },
      { label: 'Screenshot', path: '/Users/me/q/after.png' },
      { label: 'Findings', path: '/Users/me/q/findings.md' },
    ])).toEqual([]);
    expect(agentFacingLinks([{ label: 'Plan', path: '/Users/me/q/plan.md' }, { label: 'Q-12', approval: 'Q-12' }])).toEqual([]);
    expect(agentFacingLinks([{ label: 'Notes', url: 'https://example.com/notes.md' }])).toEqual([]);
    expect(agentFacingLinks(undefined)).toEqual([]);
  });

  // Review F-2: a bracketed id needs a name before it, not only the action.
  it('takes "the login timeout fix (#1698)" as named, and "Merge (#1698)" as bare', () => {
    expect(bareIds('Merge the login timeout fix (#1698)?')).toEqual([]);
    expect(bareIds('Merge (#1698)?')).toEqual(['#1698']);
  });

  // Review F-1: the check runs on the main process for every card, on fields of any length.
  it('stays fast on a long pasted field with ids near its end', () => {
    const long = `${'word '.repeat(40_000)}(the login fix #1698) and F-8 and Q-12 and #77`;
    const started = performance.now();
    expect(bareIds(long)).toEqual(['#1698', 'F-8', 'Q-12', '#77']);
    expect(performance.now() - started).toBeLessThan(200);
  });

  it('throws the refusal as a PaneError with a code and next step', () => {
    expect(() => assertCard({ summaryPage, title: 'x'.repeat(161) })).toThrow(PaneError);
    expect(assertCard({ summaryPage, title: 'Ship it?', context: subtitle })).toEqual([]);
  });
});
