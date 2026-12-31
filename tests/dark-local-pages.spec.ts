import { expect, test } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { dismissDialogs, evaluateInMain, isolatedPane, launchIsolated, runpane } from './isolatedPane';

/**
 * A local page with dark rules and no `color-scheme` gets dark scroll bars and fields in the app, in
 * a browser tab and as an approval's Explainer, and follows Pane's theme while open. Which pages
 * count is local-page-scheme.spec.ts.
 */

const TITLE = 'Q-1: Approve the garden plan';
const DARK = '@media (prefers-color-scheme: dark){body{background:#111;color:#eee}}';
const pageHtml = (head: string) => `<!doctype html><html><head>${head}</head><body><h1>Garden plan</h1><input type="checkbox"><div style="height:3000px"></div></body></html>`;

test('dark local pages follow Pane in a browser tab and an approval', async ({ baseURL }) => {
  test.setTimeout(4 * 60_000);
  const pane = isolatedPane('dark-local-pages');
  const bin = path.join(pane.root, 'fake-bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.999 (Claude Code)"; exit 0; fi\nexit 1\n');
  chmodSync(path.join(bin, 'claude'), 0o755);
  pane.env.PATH = `${bin}${path.delimiter}${pane.env.PATH}`;
  const repo = path.join(pane.root, 'repo');
  mkdirSync(repo);
  const write = (name: string, text: string) => { writeFileSync(path.join(repo, name), text); return path.join(repo, name); };
  write('plan.css', DARK);
  const inline = pathToFileURL(write('inline.html', pageHtml(`<style>${DARK}</style>`))).href;
  const linked = pathToFileURL(write('linked.html', pageHtml('<link rel="stylesheet" href="plan.css">'))).href;
  const lightOnly = pathToFileURL(write('light.html', pageHtml('<style>body{background:#fff}</style>'))).href;
  const explainer = write('explainer.html', pageHtml(`<style>${DARK}</style>`));
  execFileSync('sh', ['-c', 'git init -q -b main && git add . && git -c user.email=qa@example.com -c user.name=qa commit -qm init'], { cwd: repo });

  const { app, page } = await launchIsolated(pane, baseURL);
  let card: ReturnType<typeof spawn> | undefined;
  try {
    await dismissDialogs(page);
    await expect.poll(() => runpane(pane, ['sessions', 'list', '--json']).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
    const setTheme = (theme: 'dusk' | 'light-rounded') => page.evaluate(choice => window.electronAPI.config.update({ appearanceMode: 'fixed', theme: choice }), theme);
    /** The scheme the browser's own parts use in the newest page at `start`. */
    const scheme = (start: string) => evaluateInMain(app, async ({ webContents }, address) => {
      const guest = webContents.getAllWebContents().filter(contents => contents.getType() === 'webview' && contents.getURL().startsWith(address)).sort((a, b) => b.id - a.id)[0];
      if (!guest || guest.isLoading()) return 'not loaded';
      const color = await guest.executeJavaScript(`(() => { const part = document.createElement('i'); part.style.color = 'CanvasText'; document.body.append(part); const { color } = getComputedStyle(part); part.remove(); return color; })()`);
      return color === 'rgb(255, 255, 255)' ? 'dark' : 'light';
    }, start);
    const expectScheme = (start: string, wanted: string) => expect.poll(() => scheme(start), { timeout: 30_000, message: start }).toBe(wanted);

    await setTheme('dusk');
    await runpane(pane, ['repos', 'add', '--path', repo, '--yes', '--json']);
    // SAFETY: `panes create --json` prints its items with these fields.
    const created = JSON.parse(await runpane(pane, ['panes', 'create', '--repo', 'repo', '--name', 'plans', '--agent', 'claude', '--tool-command', 'bash', '--focus', '--yes', '--json'])) as { items: Array<{ paneId: string; panelId: string }> };
    const open = (url: string) => runpane(pane, ['panels', 'open', '--url', url, '--source', 'agent', '--yes', '--json'], created.items[0]);
    await open(lightOnly);
    await expectScheme(lightOnly, 'light');
    await open(linked);
    await expectScheme(linked, 'dark');
    await open(inline);
    await expectScheme(inline, 'dark');
    await setTheme('light-rounded');
    await expectScheme(inline, 'light');
    await setTheme('dusk');
    await expectScheme(inline, 'dark');

    card = spawn(path.join(pane.paneDir, 'bin', 'runpane'), ['notify', '--ui', 'approve', '--title', TITLE,
      '--context', JSON.stringify({ needs_you: { why: 'The plan is in the Explainer.', summary: explainer } }), '--json'], { env: pane.env });
    await expect(async () => {
      if (await page.getByTestId('approvals-nav').getAttribute('aria-pressed') !== 'true') await page.getByTestId('approvals-nav').click({ timeout: 3_000 });
      await page.getByText(TITLE).first().click({ timeout: 3_000 });
      await page.getByRole('tab', { name: /Explainer/ }).click({ timeout: 3_000 });
    }).toPass({ timeout: 60_000 });
    for (const [theme, wanted] of [[undefined, 'dark'], ['light-rounded', 'light'], ['dusk', 'dark']] as const) {
      if (theme) await setTheme(theme);
      await expectScheme('pane-page://', wanted);
    }
  } finally {
    card?.kill();
    await app.close().catch(() => undefined);
  }
});
