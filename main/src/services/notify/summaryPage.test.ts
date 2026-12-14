import { describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { NOTIFY_PAGE_LIMIT_BYTES, NOTIFY_SUMMARY_CSP, type NotifyItem } from '../../../../shared/types/notify';
import { APPROVAL_PAGE_STYLE } from './approvalPageStyle';
import { summaryPage } from './summaryPage';
import { withSummaryPolicy } from '../../../../shared/utils/summaryPolicy';
import { summaryFiles } from './notifyService';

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

  describe('as a TL;DR for someone who never saw the work', () => {
    const textOf = async (item: NotifyItem) => {
      const page = await summaryPage(item);
      const html = page.kind === 'template' ? page.html : '';
      return html.replace(/<head>[\s\S]*?<\/head>/u, '').replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ');
    };
    // The card in the person's screenshot (2026-12-10): a worker's title and two labels, nothing else.
    const bare: NotifyItem = {
      id: 'in-1', ui: 'options', state: 'waiting', createdAt: Date.UTC(2026, 11, 10, 23, 38), originKind: 'worker',
      title: 'Raise 349644140 and 349644141 to P1, or keep P2?',
      choices: [{ label: 'Raise to P1' }, { label: 'Keep P2, resolve the thread' }],
      source: { name: 'sync-runbooks', agent: 'Claude', paneId: 'wp', panelId: 'w1', session: { id: 's', name: 'Ops', paneId: 'p' } },
    };

    it('says once what the asker left out, and where its own words are, instead of an empty table', async () => {
      const text = await textOf(bare);
      expect(text).toContain('The agent that asked sent only the question and its options: no background, no consequence for any option and no recommendation. What it wrote is in its tab: sync-runbooks (Claude).');
      expect(text).not.toContain('No consequence was sent.');
      expect(text).not.toContain('No recommendation was sent.');
      expect(text.split(bare.title)).toHaveLength(2);
      expect(text.indexOf('What it wrote is in its tab')).toBeLessThan(text.indexOf('Raise to P1'));
      expect(text).toContain('Raise to P1 Keep P2, resolve the thread');
    });

    it('names only what is missing', async () => {
      const text = await textOf({ ...bare, context: 'The release-bot monitors are P2 and page nobody overnight.' });
      expect(text).toContain('The agent that asked sent no consequence for any option and no recommendation. What it wrote');
      expect(text).not.toContain('no background');
      expect(await textOf({ ...bare, ui: 'ask', choices: undefined })).toContain('The agent that asked sent no background. What it wrote is in its tab');
    });

    it('points to no tab when the asker has none, and says nothing is missing on a card Pane wrote itself', async () => {
      const outside = await textOf({ ...bare, originKind: 'agent', source: { name: 'scripts', agent: 'Claude' } });
      expect(outside).toContain('and no recommendation. ');
      expect(outside).not.toContain('in its tab');
      expect(await textOf({ ...bare, originKind: 'pane', source: { name: 'Pane', agent: 'Pane' } })).not.toContain('The agent that asked');
    });

    it('reads top to bottom: what it is about, the pick and its reason, what the other option leads to, where to read more', async () => {
      const text = await textOf({
        ...bare,
        context: 'The release-bot health monitors are P2 and page nobody, so an outage overnight posts no sync alerts until morning.\n\nThe PR is a draft until this is settled.',
        choices: [{ label: 'Raise to P1', detail: 'On-call is paged on weekdays 08:00 to 20:00 ET.', recommended: true }, { label: 'Keep P2, resolve the thread', detail: 'The thread is resolved with the decision recorded.' }],
        links: [{ label: 'PR #411', url: 'https://github.com/o/r/pull/411' }],
      });
      const order = ['page nobody', 'The PR is a draft', 'Pick: Raise to P1 On-call is paged', 'Keep P2, resolve the thread : The thread is resolved', 'Read more', 'The asking tab : sync-runbooks (Claude)', 'PR #411 : https://github.com/o/r/pull/411'].map(part => text.indexOf(part));
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(order[0]).toBeGreaterThan(-1);
      expect(text).not.toContain('The agent that asked');
    });

    it("shows the asker's last message as its own words, as text, after the decision, and no longer says it sent no background", async () => {
      const at = new Date(2026, 11, 10, 18, 38).getTime();
      const item = { ...bare, askerWords: { text: '- **The open finding:** the monitors are P2.\n- <img src=x onerror=alert(1)> Raise to P1: I add @oncall.', at } };
      const page = await summaryPage(item);
      const html = page.kind === 'template' ? page.html : '';
      expect(html).toContain('<div class="said">- **The open finding:** the monitors are P2.\n- &lt;img src=x onerror=alert(1)&gt; Raise to P1: I add @oncall.</div>');
      expect(html).not.toContain('<img');
      const text = await textOf(item);
      expect(text).toContain('In the agent’s own words The last message Claude wrote in its tab (sync-runbooks) before it asked, copied at 18:38. Pane did not write or check it, and it may be about earlier work.');
      expect(text).toContain('The agent that asked sent no consequence for any option and no recommendation.');
      expect(text).not.toContain('no background');
      expect(text.indexOf('Keep P2, resolve the thread')).toBeLessThan(text.indexOf('In the agent’s own words'));
      expect(await textOf({ ...item, askerWords: { ...item.askerWords, truncated: true } })).toContain('It was long, so this is its end.');
      // The message that ended the turn it asked in was written with the question, so it carries no such caution.
      const after = await textOf({ ...item, askerWords: { ...item.askerWords, turnEnd: true } });
      expect(after).toContain('In the agent’s own words The message Claude wrote in its tab (sync-runbooks) as it asked, copied at 18:38. Pane did not write or check it.');
      expect(after).not.toContain('earlier work');
    });

    it('shows a subtitle of several paragraphs paragraph by paragraph, escaped', async () => {
      const page = await summaryPage({ ...bare, context: 'First <b>part</b>.\n\nSecond part.' });
      expect(page.kind === 'template' && page.html).toContain('<p class="lede">First &lt;b&gt;part&lt;/b&gt;.</p><p class="lede">Second part.</p>');
    });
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
    expect(await shown('dark')).toContain('<style>@media (min-width:0){p{color:#fff}p::after{content:"(prefers-color-scheme: dark)"}}</style><picture><source srcset="data:," media="(max-width:0)"></picture><p>(prefers-color-scheme: dark)</p>');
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

  it("takes a worker's .html --summary-file as its page, and any other file as its status file", async () => {
    expect(summaryFiles('/w/Q-80-summary.html', undefined)).toEqual({ summaryPage: '/w/Q-80-summary.html' });
    expect(summaryFiles('/w/status.json', 'pages/summary.html')).toEqual({ statusFile: '/w/status.json', summaryPage: path.resolve('/w/pages/summary.html') });
    // Written from the worker's folder (the worktree), with the status file in tmp/: found one folder up.
    fs.mkdirSync(path.join(dir, 'tmp'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'tmp', 'summary.html'), '<p>Q-80</p>');
    expect(summaryFiles(path.join(dir, 'tmp', 'status.json'), 'tmp/summary.html').summaryPage).toBe(path.join(dir, 'tmp', 'summary.html'));
    expect(summaryFiles('/w/tmp/status.json', 'tmp/missing.html').summaryPage).toBe(path.resolve('/w/tmp/missing.html'));
    expect(summaryFiles(undefined, undefined)).toEqual({});
  });
});
