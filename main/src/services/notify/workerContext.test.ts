import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { panelManager } from '../panelManager';
import type { ToolPanel } from '../../../../shared/types/panels';
import { journalAgentReport, normalizeAgentReport } from '../agentReport';
import { mainTabLink, NOTIFY_LINK_LABEL_MAX } from '../../../../shared/types/notify';
import { actInLabel, statusCard, workerCard, workerReportCard } from './workerContext';

/**
 * Q-80's report, as the Session inbox holds it: the worker sent its whole status file as the
 * summary (indent 1), and the journal cut it to 2,000 characters with a marker, mid-JSON.
 */
const q80Status = {
  profile: 'greenfield/implementer',
  source: '.pane/prompts/2026-11-10T23-14-56-480Z-c24966.md',
  state: 'blocked',
  step: 'P-16 built (backend + web), unit tests green, make verify re-running; blocked on gcloud reauthentication before staging DDL group 5 and the staging features backfill',
  validation: 'full',
  needs_you: {
    id: 'Q-80',
    kind: 'approval',
    title: 'gcloud sign-in expired: needed to apply staging DDL group 5',
    questions: [{
      q: "Please run `! gauth-bloom` in this tab (it opens a browser) so I can apply the additive staging DDL (pricing_plan_features) and run the staging features backfill. Reply 'done' when signed in.",
      why: "gcloud says 'Reauthentication failed'; the staging DDL, the staging backfill dry run and every QA journey wait on it. The build itself isn't blocked.",
      options: ['Done, signed in (recommended)', 'Skip staging for now'],
    }],
    files: ['/work/custom-pricing-plans/.agent/plan/evidence/p16/wire-contract.md'],
    blocking: true,
  },
  assumptions: Array.from({ length: 12 }, (_, index) => `D-${110 + index}: an assumption the worker logged, long enough that the status file runs past the journal's cut, "quoted" too`),
  checks: { passed: ['unit'], failed: [], undetermined: [] },
};
const q80Summary = `${JSON.stringify(q80Status, null, 1).slice(0, 2_000)}\n[summary truncated]`;
const q80Title = "Q-80: gcloud sign-in expired. Please run '! gauth-bloom' in this tab so I can apply staging DDL group 5 and run the staging features backfill (the build itself continues).";

