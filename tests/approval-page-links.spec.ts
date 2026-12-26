import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { dismissDialogs, isolatedPane, launchIsolated, type IsolatedPane } from './isolatedPane';
import { clickInApprovalPage, inApprovalPage } from './approvalPageGuest';

/**
 * Links in an approval's page open in place, with Back and Forward. Machine A holds the approval;
 * the same journey runs on A and on B, a second isolated Pane connected to A over loopback:
 * page, page, web page and one of its own links, Back to the first page where it was scrolled,
 * Forward, a refused link, and the comment typed in Decide still there.
 */

const SHOTS = process.env.PANE_LINKS_SHOTS;
const TITLE = 'Q-1: Approve the checkout plan';

function write(file: string, body: string): string {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `<!doctype html><html><head><meta charset="utf-8"><style>body{font:15px/1.6 system-ui;margin:28px;max-width:640px}@media(prefers-color-scheme:dark){body{color:#e6e6e6}a{color:#7ab7ff}}</style></head><body>${body}</body></html>`);
  return file;
}

function brief(folder: string, port: number): string {
  write(path.join(folder, '../private/salaries.html'), '<h1>Outside</h1>');
  write(path.join(folder, 'details/payments.html'), `<h1>Payment steps</h1><p>What happens after someone presses Pay.</p><div style="height:1400px"></div>
    <h2 id="refunds">Refunds</h2><p>A refund goes back to the same card. <a id="web" href="http://127.0.0.1:${port}/guide">Card rules</a> · <a id="home" href="../index.html">Back to the brief</a></p><div style="height:600px"></div>`);
  return write(path.join(folder, 'index.html'), `<h1>Checkout plan</h1><p>One page to pay instead of three.</p><div style="height:900px"></div>
    <p><a id="next" href="details/payments.html#refunds">Payment steps</a> · <a id="outside" href="../private/salaries.html">Salaries</a> · <a id="gone" href="../private/none.html">Nothing</a> · <a id="chat" href="slack://open">Chat</a></p><div style="height:500px"></div>
    <script>document.getElementById('next').click();window.scriptRan = true;</script>`);
}

/** The page on screen: its guest, and what it shows. */
async function shown(app: ElectronApplication, page: Page): Promise<{ id: number; protocol: string; heading: string; y: number }> {
  const id = await page.evaluate(() => document.querySelector<Electron.WebviewTag>('[data-testid="approval-page-layer"]:not([inert]) webview')?.getWebContentsId());
  if (id === undefined) throw new Error('no page is shown');
  return { id, ...await inApprovalPage<{ protocol: string; heading: string; y: number }>(app, '({ protocol: location.protocol, heading: document.querySelector("h1")?.textContent ?? "", y: Math.round(scrollY) })', id) };
}

const heading = (app: ElectronApplication, page: Page) => shown(app, page).then(at => `${at.protocol} ${at.heading}`, () => '');
const click = async (app: ElectronApplication, page: Page, selector: string) => clickInApprovalPage(app, selector, (await shown(app, page)).id);

function connectionCode(a: IsolatedPane): string {
  const setup = execFileSync(process.execPath, [path.resolve('scripts/pane-remote-setup.js'), '--pane-dir', a.paneDir, '--label', 'studio', '--listen-port', '42299', '--auto-listen-port', '--prefer-tunnel', 'ssh', '--no-install-service', '--no-tailscale-serve'], { env: a.env, encoding: 'utf8' });
  const raw = /pane-remote:\/\/(\S+)/.exec(setup)?.[1];
  if (!raw) throw new Error(`no connection code in:\n${setup}`);
  const decoded = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  delete decoded.tunnel;
  return `pane-remote://${Buffer.from(JSON.stringify(decoded)).toString('base64url')}`;
}

