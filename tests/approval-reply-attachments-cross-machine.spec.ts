import { expect, test, type Page } from '@playwright/test';
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { dismissDialogs, isolatedPane, launchIsolated, runpane, type IsolatedPane } from './isolatedPane';

/**
 * An approval asked on machine A takes files on machine B, a second isolated Pane connected to A over
 * loopback, with a comment and with words submitted beside a pick: the pasted image is copied to the
 * asking Pane on A, and the agent on A receives its path there.
 */

const SHOTS = process.env.PANE_REPLY_ATTACH_SHOTS;
/** A one-pixel PNG: real image bytes, compared byte for byte on A. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

function write(file: string, data: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
}

function repository(folder: string): Promise<void> {
  mkdirSync(folder, { recursive: true });
  return new Promise((resolve, reject) => execFile('sh', ['-c', 'git init -q -b main && echo hi > README.md && git add . && git -c user.email=qa@example.com -c user.name=qa commit -qm init'], { cwd: folder }, error => (error ? reject(error) : resolve())));
}

/** A's remote listener on loopback and the code B connects with (its SSH tunnel dropped: both run here). */
function connectionCode(a: IsolatedPane): string {
  const setup = execFileSync(process.execPath, [path.resolve('scripts/pane-remote-setup.js'), '--pane-dir', a.paneDir, '--label', 'Machine A', '--listen-port', '42199', '--auto-listen-port', '--prefer-tunnel', 'ssh', '--no-install-service', '--no-tailscale-serve'], { env: a.env, encoding: 'utf8' });
  const raw = /pane-remote:\/\/(\S+)/.exec(setup)?.[1];
  if (!raw) throw new Error(`no connection code in:\n${setup}`);
  const decoded = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  delete decoded.tunnel;
  return `pane-remote://${Buffer.from(JSON.stringify(decoded)).toString('base64url')}`;
}

/** Types words and pastes an image into the comment box, and waits until the image is copied to A with no refusal. */
async function writeWithImage(page: Page, words: string, name: string): Promise<void> {
  const box = page.getByTestId('approval-reply-box');
  await box.fill(words);
  await expect(page.getByTestId('approval-attach')).toBeVisible();
  await box.evaluate((element, image) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob(image.bytes), c => c.charCodeAt(0))], image.name, { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, { bytes: PNG.toString('base64'), name });
  await expect(page.getByTestId('approval-attachment')).toHaveCount(1);
  await expect(page.getByTestId('approval-attachment')).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });
  await expect(page.getByTestId('approval-attach-problems')).toHaveCount(0);
}

/** A's agent gets the words, then the file's path on A, and the file there holds the pasted bytes. */
async function expectArrived(a: IsolatedPane, output: () => string, words: string, name: string): Promise<void> {
  await expect.poll(output, { timeout: 30_000 }).toContain(words);
  const sent = new RegExp(`/\\S+/${name}`).exec(output().replace(/\\n/g, '\n'))?.[0];
  expect(sent?.startsWith(a.root)).toBe(true);
  expect(existsSync(sent ?? '')).toBe(true);
  expect(readFileSync(sent ?? '').equals(PNG)).toBe(true);
}

/**
 * `merged`: B stays on its own machine and shows A's approval in its Approvals column, beside its own.
 * `switched`: B's window has switched to show machine A.
 */
