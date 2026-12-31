import { describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { NOTIFY_PAGE_LIMIT_BYTES, NOTIFY_SUMMARY_CSP, type NotifyItem } from '../../../../shared/types/notify';
import { APPROVAL_PAGE_STYLE } from './approvalPageStyle';
import { summaryPage } from './summaryPage';
import { withSummaryPolicy } from '../../../../shared/utils/summaryPolicy';
import { summaryFiles } from './notifyService';
import { workerCard } from './workerContext';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-summary-'));
const statusFile = path.join(dir, 'status.json');
fs.writeFileSync(statusFile, JSON.stringify({ state: 'blocked', step: 'P-16 built, make verify re-running', checks: { passed: ['unit', 'lint'], failed: [], undetermined: ['staging QA'] } }));

const q80: NotifyItem = {
  id: 'q80', ui: 'options', state: 'waiting', createdAt: Date.UTC(2026, 10, 11, 15, 15),
  title: 'Q-80: Sign in to gcloud so staging can continue',
  context: 'gcloud’s sign-in expired; the staging schema change and every QA journey wait on it.',
  choices: [{ label: 'Done, signed in', detail: 'Applies the staging schema, then QA on staging.', recommended: true }, { label: 'Skip staging for now' }],
  links: [{ label: 'wire-contract.md', path: '/work/p16/wire-contract.md' }, { label: 'PR #1359', url: 'https://github.com/o/r/pull/1359' }],
  source: { name: 'custom-pricing-plans', agent: 'Claude', session: { id: 's', name: 'Subscriptions', paneId: 'p' } },
  statusFile,
};

describe("an approval's Explainer page", () => {
  it("is Pane's template when no page was sent: subtitle first, each option and its consequence, where it stands, references with real paths", async () => {
    const page = await summaryPage(q80);
    expect(page.kind).toBe('template');
    const html = page.kind === 'template' ? page.html : '';
    const text = html.replace(/<style>[\s\S]*?<\/style>/u, '').replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ');
    expect(text).toContain('Q-80: Sign in to gcloud so staging can continue');
    expect(text.indexOf('gcloud’s sign-in expired')).toBeLessThan(text.indexOf('Done, signed in'));
    expect(text).toContain('Applies the staging schema, then QA on staging.');
    expect(text).toContain('Skip staging for now : No consequence was sent.');
    expect(text).toContain('Where it stands. P-16 built, make verify re-running. Checks: 2 passed, 1 undetermined.');
    expect(text).toContain('wire-contract.md : /work/p16/wire-contract.md');
    expect(text).toContain('worker’s status file');
    expect(html).toContain(`content="${NOTIFY_SUMMARY_CSP}"`);
    expect(html).not.toMatch(/<script/iu);
  });

  it('omits status details for an oversized file or a directory', async () => {
    const oversized = path.join(dir, 'large.json');
    fs.writeFileSync(oversized, '{"step":"Built"}'.padEnd(262145));
    for (const file of [oversized, dir]) {
      const page = await summaryPage({ ...q80, statusFile: file });
      expect(page).toMatchObject({ kind: 'template', html: expect.stringContaining(q80.title) });
      expect(page.kind === 'template' && page.html).not.toContain('Where it stands.');
    }
  });

  it("styles Pane's page with the example page's own style sheet", () => {
    const example = fs.readFileSync(path.join(__dirname, '../../../../docs/approval-page.html'), 'utf8');
    expect(/<style>\n([\s\S]*?)<\/style>/u.exec(example)?.[1], 'Copy the style between docs/approval-page.html and approvalPageStyle.ts').toBe(APPROVAL_PAGE_STYLE);
  });

  it('gives each question a numbered box, and a pick only where one was recommended', async () => {
    const page = await summaryPage({ ...q80, questions: [
      { title: 'Keep the old receipt link?', why: 'Old emails use it.', choices: [{ label: 'Remove it', detail: 'Breaks old emails.' }, { label: 'Keep it', detail: 'Nothing changes.', recommended: true }] },
      { title: 'Who gets it first?', choices: [{ label: 'Everyone' }, { label: 'One in ten' }] },
    ] });
    const boxes = (page.kind === 'template' ? page.html : '').split('<section class="d">').slice(1, 3).map(box => box.replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' '));
    expect(boxes[0]).toContain('1 Keep the old receipt link? Old emails use it. Pick: Keep it Nothing changes. Remove it : Breaks old emails.');
    expect(boxes[1]).toContain('2 Who gets it first? No recommendation was sent. Everyone : No consequence was sent. One in ten : No consequence was sent.');
    expect(boxes[1]).not.toContain('Pick:');
  });

  it("settles a page's light and dark rules for the theme Pane shows it in, and leaves its text alone", async () => {
    const file = path.join(dir, 'themed.html');
    fs.writeFileSync(file, '<style>@media (prefers-color-scheme: dark){p{color:#fff}p::after{content:"(prefers-color-scheme: dark)"}}</style><picture><source srcset="data:," media="(prefers-color-scheme:light)"></picture><p>(prefers-color-scheme: dark)</p>');
    const shown = async (theme: 'light' | 'dark') => {
      const page = await summaryPage({ ...q80, summaryPage: file }, theme);
      return page.kind === 'page' ? page.html : '';
    };
    expect(await shown('dark')).toContain('<style>@media (min-height:0){p{color:#fff}p::after{content:"(prefers-color-scheme: dark)"}}</style><picture><source srcset="data:," media="(max-width:0)"></picture><p>(prefers-color-scheme: dark)</p>');
    expect(await shown('light')).toContain('<style>@media (max-width:0){p{color:#fff}p::after{content:"(prefers-color-scheme: dark)"}}</style><picture><source srcset="data:," media="(min-width:0)"></picture><p>(prefers-color-scheme: dark)</p>');
  });

  it('settles a media attribute written with character references, as the browser reads it', async () => {
    const file = path.join(dir, 'encoded.html');
    fs.writeFileSync(file, '<picture><source srcset="data:," media="(prefers-color-scheme&#58;&#x20;dark) and (min-width&#58;10px)"></picture>');
    const page = await summaryPage({ ...q80, summaryPage: file }, 'light');
    expect(page.kind === 'page' && page.html).toContain('<source srcset="data:," media="(max-width:0) and (min-width:10px)">');
  });

  it('shows a to-do question and its escalation in full, escaped, paragraph by paragraph, after the choices (T-147)', async () => {
    const page = await summaryPage({ ...q80, statusFile: undefined, summarySections: [
      { heading: 'The question', text: 'Ship 0.3.0 to everyone? <b>Options</b>: (a) accept.\n\n(b) ship both.' },
      { heading: "Why Billing couldn't settle it", text: 'It bends D-474.' },
      { heading: 'Empty', text: '  ' },
    ] });
    const html = page.kind === 'template' ? page.html : '';
    expect(html).toContain('<h2>The question</h2><p>Ship 0.3.0 to everyone? &lt;b&gt;Options&lt;/b&gt;: (a) accept.</p><p>(b) ship both.</p>');
    expect(html).toContain('<h2>Why Billing couldn&#39;t settle it</h2><p>It bends D-474.</p>');
    expect(html).not.toContain('<h2>Empty</h2>');
    expect(html.indexOf('Done, signed in')).toBeLessThan(html.indexOf('The question'));
  });

  it("is the asker's own page, served with the no-scripts, no-network policy ahead of everything in it", async () => {
    const file = path.join(dir, 'Q-80-summary.html');
    fs.writeFileSync(file, '<!doctype html><html><head><title>Q-80</title><script>alert(1)</script></head><body><h1>Q-80</h1></body></html>');
    const page = await summaryPage({ ...q80, summaryPage: file });
    expect(page).toMatchObject({ kind: 'page', path: file });
    const html = page.kind === 'page' ? page.html : '';
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<script>'));
  });

  it('puts the policy ahead of all page content, however the page hides its head', async () => {
    const policy = `<meta http-equiv="Content-Security-Policy" content="${NOTIFY_SUMMARY_CSP}">`;
    const served = async (source: string) => {
      const file = path.join(dir, 'hostile.html');
      fs.writeFileSync(file, source);
      const page = await summaryPage({ ...q80, summaryPage: file });
      return page.kind === 'page' ? page.html : '';
    };
    // A commented-out head used to capture the policy, leaving the real head without it.
    expect(await served('<!doctype html><!-- <head> --><html><head><script>alert(1)</script></head><body>x</body></html>'))
      .toBe(`<!doctype html>${policy}<!-- <head> --><html><head><script>alert(1)</script></head><body>x</body></html>`);
    expect(await served('<script>var s = "<head>";</script><p>no head</p>')).toBe(`<!doctype html>${policy}<script>var s = "<head>";</script><p>no head</p>`);
    expect(await served('<html data-x="<head>"><script>alert(1)</script></html>')).toBe(`<!doctype html>${policy}<html data-x="<head>"><script>alert(1)</script></html>`);
    expect(await served('\uFEFF  <!DOCTYPE html>\n<html><head></head></html>')).toBe(`<!doctype html>${policy}\n<html><head></head></html>`);
    expect(await served('\uFEFF<p>x</p>')).toBe(`<!doctype html>${policy}<p>x</p>`);
    // Characters JavaScript trims but HTML reads as text: the policy still comes first.
    for (const lead of ['\u00A0', '\u3000', '\u2028', '\u000B', '<!-- x -->', 'x']) {
      expect(await served(`${lead}<!doctype html><html><head></head></html>`))
        .toBe(`<!doctype html>${policy}${lead}<!doctype html><html><head></head></html>`);
    }
  });

  it('applies the policy once, however often it runs', () => {
    const once = withSummaryPolicy('\uFEFF <!doctype html><p>x</p>');
    expect(withSummaryPolicy(once)).toBe(once);
  });

  it("falls back to the template, saying so, when the asker's page is gone", async () => {
    const page = await summaryPage({ ...q80, summaryPage: path.join(dir, 'removed.html') });
    expect(page.kind).toBe('template');
    expect(page.kind === 'template' && page.html).toContain('wasn’t found at');
  });

  // T-76: a worker's Explainer is often its review page, screenshots inlined (2.4 to 6.6 MB on the person's Mac mini).
  it("shows an asker's Explainer page of several MiB, with its screenshots inlined", async () => {
    const file = path.join(dir, 'review-summary.html');
    const html = `<!doctype html><html><head></head><body><h1>PR 4</h1>${`<img src="data:image/png;base64,${'A'.repeat(1024 * 1024)}">`.repeat(6)}</body></html>`;
    fs.writeFileSync(file, html);
    const page = await summaryPage({ ...q80, summaryPage: file });
    expect(page).toMatchObject({ kind: 'page', path: file });
    expect(page.kind === 'page' && page.html).toBe(withSummaryPolicy(html));
  });

  // T-181: the Explainer's policy loads data: images only, so a page's own screenshots go inline.
  it("shows an asker's Explainer page with the screenshots beside it inline, under the Explainer policy", async () => {
    const folder = path.join(dir, 'with-shots');
    fs.mkdirSync(path.join(folder, 'shots'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'shots', 'a.png'), 'PNG');
    const file = path.join(folder, 'summary.html');
    fs.writeFileSync(file, '<h1>Mock-ups</h1><img src="shots/a.png"><img src="https://example.com/x.png">');
    const page = await summaryPage({ ...q80, summaryPage: file }, 'light', [folder]);
    expect(page.kind === 'page' && page.html).toBe(withSummaryPolicy(`<h1>Mock-ups</h1><img src="data:image/png;base64,${Buffer.from('PNG').toString('base64')}"><img src="https://example.com/x.png">`));
  });

  it("says an Explainer page past the limit is too large, not that it wasn't found", async () => {
    const file = path.join(dir, 'huge-summary.html');
    fs.writeFileSync(file, Buffer.alloc(NOTIFY_PAGE_LIMIT_BYTES + 1, 'a'));
    const page = await summaryPage({ ...q80, summaryPage: file });
    expect(page.kind).toBe('template');
    const html = page.kind === 'template' ? page.html : '';
    expect(html).toContain('the Explainer page it sent, huge-summary.html, is larger than 16 MiB, too large to show here');
    expect(html).not.toContain('wasn’t found');
  });

  it('finds a relative Explainer above the status folder and renders its content with a fragment', async () => {
    const summary = 'docs/approval-page.html#section';
    const status = path.join(__dirname, 'status.json');
    const card = workerCard(JSON.stringify({ needs_you: { summary } }), 'Approve the order page?', { summaryPath: status });
    const page = await summaryPage({ ...q80, ...summaryFiles(status, card.summaryPage) });
    expect(page).toMatchObject({
      kind: 'page',
      path: path.resolve(__dirname, '../../../../docs/approval-page.html'),
      html: expect.stringContaining('<h1>Order page: 3 decisions</h1>'),
    });
  });

  it('keeps a hash in the folder name when rendering a saved Explainer with a fragment', async () => {
    const folder = path.join(dir, 'release#1');
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, 'plan.htm');
    fs.writeFileSync(file, '<h1>Release plan</h1>');
    const page = await summaryPage({ ...q80, summaryPage: file + '#section' });
    expect(page).toMatchObject({ kind: 'page', path: file, html: expect.stringContaining('<h1>Release plan</h1>') });
  });

  it("takes a worker's .html --summary-file as its page, and any other file as its status file", async () => {
    expect(summaryFiles('/w/Q-80-summary.html', undefined)).toEqual({ summaryPage: '/w/Q-80-summary.html' });
    expect(summaryFiles('/w/release#1.html#section', undefined)).toEqual({ summaryPage: '/w/release#1.html' });
    expect(summaryFiles('/w/status.json', 'pages/summary.html')).toEqual({ statusFile: '/w/status.json', summaryPage: path.resolve('/w/pages/summary.html') });
    // Written from the worker's folder (the worktree), with the status file in tmp/: found one folder up.
    fs.mkdirSync(path.join(dir, 'tmp'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'tmp', 'summary.html'), '<p>Q-80</p>');
    expect(summaryFiles(path.join(dir, 'tmp', 'status.json'), 'tmp/summary.html').summaryPage).toBe(path.join(dir, 'tmp', 'summary.html'));
    expect(summaryFiles('/w/tmp/status.json', 'tmp/missing.html').summaryPage).toBe(path.resolve('/w/tmp/missing.html'));
    expect(summaryFiles(undefined, undefined)).toEqual({});
  });
});
