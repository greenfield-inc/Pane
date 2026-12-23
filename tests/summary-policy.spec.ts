import { test, expect } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { DEFAULT_NOTIFY_SETTINGS, NOTIFY_SUMMARY_CSP, type NotifyItem } from '../shared/types/notify';
import { gotoApp, installElectronApiMock } from './electronApiMock';
import { summaryPage } from '../main/src/services/notify/summaryPage';
import { SUMMARY_FRAME_SANDBOX } from '../shared/utils/summaryPolicy';

/**
 * An approval's Explainer in a real HTML parser: the no-scripts policy must be the first element
 * of the real head, no script in the page may run, and nothing may load from the network,
 * whatever the page's markup or leading characters do.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-summary-policy-'));
const item: NotifyItem = {
  id: 'q1', ui: 'options', state: 'waiting', createdAt: 0, title: 'Q-1: Explainer policy',
  source: { name: 'worker', agent: 'Claude' },
};

async function served(name: string, source: string): Promise<string> {
  const file = path.join(dir, `${name}.html`);
  fs.writeFileSync(file, source);
  const page = await summaryPage({ ...item, summaryPage: file });
  if (page.kind !== 'page') throw new Error(`expected the asker's page, got ${page.kind}`);
  return page.html;
}

const RAN = '<script>document.documentElement.dataset.ran = "yes"</script>';
const BEACON = '<img src="https://beacon.test/p.png">';
const PAGE = `<!doctype html><html><head>${RAN}</head><body>${BEACON}x</body></html>`;
const HOSTILE = {
  'commented-out head': `<!doctype html><!-- <head> --><html><head>${RAN}</head><body>${BEACON}x</body></html>`,
  'no head': `${RAN}${BEACON}<p>no head at all</p>`,
  'head inside a script string': `<script>var s = "<head>";</script>${RAN}${BEACON}<p>x</p>`,
  'head inside an attribute': `<html data-x="<head>"><body>${RAN}${BEACON}</body></html>`,
  'ordinary page': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title>${RAN}</head><body>${BEACON}<img src=x onerror="document.documentElement.dataset.ran='yes'"></body></html>`,
  // Characters JavaScript counts as whitespace but the HTML parser reads as text.
  'leading no-break space': ` ${PAGE}`,
  'leading ideographic space': `　${PAGE}`,
  'leading line separator': ` ${PAGE}`,
  'leading vertical tab': `\u000B${PAGE}`,
  'byte order mark and whitespace': `﻿ \n\t${PAGE}`,
  'comment before the doctype': `<!-- x -->${PAGE}`,
  'text before the doctype': `x${PAGE}`,
} satisfies Record<string, string>;

for (const [name, source] of Object.entries(HOSTILE)) {
  test(`Explainer policy holds for a page with a ${name}`, async ({ page }) => {
    const html = await served(name.replace(/\W+/g, '-'), source);
    const requests: string[] = [];
    await page.route('https://beacon.test/**', (route) => {
      requests.push(route.request().url());
      return route.fulfill({ status: 200, body: '' });
    });

    // On its own: the policy is first in the real head and stops scripts by itself.
    await page.setContent(html);
    const first = await page.evaluate(() => {
      const meta = document.head.firstElementChild;
      return meta ? [meta.tagName, meta.getAttribute('http-equiv'), meta.getAttribute('content')] : null;
    });
    expect(first).toEqual(['META', 'Content-Security-Policy', NOTIFY_SUMMARY_CSP]);
    expect(await page.evaluate(() => document.documentElement.dataset.ran ?? 'no')).toBe('no');

    // In the production frame: the same, and nothing reaches the network.
    await page.setContent('<!doctype html><body></body>');
    const inFrame = await page.evaluate(async ({ srcdoc, sandbox }) => {
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', sandbox);
      const loaded = new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
      frame.srcdoc = srcdoc;
      document.body.append(frame);
      await loaded;
      await new Promise((resolve) => setTimeout(resolve, 200));
      const doc = frame.contentDocument;
      return { policy: doc?.head.firstElementChild?.getAttribute('http-equiv') ?? null, ran: doc?.documentElement.dataset.ran ?? 'no' };
    }, { srcdoc: html, sandbox: SUMMARY_FRAME_SANDBOX });
    expect(inFrame).toEqual({ policy: 'Content-Security-Policy', ran: 'no' });
    expect(requests).toEqual([]);
  });
}

// End to end: a hostile page read from the asker's machine, shown by the real approval column.
test('the approval column\'s Explainer frame keeps a hostile page off the network and its scripts off', async ({ page }) => {
  const project = { id: 913, name: 'Explainer fixture', path: '/tmp/summary-fixture', active: true, created_at: new Date(0).toISOString(), updated_at: new Date(0).toISOString() };
  const session = {
    id: 'summary-session', name: 'Explainer pane', worktreePath: project.path, prompt: '', status: 'stopped', createdAt: new Date(0).toISOString(),
    lastActivity: new Date(0).toISOString(), output: [], jsonMessages: [], isRunning: false, permissionMode: 'ignore', projectId: project.id,
    displayOrder: 0, isFavorite: false, toolType: 'none', archived: false,
  };
  const terminal = {
    id: 'summary-terminal', sessionId: session.id, type: 'terminal', title: 'Terminal',
    state: { isActive: true, hasBeenViewed: true, customState: { isInitialized: true } },
    metadata: { createdAt: new Date(0).toISOString(), lastActiveAt: new Date(0).toISOString(), position: 0, permanent: true },
  };
  const waiting: NotifyItem = { ...item, title: 'Q-1: Ship the hostile summary?', choices: [{ label: 'Ship it', recommended: true }, { label: 'Wait' }], source: { name: 'worker', agent: 'Claude', paneId: 'worker-pane', panelId: 'worker-panel' } };
  await installElectronApiMock(page, {
    initialProjects: [project], initialSessions: [session], initialPanels: [terminal], activeProjectId: project.id,
    notifySnapshot: {
      settings: { ...DEFAULT_NOTIFY_SETTINGS }, items: [waiting], queue: [waiting.id], hidden: [], strip: null, stripSurface: null,
      pausedUntil: null, shortcutRegistered: true, showOutsideSupported: true, firstRun: false, instructionFiles: [],
    },
    machineConnections: {
      machines: [{ id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null }],
      reads: { local: { 'notify:summary-page': { kind: 'page', path: '/tmp/summary-fixture/summary.html', html: HOSTILE['leading no-break space'] } } },
    },
  });
  const requests: string[] = [];
  await page.route('https://beacon.test/**', (route) => {
    requests.push(route.request().url());
    return route.fulfill({ status: 200, body: '' });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await page.getByRole('button', { name: `Expand project ${project.name}`, exact: true }).click();
  await page.getByRole('button', { name: session.name, exact: true }).click();
  await page.getByTestId('approvals-nav').click();
  await page.getByRole('tab', { name: /Explainer/ }).click();
  const frame = page.getByTestId('approval-summary-frame');
  await expect(page.frameLocator('[data-testid="approval-summary-frame"]').locator('body')).toContainText('x');
  expect(await frame.getAttribute('sandbox')).toBe(SUMMARY_FRAME_SANDBOX);
  const inFrame = await frame.evaluate((element) => {
    // SAFETY: the test reads the frame Pane renders; it is same-origin by design.
    const doc = (element as HTMLIFrameElement).contentDocument;
    const meta = doc?.head.firstElementChild;
    return { policy: meta ? [meta.tagName, meta.getAttribute('http-equiv'), meta.getAttribute('content')] : null, ran: doc?.documentElement.dataset.ran ?? 'no' };
  });
  expect(inFrame).toEqual({ policy: ['META', 'Content-Security-Policy', NOTIFY_SUMMARY_CSP], ran: 'no' });
  await page.waitForTimeout(300);
  expect(requests).toEqual([]);
});

// T-181: the images, stylesheet and font beside an Explainer page are inlined, so they show under the
// policy, which loads data: only; an SVG's script still never runs, and nothing outside its folder is read.
test('an Explainer page shows the images, stylesheet and font beside it under the policy, and nothing hostile runs', async ({ page }) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-summary-assets-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-summary-outside-'));
  fs.mkdirSync(path.join(folder, 'shots'));
  // A 1x1 PNG.
  fs.writeFileSync(path.join(folder, 'shots', 'a.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64'));
  fs.writeFileSync(path.join(folder, 'shots', 'hostile.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><script>parent.document.documentElement.dataset.ran = "yes"</script><rect width="4" height="4"/></svg>');
  // A real font (Pane's own), loaded by an @font-face in the linked stylesheet.
  fs.mkdirSync(path.join(folder, 'fonts'));
  fs.copyFileSync(path.join(__dirname, '..', 'frontend', 'public', 'fonts', 'GeistMono-Variable.woff2'), path.join(folder, 'fonts', 'mono.woff2'));
  fs.writeFileSync(path.join(folder, 'style.css'), '@font-face{font-family:T181;src:url(fonts/mono.woff2) format("woff2")}.bg{width:4px;height:4px;background:url(shots/a.png)}.f{font-family:T181,serif}');
  fs.writeFileSync(path.join(outside, 'secret.png'), 'SECRET');
  const file = path.join(folder, 'summary.html');
  fs.writeFileSync(file, `<!doctype html><html><head><link rel="stylesheet" href="style.css"></head><body><img id="a" src="shots/a.png"><img id="svg" src="shots/hostile.svg"><img id="out" src="../${path.basename(outside)}/secret.png"><div class="bg" id="bg"></div><p class="f">font</p></body></html>`);
  const served = await summaryPage({ ...item, summaryPage: file }, 'light', [folder]);
  if (served.kind !== 'page') throw new Error(`expected the asker's page, got ${served.kind}`);
  expect(served.html).not.toContain(Buffer.from('SECRET').toString('base64'));
  await page.setContent('<!doctype html><body></body>');
  const inFrame = await page.evaluate(async ({ srcdoc, sandbox }) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', sandbox);
    const loaded = new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
    frame.srcdoc = srcdoc;
    document.body.append(frame);
    await loaded;
    await new Promise((resolve) => setTimeout(resolve, 300));
    const doc = frame.contentDocument;
    const width = (id: string) => {
      const image = doc?.getElementById(id);
      // The frame's own HTMLImageElement isn't this window's, so read the property rather than test the class.
      return image && 'naturalWidth' in image ? Number(image.naturalWidth) : -1;
    };
    const font = doc ? await doc.fonts.load('16px T181').then(faces => faces.length > 0 && doc.fonts.check('16px T181')) : false;
    const bg = doc?.getElementById('bg');
    const background = bg ? getComputedStyle(bg).backgroundImage : '';
    return { a: width('a'), svg: width('svg'), out: width('out'), background: background.slice(0, 26), font, ran: document.documentElement.dataset.ran ?? doc?.documentElement.dataset.ran ?? 'no' };
  }, { srcdoc: served.html, sandbox: SUMMARY_FRAME_SANDBOX });
  expect(inFrame).toEqual({ a: 1, svg: 4, out: 0, background: 'url("data:image/png;base64', font: true, ran: 'no' });
});

// D-680, the web app (no walled-off page there): a # link in the Explainer stays in the page (it used
// to load about:blank in the frame and turn it white), a CSS :target lightbox works, and a click on a
// plain picture opens Pane's image viewer; Esc closes it.
test('the web app\'s Explainer: # links stay in the page and a picture opens Pane\'s image viewer', async ({ page }) => {
  const project = { id: 914, name: 'Viewer fixture', path: '/tmp/viewer-fixture', active: true, created_at: new Date(0).toISOString(), updated_at: new Date(0).toISOString() };
  const session = {
    id: 'viewer-session', name: 'Viewer pane', worktreePath: project.path, prompt: '', status: 'stopped', createdAt: new Date(0).toISOString(),
    lastActivity: new Date(0).toISOString(), output: [], jsonMessages: [], isRunning: false, permissionMode: 'ignore', projectId: project.id,
    displayOrder: 0, isFavorite: false, toolType: 'none', archived: false,
  };
  const terminal = {
    id: 'viewer-terminal', sessionId: session.id, type: 'terminal', title: 'Terminal',
    state: { isActive: true, hasBeenViewed: true, customState: { isInitialized: true } },
    metadata: { createdAt: new Date(0).toISOString(), lastActiveAt: new Date(0).toISOString(), position: 0, permanent: true },
  };
  const waiting: NotifyItem = { ...item, title: 'Q-1: Check the screens', choices: [{ label: 'Ship it', recommended: true }, { label: 'Wait' }], source: { name: 'worker', agent: 'Claude', paneId: 'viewer-pane', panelId: 'viewer-panel' } };
  const dot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
  const html = await served('viewer', `<!doctype html><html><head><style>.sl{display:none}.sl:target{display:block}img{display:block}</style></head><body>
    <h1 id="top">Screens</h1><p><a id="jump" href="#far">Jump to the end</a> <a id="beside" href="next.html">Next page</a></p>
    <img id="shot" src="${dot}" alt="Sign-up screen" width="200" height="120">
    <a id="thumb" href="#big"><img src="${dot}" alt="Thumbnail" width="80" height="60"></a>
    <section class="sl" id="big">Big copy</section>
    <p id="far" style="margin-top:1500px">The end</p></body></html>`);
  await installElectronApiMock(page, {
    initialProjects: [project], initialSessions: [session], initialPanels: [terminal], activeProjectId: project.id,
    notifySnapshot: {
      settings: { ...DEFAULT_NOTIFY_SETTINGS }, items: [waiting], queue: [waiting.id], hidden: [], strip: null, stripSurface: null,
      pausedUntil: null, shortcutRegistered: true, showOutsideSupported: true, firstRun: false, instructionFiles: [],
    },
    machineConnections: {
      machines: [{ id: 'local', label: 'This computer', kind: 'local', status: 'online', offlineSince: null }],
      reads: { local: { 'notify:summary-page': { kind: 'page', path: '/tmp/viewer-fixture/summary.html', html } } },
    },
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await gotoApp(page);
  await page.getByRole('button', { name: `Expand project ${project.name}`, exact: true }).click();
  await page.getByRole('button', { name: session.name, exact: true }).click();
  await page.getByTestId('approvals-nav').click();
  await page.getByRole('tab', { name: /Explainer/ }).click();
  const frame = page.frameLocator('[data-testid="approval-summary-frame"]');
  await expect(frame.locator('h1')).toHaveText('Screens');
  await expect(page.getByTestId('approval-summary-frame')).toHaveAttribute('data-page', 'scriptless');

  await frame.locator('#jump').click();
  await expect(frame.locator('#far')).toBeInViewport();
  await expect(frame.locator('h1')).toHaveText('Screens');
  await frame.locator('#thumb img').click();
  await expect(frame.locator('#big')).toBeVisible();
  await expect(page.getByTestId('approval-image-viewer')).toHaveCount(0);

  await frame.locator('#shot').click();
  const viewer = page.getByTestId('approval-image-viewer');
  await expect(viewer).toBeVisible();
  await expect(page.getByTestId('approval-image-caption')).toContainText('Sign-up screen');
  await expect(viewer).toHaveAttribute('data-total', '1');
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  // A link to another page says it won't open here, and Back is the page again.
  await expect(page.getByTestId('approval-page-back')).toHaveCount(0);
  await frame.locator('#beside').click();
  await expect(page.getByTestId('approval-page-refused')).toHaveText('Links to other pages open only in the Pane desktop app.');
  await page.getByTestId('approval-page-back').click();
  await expect(page.getByTestId('approval-page-refused')).toBeHidden();
  await expect(page.getByTestId('approval-page-back')).toBeDisabled();
  await page.getByTestId('approval-page-forward').press('Enter');
  await expect(page.getByTestId('approval-page-refused')).toBeVisible();
  await page.getByTestId('approval-page-back').click();
  // The approval stays where it was: its Explainer, its page intact.
  await expect(page.getByRole('tab', { name: /Explainer/ })).toHaveAttribute('aria-selected', 'true');
  await expect(frame.locator('h1')).toHaveText('Screens');
});
