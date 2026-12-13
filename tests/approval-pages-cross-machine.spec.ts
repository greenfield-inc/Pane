import { expect, test, type Frame, type Page } from '@playwright/test';
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { dismissDialogs, isolatedPane, launchIsolated, runpane, type IsolatedPane } from './isolatedPane';

/**
 * T-181: an approval's pages keep their images when the person reviews it on another machine.
 * The same page linked by a second approval posted from outside any Pane gets that approval's own
 * scope, its folder only, so the sibling folder's image stays out.
 * Machine A holds the approval; machine B, a second isolated Pane connected to A over loopback,
 * shows its Explainer and linked page as HTML text in a frame, so A sends the files beside each page
 * inline. The card is posted from inside a Pane on A, so a page in the Pane's worktree may use files
 * anywhere in that worktree: the mock-up folder's `../current/x.png` shows on B. A file outside the
 * worktree still never travels.
 */

const SHOTS = process.env.PANE_T181_SHOTS;

/** A real PNG of one colour with stripes, so the image decodes with a width. */
function png(width: number, height: number, rgb: [number, number, number]): Buffer {
  const row = width * 3 + 1;
  const raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const stripe = Math.floor(x / 20) % 2 === 0;
      raw[y * row + 1 + x * 3] = stripe ? rgb[0] : 255;
      raw[y * row + 2 + x * 3] = stripe ? rgb[1] : 255;
      raw[y * row + 3 + x * 3] = stripe ? rgb[2] : 255;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function write(file: string, data: string | Buffer): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

interface FrameImage { id: string; width: number; src: string }

/** Every <img> in a frame: its id, natural width (0 when it didn't load) and how its src starts. */
function images(frame: Frame): Promise<FrameImage[]> {
  return frame.evaluate(() => [...document.images].map(image => ({ id: image.id, width: image.naturalWidth, src: image.getAttribute('src')?.slice(0, 30) ?? '' })));
}

async function frameOf(page: Page, testId: string): Promise<Frame> {
  const frame = await (await page.getByTestId(testId).elementHandle())?.contentFrame();
  if (!frame) throw new Error(`no frame in ${testId}`);
  return frame;
}

/** The BloomText layout: a mock-up folder whose pages use a screenshot in a sibling folder. */
interface Mockups { page: string; summary: string }

function mockups(worktree: string, outside: string): Mockups {
  write(path.join(worktree, 'mock/shots/a.png'), png(320, 180, [26, 127, 55]));
  write(path.join(worktree, 'current/x.png'), png(320, 180, [9, 105, 218]));
  write(outside, png(10, 10, [0, 0, 0]));
  write(path.join(worktree, 'mock/style.css'), 'body{font:15px system-ui;margin:20px}.bg{width:320px;height:40px;background:url(../current/x.png)}');
  const body = `<div class="bg" id="bg"></div><img id="a" src="shots/a.png" width="320"><img id="x" src="../current/x.png" width="320"><img id="out" src="${path.relative(path.join(worktree, 'mock'), outside)}">`;
  const page = path.join(worktree, 'mock/index.html');
  write(page, `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body><h1>Two directions</h1>${body}</body></html>`);
  const summary = path.join(worktree, 'mock/summary.html');
  write(summary, `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body><h1>Explainer: pick a direction</h1>${body}</body></html>`);
  return { page, summary };
}

/** A git repository with one commit. */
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

test('a card posted from a Pane shows its mock-ups with the worktree\'s sibling folder on another machine', async ({ baseURL }) => {
  test.setTimeout(6 * 60_000);
  const a = isolatedPane('t181-a', { PANE_DISABLE_TAILSCALE: '1' });
  const b = isolatedPane('t181-b', { PANE_DISABLE_TAILSCALE: '1' });
  // Pane checks the agent's version when it creates a tab; the tab itself runs bash.
  const bin = path.join(a.root, 'fake-bin');
  write(path.join(bin, 'claude'), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.999 (Claude Code)"; exit 0; fi\nexit 1\n');
  chmodSync(path.join(bin, 'claude'), 0o755);
  a.env.PATH = `${bin}${path.delimiter}${a.env.PATH}`;
  const repo = path.join(a.root, 'repo');
  await repository(repo);
  const code = connectionCode(a);
  const waiting: ChildProcess[] = [];
  const A = await launchIsolated(a, baseURL);
  try {
    await dismissDialogs(A.page);
    await expect.poll(() => runpane(a, ['sessions', 'list', '--json']).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
    await runpane(a, ['repos', 'add', '--path', repo, '--yes', '--json']);
    // SAFETY: `panes create --json` prints its items with these fields.
    const created = JSON.parse(await runpane(a, ['panes', 'create', '--repo', 'repo', '--name', 'bloomtext', '--agent', 'claude', '--tool-command', 'bash', '--no-focus', '--yes', '--json'])) as { items: Array<{ paneId: string; panelId: string; worktreePath: string }> };
    const pane = created.items[0];
    const outside = path.join(a.root, 'outside', 'secret.png');
    const files = mockups(pane.worktreePath, outside);
    const from = { paneId: pane.paneId, panelId: pane.panelId };
    const card = ['notify', '--ui', 'options', '--title', 'Q-1: Pick a direction for the BloomText mock-ups',
      '--context', JSON.stringify({ needs_you: { why: 'The two directions are in the linked page.', summary: files.summary } }),
      '--choices', '[{"label":"Direction A","detail":"Builds A.","recommended":true},{"label":"Direction B","detail":"Builds B."}]',
      '--links', JSON.stringify([{ label: 'Mock-ups', path: files.page }])];

    // The post-time check, as the Pane's agent runs it: the sibling folder is in the worktree, so only the file outside it is named.
    // SAFETY: `notify --check --json` prints the card and its warnings.
    const checked = JSON.parse(await runpane(a, [...card, '--check', '--json'], from)) as { warnings?: string[] };
    const pageWarnings = (checked.warnings ?? []).filter(warning => /references/.test(warning));
    expect(pageWarnings).toEqual(expect.arrayContaining([expect.stringMatching(/secret\.png: outside/)]));
    expect(pageWarnings.join('\n')).not.toContain('current/x.png');

    // The card waits on A, posted from the Pane's tab.
    const posted = spawn(path.join(a.paneDir, 'bin', 'runpane'), [...card, '--json'], { env: { ...a.env, PANE_SESSION_ID: from.paneId, PANE_PANEL_ID: from.panelId } });
    waiting.push(posted);
    posted.stderr?.on('data', (chunk: Buffer) => console.log(`[card] ${chunk}`));
    // A second, narrow approval links the same page from outside any Pane: its scope is the page's folder only.
    const narrow = spawn(path.join(a.paneDir, 'bin', 'runpane'), ['notify', '--ui', 'approve', '--title', 'Q-2: Approve the same mock-ups from outside the Pane',
      '--context', 'The same page, linked by an approval with no Pane.', '--links', JSON.stringify([{ label: 'Same page', path: files.page }]), '--json'], { env: a.env });
    waiting.push(narrow);

    // B: a second Pane, connected to A over loopback.
    const B = await launchIsolated(b, baseURL);
    try {
      await dismissDialogs(B.page);
      await B.page.evaluate(async (connection) => window.electronAPI.remoteDaemon.importConnectionCode(connection, { connect: true }), code);
      await dismissDialogs(B.page);
      await B.page.getByTestId('approvals-nav').click();
      await B.page.getByText('Q-1: Pick a direction for the BloomText mock-ups').first().click({ timeout: 60_000 });

      // The Explainer: the screenshot beside it, the one in the sibling folder (also a stylesheet background), not the one outside.
      await B.page.getByRole('tab', { name: /Explainer/ }).click();
      await expect(B.page.frameLocator('[data-testid="approval-summary-frame"]').locator('h1').first()).toContainText('Explainer: pick a direction', { timeout: 30_000 });
      const summary = await frameOf(B.page, 'approval-summary-frame');
      await expect.poll(async () => (await images(summary)).map(image => [image.id, image.width > 0]), { timeout: 10_000 }).toEqual([['a', true], ['x', true], ['out', false]]);
      expect(await summary.evaluate(() => getComputedStyle(document.getElementById('bg') ?? document.body).backgroundImage.slice(0, 26))).toBe('url("data:image/png;base64');
      await shot(B.page, 'b-summary');

      // The linked page: the same.
      await B.page.getByRole('tab', { name: /Mock-ups/ }).click();
      await expect(B.page.frameLocator('[data-testid="approvals-machine-page"]').locator('h1').first()).toContainText('Two directions', { timeout: 30_000 });
      const linked = await frameOf(B.page, 'approvals-machine-page');
      await expect.poll(async () => (await images(linked)).map(image => [image.id, image.width > 0]), { timeout: 10_000 }).toEqual([['a', true], ['x', true], ['out', false]]);
      const sources = await images(linked);
      expect(sources.find(image => image.id === 'x')?.src).toMatch(/^data:image\/png;base64/);
      expect(sources.find(image => image.id === 'out')?.src).not.toMatch(/^data:/);
      await shot(B.page, 'b-linked-page');

      // The narrow approval, the same page: its own scope applies, so the sibling folder's image stays on A.
      await B.page.getByText('Q-2: Approve the same mock-ups from outside the Pane').first().click({ timeout: 60_000 });
      await B.page.getByRole('tab', { name: /Same page/ }).click();
      await expect(B.page.frameLocator('[data-testid="approvals-machine-page"]').locator('h1').first()).toContainText('Two directions', { timeout: 30_000 });
      const narrowFrame = await frameOf(B.page, 'approvals-machine-page');
      await expect.poll(async () => (await images(narrowFrame)).map(image => [image.id, image.width > 0]), { timeout: 10_000 }).toEqual([['a', true], ['x', false], ['out', false]]);
      await shot(B.page, 'b-narrow-page');
    } finally {
      await B.app.close();
    }
  } finally {
    for (const child of waiting) child.kill();
    await A.app.close();
  }
});
