import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import type { NotifyItem, NotifySnapshot } from '../shared/types/notify';
import { gotoApp, installElectronApiMock } from './electronApiMock';
import { notifyFixture } from './fixtures/notifySnapshot';

/**
 * Links in an approval's page, in the real renderer: Back and Forward, the bar, refusals and the kept
 * comment. Chromium has no <webview>, so an iframe stands in for it here, reporting clicks as Pane's
 * preload does. The walls and the holding machine's rule have their own tests; the whole journey in
 * the app is approval-page-links.spec.ts.
 */

const SHOTS = process.env.PANE_LINKS_SHOTS;
const STYLE = '<style>:root{color-scheme:light dark}body{font:16px/1.6 system-ui;margin:0;padding:28px 34px;background:#fff;color:#1c1f24}h1{font-size:28px;margin:0 0 8px}h2{font-size:19px;margin:28px 0 6px}a{color:#0b62d6}td{padding:9px 10px;border-bottom:1px solid #8884}table{border-collapse:collapse;width:100%;margin:14px 0}.dark body{background:#1b1e25;color:#e4e7ec}.dark a{color:#8ab8ff}</style>';
const rows = (items: string[][]) => `<table>${items.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</table>`;
const BRIEF = `${STYLE}<h1>Checkout plan</h1><p>One page to pay instead of three.</p>${rows([['Address', 'Filled in from the last order'], ['Delivery', 'Two choices, cheapest first'], ['Card', 'Saved cards on top']])}
  <h2>Why now</h2><p>Four in ten people leave between the second and third page. One page keeps everything they typed in view.</p>
  <h2>What stays the same</h2><p>Prices, taxes and delivery times are worked out as they are today. Orders already placed are not touched.</p>
  <h2>Read more</h2><p><a id="next" href="details/payments.html#refunds">Payment steps and refunds</a></p><p><a id="outside" href="../private/budget.html">Team budget</a> · <a id="chat" href="slack://open">Chat</a></p><div style="height:700px"></div>`;
const PAYMENTS = `${STYLE}<h1>Payment steps</h1><p>What happens after someone presses Pay.</p>${rows([['1', 'The card is checked'], ['2', 'The order is saved'], ['3', 'The receipt is sent']])}<div style="height:700px"></div>
  <h2 id="refunds">Refunds</h2><p>A refund goes back to the same card, usually within five days.</p>${rows([['Full refund', 'One press, same day'], ['Part refund', 'Pick the items'], ['After 90 days', 'By bank transfer']])}<p>The bank's own <a id="web" href="https://bank.example/rules">card rules</a> say when a refund can be turned down.</p><div style="height:700px"></div>`;
interface WebPageStub { title: string; html: string }
type LinkedAnswer = { kind: 'page'; path: string; html: string } | { kind: 'refused'; message: string };
interface GuestEvent { channel?: string; args?: Array<{ kind: string; url?: string; href?: string; swap?: boolean }> }
const WEB = {
  'https://bank.example/rules': { title: 'Card rules', html: `${STYLE}<h1>Card rules</h1><p>When a refund can be turned down, and how long people have to ask.</p><p><a id="more" href="https://bank.example/chargebacks">Chargebacks</a></p>` },
  'https://bank.example/chargebacks': { title: 'Chargebacks', html: `${STYLE}<h1>Chargebacks</h1><p>What to send when a payment is disputed.</p>` },
} satisfies Record<string, WebPageStub>;