describe("a card built from a worker's status JSON", () => {
  it('reads Q-80: a truncated status file still gives its question, choices and files, never raw JSON', () => {
    expect(q80Summary.includes('"needs_you"') && !q80Summary.trimEnd().endsWith('}')).toBe(true);
    const card = statusCard(q80Summary, q80Title);
    expect(card).toEqual({
      context: `${q80Status.needs_you.questions[0].q}\n\n${q80Status.needs_you.questions[0].why}`,
      choices: [{ label: 'Done, signed in', recommended: true }, { label: 'Skip staging for now' }],
      links: [{ label: 'wire-contract.md', path: '/work/custom-pricing-plans/.agent/plan/evidence/p16/wire-contract.md' }],
    });
  });

  it('reads a bare needs_you block the same way, and leaves out a question the title already asks', () => {
    const needsYou = { id: 'Q-3', title: 'Invoice filename', questions: [{ q: 'Use the invoice id or number?', why: 'Ids are stable; numbers can be reissued.', options: ['Invoice id (recommended)', 'Invoice number'] }], files: ['/b/options.html#decision-2', 'https://example.com/spec'] };
    expect(statusCard(JSON.stringify(needsYou), 'Use the invoice id or number?')).toEqual({
      context: 'Ids are stable; numbers can be reissued.',
      choices: [{ label: 'Invoice id', recommended: true }, { label: 'Invoice number' }],
      links: [{ label: 'options.html', path: '/b/options.html#decision-2' }, { label: 'example.com/spec', url: 'https://example.com/spec' }],
    });
  });

  it('gives each of several questions its own buttons, with the top-level why as the subtitle', () => {
    const card = statusCard(JSON.stringify({ needs_you: { why: 'Invoices ship Friday.', questions: [{ q: 'Id or number?', options: ['Id (recommended)', 'Number'] }, { q: 'Keep old PDFs?', why: 'They are linked from emails.', options: ['Yes', 'No'] }] } }), 'Two invoice questions');
    expect(card).toMatchObject({
      context: 'Invoices ship Friday.',
      questions: [
        { title: 'Id or number?', choices: [{ label: 'Id', recommended: true }, { label: 'Number' }] },
        { title: 'Keep old PDFs?', why: 'They are linked from emails.', choices: [{ label: 'Yes' }, { label: 'No' }] },
      ],
    });
  });

  it('lists several questions in words when one of them has no options to press', () => {
    const card = statusCard(JSON.stringify({ needs_you: { questions: [{ q: 'Id or number?', options: ['Id', 'Number'] }, { q: 'Anything else?' }] } }), 'Two invoice questions');
    expect(card).toEqual({ context: '1. Id or number? (Id / Number)\n2. Anything else?' });
  });

  it('shows one plain line for JSON it does not recognize, even cut short, and never the raw text', () => {
    expect(statusCard(JSON.stringify({ state: 'blocked', step: 'Retry policy', checks: { passed: [] } }), 'T')).toEqual({ context: 'Retry policy' });
    expect(statusCard('{\n "state": "blocked",\n "title": "Invoice PDFs",\n "checks": {\n  "passed": [\n[summary truncated]', 'T')).toEqual({ context: 'Invoice PDFs' });
    expect(statusCard('{"checks": {"passed": []}}', 'T')).toEqual({});
    expect(statusCard('{ "checks": { "passed": [\n[summary truncated]', 'T')).toEqual({});
    expect(statusCard('{"state": "blocked", "checks": {', 'T')).toEqual({});
  });

  it('leaves prose alone, even when it starts with a bracket or brace', () => {
    expect(statusCard('Copied carts; the old table is still read.', 'T')).toBeUndefined();
    for (const prose of ['[WIP] Copied carts; the old table is still read.', '[PR #12](https://github.com/x/y/pull/12) is ready: merge it?', '{draft} Use ids', '{ not json at all', '[1/3] Step one'])
      expect(statusCard(prose, 'T'), prose).toBeUndefined();
    expect(workerReportCard('[WIP] Copied carts.', 'T')).toEqual({ context: '[WIP] Copied carts.' });
  });
});

describe("a worker card from its report summary", () => {
  it('keeps prose as written, and cuts a long one at a word with an ellipsis', () => {
    expect(workerReportCard('Copied carts.\n\nThe old table is still read by reports.', 'T')).toEqual({ context: 'Copied carts.\n\nThe old table is still read by reports.' });
    const long = workerReportCard('word '.repeat(600), 'T').context;
    expect(long?.endsWith('word…')).toBe(true);
    expect(long?.length).toBeLessThanOrEqual(2_001);
  });

  it('shows nothing for no summary, or a status file with no line for a person', () => {
    expect(workerReportCard('  ', 'T')).toEqual({});
    expect(workerReportCard(undefined, 'T')).toEqual({});
    expect(workerReportCard(JSON.stringify({ state: 'blocked', checks: { passed: [] }, needs_you: null }), 'T')).toEqual({});
  });
});