for (const view of ['merged', 'switched'] as const) test(`an image pasted into a comment, and into words sent with a pick, on another machine reaches the asking agent as a path on its own machine (${view})`, async ({ baseURL }) => {
  test.setTimeout(6 * 60_000);
  const a = isolatedPane(`reply-attach-${view}-a`, { PANE_DISABLE_TAILSCALE: '1' });
  const b = isolatedPane(`reply-attach-${view}-b`, { PANE_DISABLE_TAILSCALE: '1' });
  // Pane checks the agent's version when it creates a tab; the tab itself runs bash.
  const bin = path.join(a.root, 'fake-bin');
  write(path.join(bin, 'claude'), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.999 (Claude Code)"; exit 0; fi\nexit 1\n');
  chmodSync(path.join(bin, 'claude'), 0o755);
  a.env.PATH = `${bin}${path.delimiter}${a.env.PATH}`;
  const repo = path.join(a.root, 'repo');
  await repository(repo);
  const code = connectionCode(a);
  const calls: ChildProcess[] = [];
  const A = await launchIsolated(a, baseURL);
  try {
    await dismissDialogs(A.page);
    await expect.poll(() => runpane(a, ['sessions', 'list', '--json']).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
    await runpane(a, ['repos', 'add', '--path', repo, '--yes', '--json']);
    // SAFETY: `panes create --json` prints its items with these fields.
    const created = JSON.parse(await runpane(a, ['panes', 'create', '--repo', 'repo', '--name', 'asker', '--agent', 'claude', '--tool-command', 'bash', '--no-focus', '--yes', '--json'])) as { items: Array<{ paneId: string; panelId: string }> };
    const pane = created.items[0];

    /** The agent on A runs `runpane notify` from its Pane's tab, and waits; returns what the call has printed. */
    const notify = (...args: string[]) => {
      const call = spawn(path.join(a.paneDir, 'bin', 'runpane'), ['notify', ...args, '--json'], { env: { ...a.env, PANE_SESSION_ID: pane.paneId, PANE_PANEL_ID: pane.panelId } });
      calls.push(call);
      let printed = '';
      call.stdout?.on('data', (chunk: Buffer) => { printed += chunk.toString(); });
      call.stderr?.on('data', (chunk: Buffer) => console.log(`[card] ${chunk}`));
      return () => printed;
    };
    const asked = notify('--ui', 'options', '--title', 'Q-1: Which example should the page use?', '--context', 'The page needs one example image.', '--choices', '[{"label":"A photo"},{"label":"A drawing"}]');

    const B = await launchIsolated(b, baseURL);
    try {
      await dismissDialogs(B.page);
      await B.page.evaluate(async (connection) => window.electronAPI.remoteDaemon.importConnectionCode(connection.code, { connect: connection.connect }), { code, connect: view === 'switched' });
      await dismissDialogs(B.page);
      await B.page.getByTestId('approvals-nav').click();
      await B.page.getByText('Q-1: Which example should the page use?').first().click({ timeout: 60_000 });

      await writeWithImage(B.page, 'Is a normal example like this one fine?', 'comment.png');
      if (SHOTS) {
        // The sidebar lists this computer's real SSH hosts; the screenshot leaves them out.
        await B.page.evaluate(() => document.querySelectorAll('[data-testid^="ssh-host"], [aria-label="SSH hosts"]').forEach(node => node.remove()));
        await B.page.screenshot({ path: path.join(SHOTS, `b-reply-attached-${view}.png`) });
      }
      await B.page.getByTestId('approval-comment').click();
      await expectArrived(a, asked, 'Is a normal example like this one fine?', 'comment.png');
      expect(asked()).toMatch(/"comment":\s*true/);
      await expect(B.page.getByTestId('approval-attachment')).toHaveCount(0);

      // The agent answers on the card, which stays with the person: they pick, and send words and an image along.
      const answered = notify('--update', 'Q-1', '--what-changed', 'Yes, that one works.');
      await expect(B.page.getByText('Yes, that one works.').first()).toBeVisible({ timeout: 30_000 });
      await B.page.getByRole('radio', { name: /A drawing/ }).click();
      await writeWithImage(B.page, 'Then draw it like this', 'submitted.png');
      await B.page.getByTestId('approval-submit').click();
      await expectArrived(a, answered, 'Then draw it like this', 'submitted.png');
      expect(answered()).toMatch(/"picks":\s*\[\s*"A drawing"\s*\]/);
    } finally {
      await B.app.close();
    }
  } finally {
    calls.forEach(call => call.kill());
    await A.app.close();
  }
});