/** An iframe in each <webview>, with the few Electron methods the page area uses. */
function standInForWebviews({ web, answers, outdated }: { web: Record<string, WebPageStub>; answers: Record<string, LinkedAnswer>; outdated: boolean }): void {
  const pages = new Map<string, string>();
  window.electronAPI.approvalPages = {
    register: async (html: string) => { const url = `pane-page://${pages.size}/`; pages.set(url, html); return url; },
    release: async () => undefined,
  };
  const read = window.electronAPI.machines.read;
  const linked = async (args: unknown[]) => {
    if (outdated) throw new Error("Error invoking remote method 'machines:read': Error [ERR_HOST_OUTDATED]: studio runs an older Pane that does not have this command (notify:linked-page).");
    // SAFETY: the renderer sends `[approval, page, { href }]`.
    return { data: answers[(args[2] as { href: string }).href] };
  };
  // SAFETY: every other channel goes to the mock's own read with the caller's arguments unchanged.
  window.electronAPI.machines.read = ((machine: string, channel: string, args: unknown[]) => (channel === 'notify:linked-page' ? linked(args) : read(machine as never, channel as never, args as never))) as typeof read;
  const create = document.createElement.bind(document);
  // SAFETY: returns what the real createElement returns, with a <webview>'s methods added.
  document.createElement = ((tag: string, options?: ElementCreationOptions) => {
    const element = create(tag, options);
    if (tag !== 'webview') return element;
    // SAFETY: createElement('iframe') is an iframe.
    const frame = create('iframe') as HTMLIFrameElement;
    frame.style.cssText = 'flex:1;width:100%;border:0';
    element.append(frame);
    const visited: string[] = [];
    let at = -1;
    const url = () => visited[at] ?? '';
    const tell = (type: string, extra: GuestEvent = {}) => element.dispatchEvent(Object.assign(new Event(type), extra));
    const load = () => {
      const [address, part] = url().split('#');
      frame.srcdoc = pages.get(address) ?? web[address]?.html ?? '';
      frame.onload = () => {
        const doc = frame.contentDocument!;
        doc.documentElement.className = document.documentElement.classList.contains('dark') ? 'dark' : '';
        if (part) doc.getElementById(part)?.scrollIntoView();
        doc.addEventListener('click', (event) => {
          // SAFETY: a click's target in these pages is an element.
          const href = (event.target as Element).closest('a')?.getAttribute('href');
          if (!href) return;
          event.preventDefault();
          if (!address.startsWith('pane-page:')) { visited.splice(at + 1, visited.length, href); at += 1; load(); return; }
          tell('ipc-message', { channel: 'pane-approval-page', args: [/^[a-z]+:/.test(href) ? { kind: 'open-link', url: href, swap: event.metaKey || event.ctrlKey } : { kind: 'open-page', href }] });
        });
        tell('dom-ready');
        tell('did-navigate');
      };
    };
    const set = element.setAttribute.bind(element);
    element.setAttribute = (name: string, value: string) => {
      set(name, value);
      if (name === 'src') { visited.push(value); at = visited.length - 1; load(); }
    };
    return Object.assign(element, {
      getURL: url, getTitle: () => web[url()]?.title ?? '', getWebContentsId: () => 1, setAudioMuted: () => undefined,
      canGoBack: () => at > 0, canGoForward: () => at < visited.length - 1,
      goBack: () => { at -= 1; load(); }, goForward: () => { at += 1; load(); },
      executeJavaScript: async () => undefined, insertCSS: async () => '', removeInsertedCSS: async () => undefined,
      findInPage: () => 1, stopFindInPage: () => undefined,
    });
  }) as typeof document.createElement;
}