async function journey(app: ElectronApplication, page: Page, name: string, requests: http.IncomingHttpHeaders[]): Promise<void> {
  const shot = async (step: string) => {
    if (!SHOTS) return;
    // A page just shown again paints a moment after it answers.
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(SHOTS, `${name}-${step}.png`) });
  };
  const back = page.getByTestId('approval-page-back');
  const forward = page.getByTestId('approval-page-forward');
  await expect(async () => {
    await dismissDialogs(page);
    if (await page.getByTestId('approvals-nav').getAttribute('aria-pressed') !== 'true') await page.getByTestId('approvals-nav').click({ timeout: 3_000 });
    await expect(page.getByText(TITLE).first()).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 90_000 });
  await page.getByText(TITLE).first().click();
  await page.getByTestId('approval-reply-box').fill('Looks right, but check refunds');
  await page.getByRole('tab', { name: /Explainer/ }).click();
  await expect.poll(() => heading(app, page), { timeout: 30_000 }).toBe('pane-page: Checkout plan');
  // The page's own script clicked its link as it loaded: nothing opened.
  await expect(back).toHaveCount(0);
  await shot('1-brief');

  // Page to page, at the part the link names, walled off as the first is.
  await click(app, page, '#next');
  await expect.poll(() => heading(app, page), { timeout: 30_000 }).toBe('pane-page: Payment steps');
  await expect.poll(async () => (await shown(app, page)).y, { timeout: 10_000 }).toBeGreaterThan(500);
  await expect(page.getByTestId('approval-summary-source')).toHaveText('payments.html');
  await expect(page.getByTestId('approval-summary')).toContainText('walled off, no network');
  await shot('2-second-page');

  // Page to web page, in the in-app browser's session: nothing says where the click came from.
  requests.length = 0;
  await click(app, page, '#web');
  await expect.poll(() => heading(app, page), { timeout: 30_000 }).toBe('http: Card rules');
  expect(requests[0]?.referer).toBeUndefined();
  await expect(page.getByTestId('approval-summary-source')).toHaveText('Card rules');
  await expect(page.getByTestId('approval-summary')).not.toContainText('walled off');
  await shot('3-web-page');
  await click(app, page, '#more');
  await expect.poll(() => heading(app, page), { timeout: 30_000 }).toBe('http: Chargebacks');

  // Back through the web page's own link, the web page and the second page, to the first where it was scrolled.
  await back.click();
  await expect.poll(() => heading(app, page), { timeout: 10_000 }).toBe('http: Card rules');
  await back.click();
  await expect.poll(() => heading(app, page), { timeout: 10_000 }).toBe('pane-page: Payment steps');
  expect((await shown(app, page)).y).toBeGreaterThan(500);
  await back.click();
  await expect.poll(() => heading(app, page), { timeout: 10_000 }).toBe('pane-page: Checkout plan');
  expect((await shown(app, page)).y).toBeGreaterThan(300);
  await expect(back).toBeDisabled();
  await shot('4-back-where-it-was');
  // Still walled: no network, no storage of the browser's.
  expect(await inApprovalPage(app, 'fetch("http://127.0.0.1:9/").then(() => "reached", () => "blocked")', (await shown(app, page)).id)).toBe('blocked');
  await forward.click();
  await expect.poll(() => heading(app, page), { timeout: 10_000 }).toBe('pane-page: Payment steps');
  await forward.click();
  await expect.poll(() => heading(app, page), { timeout: 10_000 }).toBe('http: Card rules');
  await forward.click();
  await expect.poll(() => heading(app, page), { timeout: 10_000 }).toBe('http: Chargebacks');
  for (let step = 0; step < 3; step++) {
    await back.click();
    await page.waitForTimeout(500);
  }
  await expect.poll(() => heading(app, page), { timeout: 10_000 }).toBe('pane-page: Checkout plan');

  // An open find searches the page on screen, not one kept behind it.
  await forward.click();
  await expect.poll(() => heading(app, page), { timeout: 10_000 }).toBe('pane-page: Payment steps');
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('refund');
  const found = page.getByRole('search', { name: 'Find in tab' }).locator('[aria-live="polite"]');
  await expect(found).toHaveText(/of [1-9]/, { timeout: 10_000 });
  await back.click();
  await expect(found).toHaveText(/no results|0 of 0/i, { timeout: 10_000 });
  await forward.click();
  await expect(found).toHaveText(/of [1-9]/, { timeout: 10_000 });
  await page.getByRole('search', { name: 'Find in tab' }).getByRole('textbox').press('Escape');
  await back.click();
  await expect.poll(() => heading(app, page), { timeout: 10_000 }).toBe('pane-page: Checkout plan');

  // Links Pane won't open say so; a file outside reads the same whether or not it is there.
  const refused = page.locator('[data-testid="approval-page-layer"]:not([inert]) [data-testid="approval-page-refused"]');
  for (const [link, words] of [['#outside', "Pane won't open salaries.html: it's outside"], ['#gone', "Pane won't open none.html: it's outside"], ['#chat', 'not slack: links']] as const) {
    await click(app, page, link);
    await expect(refused).toContainText(words, { timeout: 15_000 });
    await expect(page.getByTestId('approval-summary')).not.toContainText('walled off');
    if (link === '#outside') await shot('5-refused');
    await back.click();
    await expect.poll(() => heading(app, page), { timeout: 10_000 }).toBe('pane-page: Checkout plan');
  }

  // The comment nobody sent is still in Decide.
  await page.getByRole('tab', { name: /Decide/ }).click();
  await expect(page.getByTestId('approval-reply-box')).toHaveValue('Looks right, but check refunds');
  await shot('6-comment-kept');
}

test('a link in an approval\'s page opens in place, with Back and Forward, here and from another machine', async ({ baseURL }) => {
  test.setTimeout(6 * 60_000);
  const requests: http.IncomingHttpHeaders[] = [];
  const site = http.createServer((request, response) => {
    if (request.url === '/guide' || request.url === '/more') requests.push(request.headers);
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(request.url === '/more' ? '<title>Chargebacks</title><h1>Chargebacks</h1>' : '<title>Card rules</title><body style="font:16px/1.6 system-ui;margin:40px"><h1>Card rules</h1><p>How card payments are settled.</p><a id="more" href="/more">Chargebacks</a>');
  });
  await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve));
  // SAFETY: a server listening on a TCP port answers its AddressInfo.
  const port = (site.address() as AddressInfo).port;
  const a = isolatedPane('links-a', { PANE_DISABLE_TAILSCALE: '1' });
  const b = isolatedPane('links-b', { PANE_DISABLE_TAILSCALE: '1' });
  const summary = brief(path.join(a.root, 'brief'), port);
  const code = connectionCode(a);
  let card: ChildProcess | undefined;
  const A = await launchIsolated(a, baseURL);
  try {
    await dismissDialogs(A.page);
    card = spawn(path.join(a.paneDir, 'bin', 'runpane'), ['notify', '--ui', 'approve', '--title', TITLE,
      '--context', JSON.stringify({ needs_you: { why: 'The plan is in the Explainer.', summary } }), '--json'], { env: a.env });
    card.stderr?.on('data', (chunk: Buffer) => console.log(`[card] ${chunk}`));
    const B = await launchIsolated(b, baseURL);
    try {
      await dismissDialogs(B.page);
      await B.page.evaluate(async (connection) => window.electronAPI.remoteDaemon.importConnectionCode(connection, { connect: true }), code);
      await journey(B.app, B.page, 'b', requests);
    } finally {
      await B.app.close();
    }
    await journey(A.app, A.page, 'a', requests);
  } finally {
    card?.kill();
    site.close();
    await A.app.close();
  }
});
