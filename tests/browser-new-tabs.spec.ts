import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { dismissDialogs, evaluateInMain, isolatedPane, launchIsolated, runpane } from './isolatedPane';

// A new tab a page opens reaches the site as it would from Chrome: a form's data, the referrer, and
// the window the page keeps to fill in a tab it opened blank. In a real, isolated Pane.

const run = promisify(execFile);
/** Stands for a sign-on form's data: it must never be kept anywhere. */
const SECRET = 'sign-on-form-data-7c1f';

interface Arrival { method: string; headers: IncomingHttpHeaders; body: string }

/** The page (or the frame in it) that opens everything; `to` is another site. */
const opener = (to: string) => `<!doctype html><title>Opener</title>
<a id="link" href="${to}/link" target="_blank">Link</a>
<a id="same-site-link" href="/same-site-link" target="_blank">Link</a>
<form id="post" method="post" action="${to}/post" target="_blank"><input name="answer" value="${SECRET}"><input name="state" value="a b&c"></form>
<form id="multipart" method="post" action="${to}/multipart" target="_blank" enctype="multipart/form-data"><input name="answer" value="${SECRET}"><input name="file" type="file"></form>
<form id="named" method="post" action="${to}/named" target="handover"><input name="answer" value="${SECRET}"></form>
<form id="pay" method="post" action="${to}/pay" target="_blank"><input name="answer" value="${SECRET}"></form>
<form id="redirected" method="post" action="${to}/redirected" target="_blank"><input name="answer" value="${SECRET}"></form>
<script>
  const files = new DataTransfer();
  files.items.add(new File(['file contents'], 'note.txt', { type: 'text/plain' }));
  document.querySelector('[type=file]').files = files.files;
</script>`;

/** Fields a person fills in on the page the form leads to, there and in another site's frame, as card forms have. */
const FIELDS = `<style>body { margin: 20px } select, input { display: block; margin-bottom: 12px }</style>
<select id="mouse"><option>01<option>02<option>03</select><select id="arrows"><option>01<option>02<option>03</select>
<select id="letter"><option>January<option>February<option>March</select><input id="picked" type="date" value="2027-03-10"><input id="typed" type="date"><input id="card">
<div id="component"><template shadowrootmode="open"><select><option>01<option>02<option>03</select></template></div>`;

