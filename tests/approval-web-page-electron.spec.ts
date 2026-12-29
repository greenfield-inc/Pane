import { expect, test, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { clickInApprovalPage, inApprovalPage } from './approvalPageGuest';
import { dismissDialogs, evaluateInMain, isolatedPane, launchIsolated, runpane } from './isolatedPane';

/**
 * A card's web page in the desktop app, with a real <webview>: a site whose sign-in lives in the open
 * page (sessionStorage) and that was asked for once stays signed in, scrolled and typed in through
 * every way of leaving it.
 */

const CARD = 'Q-2: Approve the shop page';
const OTHER = 'Q-1: Approve the colours';
const SITE = `<!doctype html><title>Sign in</title><body><h1>Sign in</h1><button id="in">Sign in</button><input id="note"><div style="height:3000px"></div>
<script>
  const show = () => { const on = sessionStorage.getItem('user'); document.title = on ? 'Orders' : 'Sign in'; document.querySelector('h1').textContent = document.title; };
  document.getElementById('in').onclick = () => { sessionStorage.setItem('user', 'demo'); history.pushState({}, '', '/orders'); show(); };
  show();
</script>`;

const web = (page: Page) => page.getByTestId('card-web-page');
const tab = (page: Page, name: RegExp) => page.getByTestId('approval-tabs').getByRole('tab', { name });

test('a card\'s web page keeps its sign-in, history, text and scroll while the person is elsewhere', async ({ baseURL }) => {
  test.setTimeout(4 * 60_000);
  const pane = isolatedPane('approval-web-page');
  const loads: string[] = [];
  const server = createServer((request, response) => {
    if (request.url !== '/favicon.ico') loads.push(request.url ?? '');
    response.setHeader('content-type', 'text/html');
    response.end(SITE);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  // SAFETY: a server listening on a TCP port reports an AddressInfo.
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cards: ChildProcess[] = [];
  const { app, page } = await launchIsolated(pane, baseURL);
  try {
    await dismissDialogs(page);
    await expect.poll(() => runpane(pane, ['sessions', 'list', '--json']).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
    const post = (title: string, extra: string[] = []) => cards.push(spawn(path.join(pane.paneDir, 'bin', 'runpane'),
      ['notify', '--ui', 'approve', '--title', title, '--context', 'Is it ready?', ...extra, '--json'], { env: pane.env }));
    post(OTHER);
    post(CARD, ['--links', JSON.stringify([{ label: 'Shop', url: `http://${host}/` }])]);
    const openCard = () => expect(async () => {
      await dismissDialogs(page);
      if (await page.getByTestId('approvals-nav').getAttribute('aria-pressed') !== 'true') await page.getByTestId('approvals-nav').click({ timeout: 3_000 });
      await page.getByText(CARD).first().click({ timeout: 3_000 });
      await expect(page.getByTestId('approval-title')).toHaveText(CARD, { timeout: 3_000 });
    }).toPass({ timeout: 90_000 });
    await openCard();
    await tab(page, /^Shop/).click();

    const guest = () => web(page).locator('webview').evaluate((element) => {
      try {
        // SAFETY: the page's element is an Electron <webview>.
        return (element as Electron.WebviewTag).getWebContentsId();
      } catch {
        return 0;
      }
    });
    await expect.poll(guest, { timeout: 20_000 }).toBeGreaterThan(0);
    const id = await guest();
    const read = () => inApprovalPage<string>(app, '[location.pathname, sessionStorage.getItem("user"), document.getElementById("note").value, Math.round(scrollY), history.length].join(" ")', id);
    await expect.poll(() => inApprovalPage<string>(app, 'document.title', id).catch(() => ''), { timeout: 20_000 }).toBe('Sign in');
    await clickInApprovalPage(app, '#in', id);
    await expect(page.getByTestId('approval-web-page')).toContainText(`Orders· ${host}`);
    await inApprovalPage(app, 'document.getElementById("note").value = "parcels"; scrollTo(0, 700)', id);
    const left = await read();
    expect(left).toBe('/orders demo parcels 700 2');

    const kept = async () => {
      await expect(web(page)).toHaveAttribute('data-shown', 'true');
      expect(await guest()).toBe(id);
      await expect.poll(read).toBe(left);
      expect(loads).toEqual(['/']);
    };
    const muted = () => evaluateInMain(app, ({ webContents }, wanted) => webContents.fromId(wanted)?.isAudioMuted(), id);

    await tab(page, /Decide/).click();
    await expect(web(page)).toHaveAttribute('data-shown', 'false');
    await expect.poll(muted).toBe(true);
    // A hidden page that focuses its own field takes no keys from the person.
    await page.getByTestId('approval-reply-box').click();
    await inApprovalPage(app, 'document.getElementById("note").focus({ preventScroll: true })', id);
    await page.keyboard.type('Looks right');
    await expect(page.getByTestId('approval-reply-box')).toHaveValue('Looks right');
    await tab(page, /^Shop/).click();
    await kept();
    await expect.poll(muted).toBe(false);

    await page.getByText(OTHER).first().click();
    await expect(page.getByTestId('approval-title')).toHaveText(OTHER);
    await page.getByText(CARD).first().click();
    await tab(page, /^Shop/).click();
    await kept();

    // Approvals closed, another view shown, and back.
    await page.getByTestId('approvals-nav').click();
    await expect(page.getByTestId('approval-column')).toHaveCount(0);
    await expect(web(page)).toHaveAttribute('data-shown', 'false');
    await openCard();
    await tab(page, /^Shop/).click();
    await kept();

    await page.getByTestId('approval-tabs').getByTestId('expand-tab').click();
    await expect(page.getByTestId('expandable-region')).toHaveAttribute('data-expanded', 'true');
    await page.getByTestId('expanded-bar').getByTestId('expand-tab').click();
    await expect(page.getByTestId('expandable-region')).toHaveAttribute('data-expanded', 'false');
    await kept();
    await page.screenshot({ path: test.info().outputPath('kept.png') });

    // Its history came along, and Refresh starts it over from the link's address.
    await page.getByTestId('approval-page-back').click();
    await expect.poll(() => inApprovalPage<string>(app, 'location.pathname', id)).toBe('/');
    await tab(page, /^Shop/).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Refresh' }).click();
    await expect.poll(() => loads.length).toBe(2);
    expect(await guest()).not.toBe(id);
  } finally {
    for (const child of cards) child.kill();
    server.close();
    await app.close();
    rmSync(pane.root, { recursive: true, force: true });
  }
});