describe("a worker's card as runpane report posts it", () => {
  const status = JSON.stringify({ needs_you: { why: 'Approving needs this.', questions: [{ q: 'Ship tonight?', options: ['Ship (recommended)', 'Wait'] }] } });

  it('refuses a 200-character question and one with a line break, with a code and next step (J2)', () => {
    expect(() => workerCard(status, 'x'.repeat(200))).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_TITLE', next: expect.any(String) }));
    expect(() => workerCard(status, 'Ship it?\nCI is green.')).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_TITLE' }));
  });

  it('refuses a status-file question that recommends two options', () => {
    const two = JSON.stringify({ needs_you: { questions: [{ q: 'Ship?', options: ['Ship (recommended)', 'Wait (recommended)'] }] } });
    expect(() => workerCard(two, 'Ship the release?')).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_RECOMMENDED' }));
  });

  it('warns on a 120-character question with no subtitle, and posts it', () => {
    const card = workerCard(undefined, `${'word '.repeat(23)}ok?`);
    expect(card.warnings).toEqual([expect.stringMatching(/^The title is/u), expect.stringMatching(/^No subtitle/u), expect.stringMatching(/^No HTML page explains/u), expect.stringMatching(/^No headline/u)]);
  });

  it("takes the worker's Explainer page, an .html --summary-file or summary in needs_you, as the card's explainer", () => {
    const choices = [{ label: 'Ship', detail: 'Goes out tonight.', recommended: true }, { label: 'Wait', detail: 'Ships Monday.' }];
    const compact = { headline: 'Ship the PDF rename tonight', subhead: 'CI is green and the mock-ups are approved' };
    expect(workerCard(undefined, 'Ship the invoice PDF rename tonight?', { summaryPath: '/work/api-fix/explainer.html', choices, compact }).warnings).toEqual([expect.stringMatching(/^No subtitle/u)]);
    const named = JSON.stringify({ needs_you: { question: 'Ship the invoice PDF rename tonight?', why: 'CI is green and the mock-ups are approved.', summary: 'explainer.html', options: ['Ship (recommended)', 'Wait'], compact } });
    expect(workerCard(named, 'Ship the invoice PDF rename tonight?').warnings).toEqual([]);
    const bare = JSON.stringify({ needs_you: { question: 'Ship the invoice PDF rename tonight?', why: 'CI is green and the mock-ups are approved.', options: ['Ship (recommended)', 'Wait'], files: ['/work/api-fix/brief.md'], compact } });
    expect(workerCard(bare, 'Ship the invoice PDF rename tonight?').warnings).toEqual([expect.stringMatching(/^No HTML page explains/u), expect.stringMatching(/^The card's links are all files written for agents/u)]);
  });

  it('warns a worker whose options have no consequence, and says where a status file puts one', () => {
    const labels = [{ label: 'Raise to P1' }, { label: 'Keep P2, resolve the thread' }];
    const card = workerCard('The release-bot monitors are P2 and page nobody overnight.', 'Raise the release-bot monitors to P1, or keep P2?', { choices: labels });
    expect(card.warnings).toContainEqual(expect.stringMatching(/^Some options have no consequence: give each a "detail"/u));
    expect(card.warnings.find(warning => warning.startsWith('Some options'))).not.toContain('needs_you');
    // runpane report has no --context: its subtitle is the report's summary.
    expect(workerCard(undefined, 'Raise the release-bot monitors to P1, or keep P2?', { choices: [{ label: 'Raise to P1', detail: 'On-call is paged on weekdays.' }, labels[1]] }).warnings)
      .toContainEqual(expect.stringMatching(/^No subtitle: add --summary \(or "why" in a status file's needs_you\)/u));
    // A status file's options are objects too, so the same warning says how to write one there.
    expect(workerCard(status, 'Ship the release tonight?').warnings).toContainEqual(expect.stringMatching(/^Some options have no consequence.*needs_you.*\{"label": "…", "detail": "…"\}/u));
    const detailed = JSON.stringify({ needs_you: { why: 'Approving needs this.', questions: [{ q: 'Ship tonight?', options: [{ label: 'Ship', detail: 'Goes out tonight.', recommended: true }, { label: 'Wait', detail: 'Ships Monday.' }] }] } });
    expect(workerCard(detailed, 'Ship the release tonight?').warnings.join('\n')).not.toContain('consequence');
  });

  it("refuses a worker's bare card (the person's screenshot, 2026-12-10), naming runpane report's own flags, and keeps one already recorded", () => {
    const labels = [{ label: 'Raise to P1' }, { label: 'Keep P2, resolve the thread' }];
    const question = 'Raise 349644140 and 349644141 to P1, or keep P2?';
    expect(() => workerCard(undefined, question, { choices: labels })).toThrow(expect.objectContaining({
      code: 'ERR_NOTIFY_BARE',
      message: expect.stringContaining('Nothing was shown to the person, and the report was not recorded.'),
      next: expect.stringMatching(/^Report again with --summary .*"detail".*needs_you/u),
    }));
    expect((() => { try { workerCard(undefined, question, { choices: labels }); } catch (error) { return error instanceof Error && 'next' in error ? String(error.next) : ''; } return ''; })()).not.toContain('--context');
    // Reports recorded before the check (the inbox, read at every start) still become their cards.
    expect(workerCard(undefined, question, { choices: labels, quietly: true })).toMatchObject({ title: question, choices: labels });
  });

  it('keeps a card recorded before the check as it was sent when asked quietly', () => {
    expect(workerCard(status, 'x'.repeat(200), { quietly: true }).title).toBe('x'.repeat(200));
  });
});

describe("a worker's .html --summary-file", () => {
  it('is its Explainer page, never its subtitle', () => {
    const card = workerCard('<!doctype html><html><body><h1>Q-80</h1></body></html>', 'Q-80: Sign in to gcloud?', { summaryPath: '/w/Q-80-summary.html' });
    expect(card.context).toBeUndefined();
  });
});

describe("a blocked report's own buttons (--choices, --questions)", () => {
  const choices = [{ label: 'Invoice id', detail: 'Ids are stable', recommended: true }, { label: 'Invoice number', detail: 'Numbers can be reissued' }];
  const status = JSON.stringify({ needs_you: { why: 'The PDF name depends on it.', questions: [{ q: 'Id or number?', options: ['Number (recommended)', 'Id'] }], files: ['/w/options.html'] } });

  it('are the card buttons, before any needs_you options, which still give the subtitle and files', () => {
    const card = workerCard(status, 'Q-3: Use the invoice id in the PDF filename?', { choices });
    expect(card.choices).toEqual(choices);
    expect(card.questions).toBeUndefined();
    expect(card.context).toContain('The PDF name depends on it.');
    expect(card.links).toEqual([{ label: 'options.html', path: '/w/options.html' }]);
  });

  it('puts the tab the worker says to act in first, as the main action, before its files (#1975)', () => {
    const card = workerCard(status, 'Q-3: Sign in to Stripe so I can read the invoices?', { choices, actIn: { pane: 'worker', panel: 'signin-tab', label: 'Stripe sign-in' } });
    expect(card.links).toEqual([
      { label: 'Open Stripe sign-in', panel: 'signin-tab', pane: 'worker', url: 'pane://open?pane=worker&panel=signin-tab', main: true },
      { label: 'options.html', path: '/w/options.html' },
    ]);
    expect(mainTabLink(card.links)?.panel).toBe('signin-tab');
    // A long tab title is cut to fit a link label.
    expect([...actInLabel('x'.repeat(200))].length).toBeLessThanOrEqual(NOTIFY_LINK_LABEL_MAX);
  });

  describe('a pane:// link to a tab in needs_you.files (#1975)', () => {
    afterEach(() => vi.restoreAllMocks());
    const signIn: ToolPanel = { id: 'signin-tab', sessionId: 'worker', type: 'browser', title: 'Stripe sign-in', state: { isActive: true }, metadata: { createdAt: '', lastActiveAt: '', position: 0 } };
    const withFiles = (files: string[]) => JSON.stringify({ needs_you: { why: 'Sign in first.', questions: [{ q: 'Signed in?' }], files } });
    const tabs = () => {
      vi.spyOn(panelManager, 'getPanelsForSession').mockImplementation(paneId => (paneId === 'worker' ? [signIn] : []));
      return vi.spyOn(panelManager, 'getPanel').mockImplementation(panelId => (panelId === 'signin-tab' ? {
      ...signIn, id: panelId,
    } : undefined));
    };

    it('is a tab link named by the tab\'s own title, checked as --links are', () => {
      tabs();
      expect(workerCard(withFiles(['pane://open?pane=worker&panel=signin-tab']), 'Q-4: Sign in to Stripe?').links).toEqual([
        { label: 'Stripe sign-in', panel: 'signin-tab', pane: 'worker', url: 'pane://open?pane=worker&panel=signin-tab' },
      ]);
      expect(() => workerCard(withFiles(['pane://open?pane=other&panel=signin-tab']), 'Q-4: Sign in to Stripe?')).toThrow('is a tab of Pane worker, not other');
      expect(() => workerCard(withFiles(['pane://open?pane=worker&panel=bad tab']), 'Q-4: Sign in to Stripe?')).toThrow("must be a tab's panel id");
      expect(() => workerCard(withFiles(['pane://open?pane=worker&panel=closed-tab']), 'Q-4: Sign in to Stripe?')).toThrow('closed-tab is no longer a tab of Pane worker');
      // A Pane this computer doesn't hold: a tab on another machine, as --links takes it.
      expect(workerCard(withFiles(['pane://open?pane=remote&panel=remote-tab']), 'Q-4: Sign in to Stripe?').links).toEqual([{ label: 'Pane tab', panel: 'remote-tab', pane: 'remote', url: 'pane://open?pane=remote&panel=remote-tab' }]);
    });

    it('is refused when it names no tab, never read as a file', () => {
      tabs();
      expect(() => workerCard(withFiles(['pane://open?pane=worker']), 'Q-4: Sign in to Stripe?')).toThrow('pane://open?pane=worker names no tab');
    });

    it('is left off a card rebuilt later once it no longer checks out', () => {
      tabs();
      const card = workerCard(withFiles(['pane://open?pane=worker', 'pane://open?pane=worker&panel=closed-tab', 'pane://open?pane=worker&panel=signin-tab']), 'Q-4: Sign in to Stripe?', { quietly: true });
      expect(card.links).toEqual([{ label: 'Stripe sign-in', panel: 'signin-tab', pane: 'worker', url: 'pane://open?pane=worker&panel=signin-tab' }]);
    });
  });

  it('give each of several questions its own buttons', () => {
    const questions = [
      { title: 'Filename key?', choices: [{ label: 'Id', recommended: true }, { label: 'Number' }] },
      { title: 'Zip them?', why: 'Large batches', choices: [{ label: 'Yes', recommended: true }, { label: 'No' }] },
    ];
    const card = workerCard(undefined, 'Q-4: Two choices for the invoice export', { questions });
    expect(card.questions).toEqual(questions);
    expect(card.choices).toBeUndefined();
  });

  it('are still checked like any card: two recommended options are refused', () => {
    const two = [{ label: 'A', recommended: true }, { label: 'B', recommended: true }];
    expect(() => workerCard(undefined, 'Q-5: Which one?', { choices: two })).toThrow(expect.objectContaining({ code: 'ERR_NOTIFY_RECOMMENDED' }));
  });
});

describe('a blocked question with its options packed into the text', () => {
  const packed = 'Q-3: Use the invoice id or number in the PDF filename? (Invoice id (recommended) / Invoice number)';

  it('is refused with the fix when nothing else gives it buttons', () => {
    expect(() => workerCard(undefined, packed)).toThrow(expect.objectContaining({
      code: 'ERR_REPORT_PACKED_OPTIONS',
      message: 'The question ends with its options in brackets, (Invoice id (recommended) / Invoice number), but the report gives no buttons for them, so the person would get a card with nothing to press. Nothing was shown to the person.',
      next: expect.stringContaining('--choices'),
    }));
    expect(() => workerCard('Invoice PDFs', 'Ship it? (Yes / No)')).toThrow(expect.objectContaining({ code: 'ERR_REPORT_PACKED_OPTIONS' }));
  });

  it('names the rewording when the brackets hold a unit, and accepts the reworded question', () => {
    expect(() => workerCard(undefined, 'Q-1: What rate limit should we set (requests / second)?')).toThrow(expect.objectContaining({
      code: 'ERR_REPORT_PACKED_OPTIONS',
      next: expect.stringContaining('word the unit as prose ("in requests per second")'),
    }));
    expect(workerCard(undefined, 'Q-1: What rate limit should we set, in requests per second?').title).toBe('Q-1: What rate limit should we set, in requests per second?');
    expect(workerCard(undefined, 'Q-1: What rate limit should we set (requests/second)?').choices).toBeUndefined();
  });

  it('is accepted when --choices or the needs_you block gives the buttons', () => {
    expect(workerCard('Invoice PDFs are named by a counter that restarts each year.', packed, { choices: [{ label: 'Invoice id', recommended: true }, { label: 'Invoice number' }] }).choices).toHaveLength(2);
    const status = JSON.stringify({ needs_you: { why: 'Invoice PDFs are named by a counter that restarts each year.', questions: [{ q: 'Id or number?', options: ['Invoice id (recommended)', 'Invoice number'] }] } });
    expect(workerCard(status, packed).choices).toHaveLength(2);
  });

  it('leaves an open question, or brackets that are not an option list, alone', () => {
    expect(workerCard(undefined, 'Q-6: Which staging project should the backfill use?').choices).toBeUndefined();
    expect(() => workerCard(undefined, 'Q-7: Should the CLI (and the MCP tool) refuse it?')).not.toThrow();
    expect(() => workerCard(undefined, 'Q-8: Keep the and/or wording (iOS/Android)?')).not.toThrow();
  });

  it('keeps a report recorded before the check as it was sent', () => {
    expect(workerCard(undefined, packed, { quietly: true }).title).toBe(packed);
  });
});

describe("a worker's status file longer than the journal keeps", () => {
  it('gets its buttons, links and Explainer page from the file itself', () => {
    const why = (topic: string) => `${topic} decides what ships in the first kit release, and the screens built after it inherit the choice, so changing it later means touching every one of them again. The options page shows each choice on the real screens, light and dark, at phone and desktop width.`;
    const status = {
      profile: 'greenfield/implementer',
      state: 'blocked',
      step: 'UI kit tokens and primitives built; blocked on four product calls before the screens',
      needs_you: {
        id: 'Q-7',
        kind: 'choice',
        title: 'Four UI kit calls before the screens',
        why: 'The screens are built on these four choices.',
        questions: [
          { q: 'Which type scale?', why: why('The type scale'), options: ['Major third (recommended)', 'Perfect fourth', 'Golden ratio'] },
          { q: 'Which corner radius?', why: why('The corner radius'), options: ['8 px (recommended)', '4 px', '12 px'] },
          { q: 'Which icon set?', why: why('The icon set'), options: ['Lucide (recommended)', 'Phosphor'] },
          { q: 'Dark mode in the first release?', why: why('Dark mode'), options: ['Yes (recommended)', 'Later'] },
        ],
        files: ['/work/glassly/bundle/options.html#decision-1', '/work/glassly/bundle/index.html', '/work/glassly/bundle/cover-sheet.html'],
        summary: 'options.html',
        blocking: true,
        answers: [],
      },
      assumptions: Array.from({ length: 8 }, (_, index) => `A-${index + 1}: an assumption the worker logged while building the kit, long enough to matter`),
    };
    const statusPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'worker-status-')), 'ui-kit.json');
    fs.writeFileSync(statusPath, JSON.stringify(status, null, 2));
    const full = fs.readFileSync(statusPath, 'utf8');
    const journaled = journalAgentReport(normalizeAgentReport({ state: 'blocked', question: 'Q-7: Four UI kit calls before the screens', summary: full, summaryPath: statusPath }, '2026-11-16T09:00:00.000Z'));
    expect(full.indexOf('"files"')).toBeGreaterThan(2_000);

    const card = workerCard(journaled.summary, 'Q-7: Four UI kit calls before the screens', { quietly: true, summaryPath: statusPath, readStatusFile: journaled.summaryTruncated });

    expect(card.questions?.map(question => [question.title, question.choices.map(choice => choice.label)])).toEqual([
      ['Which type scale?', ['Major third', 'Perfect fourth', 'Golden ratio']],
      ['Which corner radius?', ['8 px', '4 px', '12 px']],
      ['Which icon set?', ['Lucide', 'Phosphor']],
      ['Dark mode in the first release?', ['Yes', 'Later']],
    ]);
    expect(card.links).toEqual([
      { label: 'options.html', path: '/work/glassly/bundle/options.html#decision-1' },
      { label: 'index.html', path: '/work/glassly/bundle/index.html' },
      { label: 'cover-sheet.html', path: '/work/glassly/bundle/cover-sheet.html' },
    ]);
    expect(card.summaryPage).toBe('options.html');
  });

  const cutReport = (summaryPath: string) => journalAgentReport(normalizeAgentReport({ state: 'blocked', question: 'Q-8: Pick one', summary: `{"step": "Waiting on Q-8", "log": "${'s'.repeat(2_100)}"}`, summaryPath }, '2026-11-16T09:00:00.000Z'));
  const tempPath = (name: string) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'worker-status-')), name);

  it('keeps the cut summary when the file is prose or a pipe, and never waits on the pipe', () => {
    const prose = tempPath('notes.txt');
    fs.writeFileSync(prose, 'Private notes that are not a status file.');
    const fifo = tempPath('status.fifo');
    execFileSync('mkfifo', [fifo]);
    for (const summaryPath of [prose, fifo]) {
      const card = workerCard(cutReport(summaryPath).summary, 'Q-8: Pick one', { quietly: true, summaryPath, readStatusFile: true });
      expect(card.context).toBe('Waiting on Q-8');
    }
  });

  it('tells the worker when needs_you sits past the first 256 KB', () => {
    const big = tempPath('status.json');
    fs.writeFileSync(big, JSON.stringify({ step: 'Late step', log: 'x'.repeat(300 * 1024), needs_you: { questions: [{ q: 'Ship?', options: ['Ship (recommended)', 'Wait'] }] } }));
    const card = workerCard(cutReport(big).summary, 'Q-8: Pick one', { quietly: true, summaryPath: big, readStatusFile: true });
    expect(card.choices).toBeUndefined();
    expect(card.warnings).toEqual([expect.stringContaining('over 256 KB'), expect.stringMatching(/^No HTML page explains/u), expect.stringMatching(/^No headline/u)]);
  });

  it('shows the status link and the first files, and names the files it has no room for', () => {
    const many = tempPath('status.json');
    const files = Array.from({ length: 8 }, (_, index) => `/w/page-${index + 1}.html`);
    fs.writeFileSync(many, JSON.stringify({ step: 's'.repeat(2_100), needs_you: { why: 'Eight pages to read.', questions: [{ q: 'Ship?', options: ['Ship (recommended)', 'Wait'] }], files } }));
    const card = workerCard(cutReport(many).summary, 'Q-8: Pick one', { quietly: true, summaryPath: many, readStatusFile: true, statusLabel: 'kit status' });
    expect(card.links?.map(link => link.label)).toEqual(['kit status', 'page-1.html', 'page-2.html', 'page-3.html', 'page-4.html', 'page-5.html']);
    expect(card.context).toContain('More links: page-6.html, page-7.html, page-8.html');
  });
});