async function open(page: Page, { theme, machine, outdated = false }: { theme: string; machine?: string; outdated?: boolean }) {
  const fixture = notifyFixture();
  const item: NotifyItem = { ...fixture.items[0], id: 'q-1', title: 'Q-1: Approve the checkout plan', headline: undefined, links: [] };
  if (machine) Object.assign(item, { id: `${machine}:q-1`, machineId: machine, machine });
  const snapshot: NotifySnapshot = { ...fixture, items: [item], queue: [item.id] };
  const project = { id: 1, name: 'shop', path: '/tmp/shop', active: true, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' };
  await installElectronApiMock(page, {
    initialConfig: { appearanceMode: 'fixed', theme }, initialProjects: [project], notifySnapshot: snapshot,
    machineConnections: {
      machines: [{ id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null }, ...(machine ? [{ id: machine, label: machine, kind: 'remote', status: 'online', offlineSince: null } as const] : [])],
      reads: { [machine ?? 'local']: { 'notify:summary-page': { kind: 'page', path: '/work/brief/index.html', html: BRIEF } } },
    },
  });
  await page.addInitScript(standInForWebviews, {
    web: WEB, outdated,
    answers: {
      'details/payments.html#refunds': { kind: 'page', path: '/work/brief/details/payments.html', html: PAYMENTS },
      '../private/budget.html': { kind: 'refused', message: "Pane won't open budget.html: it's outside the folders this approval's pages can use." },
    },
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await page.getByTestId('approvals-nav').click();
  const column = page.getByTestId('approval-column');
  await column.getByTestId('approval-reply-box').fill('Looks right, but check refunds');
  await column.getByRole('tab', { name: /Explainer/ }).click();
  const shown = page.locator('[data-testid="approval-page-layer"]:not([inert])');
  const frame: FrameLocator = shown.frameLocator('webview iframe');
  await expect(frame.locator('h1')).toHaveText('Checkout plan');
  return { column, shown, frame, bar: column.getByTestId('approval-summary'), back: column.getByTestId('approval-page-back'), forward: column.getByTestId('approval-page-forward') };
}

const scrollTop = (frame: FrameLocator) => frame.locator('html').evaluate((root) => Math.round(root.scrollTop));

for (const { theme, machine } of [{ theme: 'light-rounded', machine: 'studio' }, { theme: 'dusk', machine: undefined }]) {
  test(`links open in place, with Back and Forward, ${machine ? 'for an approval from another computer' : 'for one from this computer'}`, async ({ page }) => {
    const { column, shown, frame, bar, back, forward } = await open(page, { theme, machine });
    const shot = async (name: string) => { if (SHOTS) await column.screenshot({ path: `${SHOTS}/${theme}-${name}.png` }); };
    await expect(back).toHaveCount(0);
    await frame.locator('html').evaluate((root) => { root.scrollTop = 160; });
    const left = await scrollTop(frame);
    expect(left).toBe(160);
    await shot('1-brief');

    await frame.locator('#next').click();
    await expect(frame.locator('h1')).toHaveText('Payment steps');
    await expect(frame.locator('#refunds')).toBeInViewport();
    await expect(bar).toContainText(machine ? 'payments.html· on studio· walled off, no network' : 'payments.html· walled off, no network');
    await expect(forward).toBeDisabled();
    await shot('2-second-page');

    await frame.locator('#web').click();
    await expect(frame.locator('h1')).toHaveText('Card rules');
    await expect(shown.locator('webview')).toHaveAttribute('partition', 'persist:pane-browser');
    await expect(bar).toContainText('Card rules· bank.example');
    await expect(bar).not.toContainText('walled off');
    await shot('3-web-page');
    await frame.locator('#more').click();
    await expect(bar).toContainText('Chargebacks');
    await shot('4-web-link');

    await back.click();
    await expect(frame.locator('h1')).toHaveText('Card rules');
    await back.click();
    await expect(frame.locator('h1')).toHaveText('Payment steps');
    await expect(shown.locator('webview')).toHaveAttribute('partition', 'pane-approval-pages');
    await back.click();
    await expect(frame.locator('h1')).toHaveText('Checkout plan');
    expect(await scrollTop(frame)).toBe(left);
    await expect(back).toBeDisabled();
    await shot('5-back');
    // By keyboard too.
    await forward.press('Enter');
    await expect(frame.locator('h1')).toHaveText('Payment steps');
    await back.press('Enter');

    await frame.locator('#outside').click();
    await expect(shown.getByTestId('approval-page-refused')).toContainText("Pane won't open budget.html: it's outside");
    await expect(bar).not.toContainText('walled off');
    await shot('6-refused');
    await back.click();
    await frame.locator('#chat').click();
    await expect(shown.getByTestId('approval-page-refused')).toContainText('not slack: links');
    await back.click();
    await expect(frame.locator('h1')).toHaveText('Checkout plan');

    await column.getByRole('tab', { name: /Decide/ }).click();
    await expect(column.getByTestId('approval-reply-box')).toHaveValue('Looks right, but check refunds');
    await shot('7-comment');
  });
}

test('an approval from a computer with an older Pane says to update it', async ({ page }) => {
  const { shown, frame, back } = await open(page, { theme: 'light-rounded', machine: 'studio', outdated: true });
  await frame.locator('#next').click();
  await expect(shown.getByTestId('approval-page-refused')).toHaveText("studio runs an older Pane that can't open a page from a link. Update Pane there, then click the link again.");
  await back.click();
  await expect(frame.locator('h1')).toHaveText('Checkout plan');
});
