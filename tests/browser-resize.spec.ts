import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { evaluateInMain, isolatedPane, launchIsolated, runpane } from './isolatedPane';

// Chromium drops a resize of a hidden window that lands while its page is being captured. The page
// Pane hosts there must end at its tab's size all the same. The overlap is forced, never timed: the
// page is kept too busy to be captured until Pane's window has changed size.

const PAGE = '<!doctype html><title>Hosted</title><h1>A hosted page</h1><div style="height:2000px"></div>';
const BUSY_MS = 2_000;

test('a page Pane hosts takes the size its tab got while the page was being captured', async ({ baseURL }) => {
  test.setTimeout(180_000);
  const pane = isolatedPane('pane-browser-resize');
  const bin = path.join(pane.root, 'fake-bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.999 (Claude Code)"; exit 0; fi\nexit 1\n');
  chmodSync(path.join(bin, 'claude'), 0o755);
  pane.env.PATH = `${bin}${path.delimiter}${pane.env.PATH}`;
  const repo = path.join(pane.root, 'repo');
  mkdirSync(repo);
  await new Promise<void>((resolve, reject) => execFile('sh', ['-c', 'git init -q -b main && echo hi > README.md && git add . && git -c user.email=qa@example.com -c user.name=qa commit -qm init'], { cwd: repo }, error => (error ? reject(error) : resolve())));
  const server = createServer((_request, response) => { response.setHeader('content-type', 'text/html'); response.end(PAGE); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  // SAFETY: a server listening on a TCP port reports an AddressInfo.
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { app, page } = await launchIsolated(pane, baseURL);
  try {
    const firstRun = (title: string) => page.getByRole('dialog', { name: title });
    await firstRun('Which agent do you use?').getByRole('button', { name: 'Skip', exact: true }).click({ timeout: 60_000 });
    await firstRun('Open your project').getByRole('button', { name: 'Skip', exact: true }).click();
    await firstRun('Take your agents with you').getByRole('button', { name: 'Skip for now', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(() => runpane(pane, ['sessions', 'list', '--json']).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
    await runpane(pane, ['repos', 'add', '--path', repo, '--yes', '--json']);
    // SAFETY: `panes create --json` prints its items with these fields.
    const created = JSON.parse(await runpane(pane, ['panes', 'create', '--repo', 'repo', '--name', 'hosted', '--agent', 'claude', '--tool-command', 'bash', '--focus', '--yes', '--json'])) as { items: Array<{ paneId: string; panelId: string }> };
    const agent = created.items[0];

    // Main hosts the page, as the window runs no Pane when the agent opens it; then the window shows it.
    const appUrl = page.url();
    await page.goto('about:blank');
    const { tab } = JSON.parse(await runpane(pane, ['browser', 'open', '--url', `${origin}/`, '--json'], agent));
    await page.goto(appUrl);
    await page.getByRole('button', { name: 'hosted', exact: true }).first().click();
    const streamed = page.locator(`[data-browser-streamed="${tab}"]`);
    await expect(streamed).toBeVisible({ timeout: 60_000 });
    const tabWidth = async () => Math.round((await streamed.boundingBox())?.width ?? 0);
    const pageWidth = () => evaluateInMain(app, ({ BrowserWindow }, url) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith(url))?.webContents.executeJavaScript('innerWidth'), origin);
    await expect.poll(async () => await pageWidth() === await tabWidth(), { timeout: 30_000 }).toBe(true);
    const before = await tabWidth();

    // The next capture finds the page busy, and Pane's window changes size while it waits.
    await evaluateInMain(app, ({ BrowserWindow }, [url, busyMs]) => {
      const windows = BrowserWindow.getAllWindows();
      const hidden = windows.find(window => window.webContents.getURL().startsWith(url));
      const shown = windows.find(window => window.isVisible() && !window.webContents.getURL().includes('notify.html'));
      if (!hidden || !shown) throw new Error('no hosted page beside Pane\'s window');
      const { debugger: link } = hidden.webContents;
      const send = link.sendCommand.bind(link);
      link.sendCommand = (method, ...rest) => {
        if (method !== 'Page.captureScreenshot') return send(method, ...rest);
        link.sendCommand = send;
        void hidden.webContents.executeJavaScript(`{ const end = Date.now() + ${busyMs}; while (Date.now() < end) { /* busy */ } }`);
        const [width, height] = shown.getContentSize();
        setImmediate(() => shown.setContentSize(width - 200, height));
        return send(method, ...rest);
      };
    }, [origin, BUSY_MS] as const);
    expect(JSON.parse(await runpane(pane, ['browser', 'screenshot', '--full-page', '--json'], agent))).toMatchObject({ ok: true });

    await expect.poll(tabWidth).toBeLessThan(before);
    await expect.poll(async () => await pageWidth() - await tabWidth(), { timeout: 15_000 }).toBe(0);
  } finally {
    await app.close();
    server.close();
  }
});