test('a new tab a page opens arrives as it would in Chrome', async ({ baseURL }) => {
  test.setTimeout(300_000);
  const pane = isolatedPane('pane-browser-new-tabs');
  const repo = path.join(pane.root, 'repo');
  mkdirSync(repo);
  await run('sh', ['-c', 'git init -q -b main && echo hi > README.md && git add . && git -c user.email=qa@example.com -c user.name=qa commit -qm init'], { cwd: repo });
  const seen = new Map<string, Arrival>();
  let site = '';
  let other = '';
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const at = request.url ?? '/';
      seen.set(at, { method: request.method ?? '', headers: request.headers, body: Buffer.concat(chunks).toString() });
      response.setHeader('content-type', 'text/html');
      if (at === '/redirected') { response.writeHead(303, { location: '/landed', 'set-cookie': 'handed=over; Path=/' }).end(); return; }
      response.end(at === '/opener' ? `${opener(other)}<iframe src="${other}/frame"></iframe>` : at === '/frame' ? opener(site) : at === '/fields' ? FIELDS : at === '/pay' ? `${FIELDS}<iframe src="${site}/fields" style="position:absolute;left:220px;top:0;width:300px;height:500px;border:0"></iframe>` : `<!doctype html><title>${at}</title><p>${at}`);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '0.0.0.0', resolve));
  // SAFETY: a server listening on a TCP port reports an AddressInfo.
  const { port } = server.address() as AddressInfo;
  site = `http://localhost:${port}`;
  other = `http://127.0.0.1:${port}`;
  let { app, page } = await launchIsolated(pane, baseURL);
  /** Runs `code` in the opener page, or in the other site's frame inside it, as a click would. */
  const inOpener = <T>(code: string, frame = false): Promise<T> => evaluateInMain(app, ({ webContents }, [at, code, frame]) => {
    const main = webContents.getAllWebContents().find(contents => contents.getURL() === at)?.mainFrame;
    return (frame ? main?.frames[0] : main)?.executeJavaScript(code, true);
  }, [`${site}/opener`, code, frame] as const);
  const windows = () => evaluateInMain(app, ({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(window => window.isVisible()).length);
  const posted = (got: Arrival | undefined, at: string, from: string, type = 'application/x-www-form-urlencoded') => {
    expect.soft(got?.method, `${at} method`).toBe('POST');
    expect.soft(got?.headers['content-type'], `${at} content type`).toContain(type);
    expect.soft(got?.body, `${at} body`).toContain(SECRET);
    expect.soft(got?.headers.referer, `${at} referrer`).toBe(`${from}/`);
    expect.soft(got?.headers.origin, `${at} origin`).toBe(from);
  };
  try {
    await dismissDialogs(page);
    await expect.poll(() => runpane(pane, ['sessions', 'list', '--json']).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
    await runpane(pane, ['repos', 'add', '--path', repo, '--yes', '--json']);
    // SAFETY: `panes create --json` prints its items with these fields.
    const created = JSON.parse(await runpane(pane, ['panes', 'create', '--repo', 'repo', '--name', 'new-tabs', '--agent', 'claude', '--tool-command', 'bash', '--focus', '--yes', '--json'])) as { items: Array<{ paneId: string; panelId: string }> };
    const from = created.items[0];
    // SAFETY: `runpane browser open --json` prints the tab it opened.
    const { tab: openerTab } = JSON.parse(await runpane(pane, ['browser', 'open', '--url', `${site}/opener`, '--json'], from)) as { tab: string };
    // A tab loads its page once it is on screen: the person has the Pane open, and the opener in it.
    await page.getByRole('button', { name: 'new-tabs', exact: true }).first().click();
    await expect(page.locator(`[data-browser-page="${openerTab}"] webview`)).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => inOpener('document.readyState')).toBe('complete');
    /** The Pane's browser tabs as Pane saves them. */
    const saved = async () => {
      const { data } = await page.evaluate(id => window.electronAPI.panels.getSessionPanels(id), from.paneId);
      // SAFETY: panels:list answers with the Pane's tabs, and a browser tab's state has these fields.
      const panels = data as Array<{ id: string; type: string; state: { customState?: { currentUrl?: string } } }>;
      return panels.filter(panel => panel.type === 'browser');
    };
    /**
     * What reached the site at `at`; says so softly, so one run names every case that fails. A link's
     * tab opens behind the one shown and loads once used, so a tab saved at that address is woken.
     */
    const arrival = async (at: string): Promise<Arrival | undefined> => {
      await expect.soft.poll(async () => {
        const waiting = seen.has(at) ? undefined : (await saved()).reverse().find(panel => panel.state.customState?.currentUrl?.endsWith(at));
        if (waiting) await runpane(pane, ['browser', 'snapshot', '--tab', waiting.id, '--json'], from).catch(() => undefined);
        return seen.has(at);
      }, { message: `${at} arrived`, timeout: 15_000 }).toBe(true);
      const got = seen.get(at);
      seen.delete(at);
      return got;
    };
    const savedAt = async (url: string) => (await saved()).filter(panel => panel.state.customState?.currentUrl === url).length;
    const visible = await windows();

    // Links: a tab each, with the referrer Chrome's default policy sends.
    await inOpener(`document.getElementById('link').click()`);
    const link = await arrival('/link');
    expect.soft(link?.method).toBe('GET');
    expect.soft(link?.headers.referer, 'a link to another site').toBe(`${site}/`);
    await expect.poll(() => savedAt(`${other}/link`)).toBe(1);
    await inOpener(`document.getElementById('same-site-link').click()`);
    expect.soft((await arrival('/same-site-link'))?.headers.referer, 'a link on the same site').toBe(`${site}/opener`);

    // Forms sent to a new tab, from the page and from another site's frame in it.
    for (const frame of [false, true]) {
      const sender = frame ? other : site;
      await inOpener(`document.getElementById('post').submit()`, frame);
      const post = await arrival('/post');
      posted(post, '/post', sender);
      expect.soft(post?.body).toBe(`answer=${SECRET}&state=a+b%26c`);
      await inOpener(`document.getElementById('multipart').submit()`, frame);
      const multipart = await arrival('/multipart');
      posted(multipart, '/multipart', sender, 'multipart/form-data; boundary=');
      expect.soft(multipart?.body).toContain('filename="note.txt"');
      expect.soft(multipart?.body).toContain('file contents');

      // A tab opened blank and then filled in: by a form naming it, and by its address.
      expect.soft(await inOpener(`(globalThis.named = open('', 'handover')) !== null`, frame), 'window.open of a named tab').toBe(true);
      await inOpener(`document.getElementById('named').submit()`, frame);
      posted(await arrival('/named'), '/named', sender);
      await inOpener(`globalThis.named?.close()`, frame);
      expect.soft(await inOpener(`(globalThis.blank = open('about:blank')) !== null`, frame), 'window.open of a blank tab').toBe(true);
      await inOpener(`{ if (globalThis.blank) blank.location = '${other}/located'; }`, frame);
      expect.soft((await arrival('/located'))?.method).toBe('GET');
    }
    await expect.soft.poll(() => savedAt(`${other}/located`), { message: 'the blank tab is a Pane tab that went to its address' }).toBe(2);

    // The site answers the form with a redirect that sets a cookie.
    await inOpener(`document.getElementById('redirected').submit()`);
    posted(await arrival('/redirected'), '/redirected', site);
    const landed = await arrival('/landed');
    expect.soft(landed?.method).toBe('GET');
    expect.soft(landed?.headers.cookie).toContain('handed=over');

    // The person fills in the page in its tab, by mouse and by keyboard, in the page and in a frame.
    await inOpener(`document.getElementById('pay').submit()`);
    posted(await arrival('/pay'), '/pay', site);
    await expect.poll(() => savedAt(`${other}/pay`)).toBe(1);
    const payTab = (await saved()).find(panel => panel.state.customState?.currentUrl === `${other}/pay`)?.id ?? '';
    const canvas = page.locator(`[data-browser-streamed="${payTab}"] canvas`);
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    const inPay = <T>(code: string, frame: boolean): Promise<T> => evaluateInMain(app, ({ webContents }, [at, code, frame]) => {
      const main = webContents.getAllWebContents().find(contents => contents.getURL() === at)?.mainFrame;
      return (frame ? main?.frames[0] : main)?.executeJavaScript(code);
    }, [`${other}/pay`, code, frame] as const);
    // The page is as wide as its tab, not a hidden window's default.
    const tabWidth = (await page.locator(`[data-browser-streamed="${payTab}"]`).boundingBox())?.width ?? 0;
    await expect.poll(async () => Math.abs(await inPay<number>('innerWidth', false) - tabWidth), { message: 'the page fills its tab' }).toBeLessThanOrEqual(1);
    for (const frame of [false, true]) {
      const where = frame ? 'in the frame' : 'in the page';
      const click = async (target: string) => {
        const at = await inPay<{ x: number; y: number }>(`(() => { const box = ${target}.getBoundingClientRect(); return { x: box.x + Math.min(box.width / 2, 12), y: box.y + box.height / 2 }; })()`, frame);
        const drawn = await canvas.boundingBox();
        const scale = (drawn?.width ?? 0) / await inPay<number>('innerWidth', false);
        await page.mouse.click((drawn?.x ?? 0) + (at.x + (frame ? 220 : 0)) * scale, (drawn?.y ?? 0) + at.y * scale);
      };
      const value = (id: string) => expect.soft.poll(() => inPay(`document.getElementById('${id}').value`, frame), { message: `${id} ${where}` });
      const opened = (id: string) => expect.poll(() => inPay(`document.getElementById('${id}').matches(':open') && document.getElementById('${id}').options[1].getBoundingClientRect().height > 0`, frame), { message: `${id} opens ${where}` }).toBe(true);
      await click(`document.getElementById('mouse')`);
      await opened('mouse');
      await click(`document.getElementById('mouse').options[2]`);
      await value('mouse').toBe('03');
      await click(`document.getElementById('arrows')`);
      await opened('arrows');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await value('arrows').toBe('02');
      await click(`document.getElementById('letter')`);
      await opened('letter');
      await page.keyboard.press('m');
      await page.keyboard.press('Enter');
      await value('letter').toBe('March');
      // In a web component.
      const inComponent = `document.getElementById('component').shadowRoot.querySelector('select')`;
      await click(inComponent);
      await expect.poll(() => inPay(`${inComponent}.matches(':open') && ${inComponent}.options[2].getBoundingClientRect().height > 0`, frame), { message: `a web component's dropdown opens ${where}` }).toBe(true);
      await click(`${inComponent}.options[2]`);
      await expect.soft.poll(() => inPay(`${inComponent}.value`, frame), { message: `a web component's dropdown ${where}` }).toBe('03');
      // The one the person left looks as its site made it.
      expect.soft(await inPay(`document.getElementById('arrows').style.length`, frame), `style left behind ${where}`).toBe(0);
      // The calendar opens under the field: its fourth row holds the days from the 21st.
      await click(`document.getElementById('picked')`);
      await expect.poll(() => inPay(`document.querySelectorAll('[popover]').length`, frame), { message: `the calendar opens ${where}` }).toBe(1);
      await click(`({ getBoundingClientRect: () => { const box = document.querySelector('[popover]').getBoundingClientRect(); return new DOMRect(box.x + 7, box.y + 7 + 28 * 4, 28, 28); } })`);
      await value('picked').toBe('2027-03-21');
      await click(`document.getElementById('typed')`);
      await page.keyboard.type('12252027');
      await page.keyboard.press('Escape');
      await value('typed').toBe('2027-12-25');
      await click(`document.getElementById('card')`);
      await page.keyboard.type('4242 a5');
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Backspace');
      // Keys and pasted text reach the page by separate routes, so a paste within milliseconds of a key can overtake it.
      await value('card').toBe('4242 ');
      await page.keyboard.insertText('4242');
      await value('card').toBe('4242 4242');
    }

    // noopener: the tab opens and the page gets no window back.
    expect.soft(await inOpener(`open('${other}/noopener', '_blank', 'noopener') === null`)).toBe(true);
    expect.soft((await arrival('/noopener'))?.method).toBe('GET');
    const before = (await saved()).length;
    expect.soft(await inOpener(`open('about:blank', '_blank', 'noopener') === null`)).toBe(true);
    await expect.soft.poll(async () => (await saved()).length, { message: 'a blank noopener tab opens' }).toBe(before + 1);

    // Everything so far was a tab. A popup with a size is still a window, linked to its page.
    expect.soft(await windows()).toBe(visible);
    expect.soft(await inOpener(`(globalThis.popup = open('${other}/popup', 'sign-in', 'width=500,height=400')) !== null`)).toBe(true);
    expect.soft((await arrival('/popup'))?.method).toBe('GET');
    await expect.soft.poll(windows).toBe(visible + 1);
    await inOpener(`globalThis.popup?.close()`);
    await expect.soft.poll(windows).toBe(visible);

    // Closing the opener leaves the tabs it opened, and nothing saved holds the form's data.
    await runpane(pane, ['browser', 'close', '--tab', openerTab, '--json'], from);
    await expect.poll(() => savedAt(`${site}/opener`)).toBe(0);
    await expect.soft.poll(() => savedAt(`${other}/landed`)).toBe(1);
    await expect.soft.poll(() => savedAt(`${other}/post`)).toBe(1);
    const tabs = await saved();
    expect(JSON.stringify(tabs)).not.toContain(SECRET);
    // A tab that loaded no longer names the page that opened it.
    await expect.soft.poll(async () => JSON.stringify(await saved())).not.toContain('openedFrom');

    // After a restart such a tab loads its address, without the form.
    const post = tabs.find(panel => panel.state.customState?.currentUrl === `${other}/post`);
    await app.close();
    seen.clear();
    ({ app, page } = await launchIsolated(pane, baseURL));
    await dismissDialogs(page);
    await expect.poll(() => runpane(pane, ['sessions', 'list', '--json']).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
    // The person shows it, and no agent calls: it is an ordinary tab, with a page of its own.
    await page.getByRole('button', { name: 'new-tabs', exact: true }).first().click();
    await page.locator(`[data-panel-id="${post?.id}"]`).first().click();
    await expect(page.locator(`[data-browser-page="${post?.id}"] webview`)).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => seen.has('/post'), { timeout: 15_000 }).toBe(true);
    expect.soft(seen.get('/post')?.method).toBe('GET');
    expect.soft(seen.get('/post')?.body).toBe('');
  } finally {
    await app.close().catch(() => undefined);
    server.close();
  }
});
