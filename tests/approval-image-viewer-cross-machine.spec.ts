import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { dismissDialogs, evaluateInMain, isolatedPane, launchIsolated, type IsolatedPane } from './isolatedPane';
import { clickInApprovalPage, inApprovalPage } from './approvalPageGuest';

/**
 * D-680: an approval's pages run walled off, and Pane's image viewer walks every image in it, on the
 * machine viewing another machine's approval. Machine A holds the approval; machine B, a second
 * isolated Pane connected to A over loopback, shows it.
 * - The page's own scripts run (its lightbox), its `#` links stay in the page (they used to blank
 *   it), and it reaches neither Pane's page, its storage nor the network.
 * - A click on a plain image opens Pane's viewer over the approval's split: ← → walk the Explainer,
 *   then the linked page, then the linked image file; Esc closes it; the approval stays on its tab.
 * - An image A shrank to send (over 8 MiB) is swapped for its original, read from A.
 */

const SHOTS = process.env.PANE_VIEWER_SHOTS;

function write(file: string, data: string | Buffer): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

/** A real PNG. `noise`: random pixels, stored uncompressed, so the file is about width × height × 3 bytes. */
function png(width: number, height: number, rgb: [number, number, number], noise = false): Buffer {
  const row = width * 3 + 1;
  const raw = noise ? randomBytes(row * height) : Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    raw[y * row] = 0;
    if (noise) continue;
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
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw, { level: noise ? 0 : 6 })), chunk('IEND', Buffer.alloc(0))]);
}

/** The Explainer: a script lightbox, a CSS :target lightbox, a # link, plain screenshots, one too big to send as it is, and a probe. */
function pages(folder: string, webrtc: { udp: number; tcp: number; hosts: string[] }) {
  write(path.join(folder, 'shots/a.png'), png(640, 360, [26, 127, 55]));
  write(path.join(folder, 'shots/thumb.png'), png(320, 180, [9, 105, 218]));
  write(path.join(folder, 'shots/js.png'), png(320, 180, [200, 80, 20]));
  // Over the 8 MiB a machine sends as it is: A shrinks it to 1600 px and marks it.
  write(path.join(folder, 'shots/huge.png'), png(2000, 1500, [0, 0, 0], true));
  write(path.join(folder, 'shots/p.png'), png(500, 300, [120, 40, 160]));
  write(path.join(folder, 'shot.png'), png(900, 4000, [20, 160, 160]));
  const summary = path.join(folder, 'summary.html');
  write(summary, `<!doctype html><html><head><meta charset="utf-8"><title>before</title><style>
body{font:15px system-ui;margin:20px}img{display:block;margin:12px 0}
.sl{display:none}.sl:target{display:block;border:4px solid #36c}#lb{display:none}#lb.on{display:block}
</style></head><body>
<h1>Explainer: screens to check</h1>
<pre id="probe">not run</pre>
<p><a id="jump" href="#far">Jump to the end</a></p>
<img id="a" src="shots/a.png" alt="Sign-up screen" width="320">
<a id="thumb-link" href="#big"><img id="thumb" src="shots/thumb.png" alt="Thumbnail" width="160"></a>
<section class="sl" id="big"><img src="shots/thumb.png" alt="Thumbnail, big" width="320"></section>
<button id="js-open" type="button"><img id="js" src="shots/js.png" alt="Opens the page's own lightbox" width="160"></button>
<div id="lb">The page's own lightbox</div>
<img id="huge" src="shots/huge.png" alt="Big screenshot" width="320">
<p id="far" style="margin-top:1600px">The end</p>
<script>
document.title = 'script ran';
document.getElementById('js-open').addEventListener('click', () => document.getElementById('lb').classList.add('on'));
const probe = {};
// The page is the top of its own process: no parent or opener to reach Pane through.
probe.top = window.top === window && window.parent === window && window.opener === null;
// Storage is the page's own, empty, at an origin no other page has.
try { probe.storage = String(localStorage.length) + ' ' + location.origin.startsWith('pane-page://'); } catch (error) { probe.storage = 'blocked'; }
try { probe.cookie = document.cookie; } catch (error) { probe.cookie = 'blocked'; }
probe.electron = typeof require + ' ' + typeof process + ' ' + typeof window.electronAPI;
// WebRTC's own sockets (STUN over UDP, TURN over TCP) to listeners the test holds: none may get a byte.
try {
  const peer = new RTCPeerConnection({ iceServers: ${JSON.stringify(webrtc.hosts.flatMap(host => [{ urls: `stun:${host}:${webrtc.udp}` }, { urls: `turn:${host}:${webrtc.tcp}?transport=tcp`, username: 'u', credential: 'p' }]))} });
  peer.createDataChannel('x');
  peer.createOffer().then(offer => peer.setLocalDescription(offer));
  probe.webrtc = 'tried';
} catch (error) { probe.webrtc = 'blocked'; }
fetch('https://example.com/').then(() => { probe.fetch = 'reached'; }, () => { probe.fetch = 'blocked'; })
  .finally(() => { document.getElementById('probe').textContent = JSON.stringify(probe); });
</script>
</body></html>`);
  const plan = path.join(folder, 'plan.html');
  write(plan, '<!doctype html><html><body><h1>The plan</h1><img id="p" src="shots/p.png" alt="Plan diagram" width="300"></body></html>');
  return { summary, plan, shot: path.join(folder, 'shot.png') };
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

/** Opens Approvals and the card: first-run dialogs can open late on a busy machine, so they are dismissed until Approvals takes the click. */
async function openCard(page: Page, title: string): Promise<void> {
  await expect(async () => {
    await dismissDialogs(page);
    // A second click would close Approvals again.
    if (await page.getByTestId('approvals-nav').getAttribute('aria-pressed') !== 'true') await page.getByTestId('approvals-nav').click({ timeout: 3_000 });
    await expect(page.getByText(title).first()).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 90_000 });
  await page.getByText(title).first().click();
}

/** The viewer's place, as "index/total". */
async function place(page: Page): Promise<string> {
  const viewer = page.getByTestId('approval-image-viewer');
  return `${await viewer.getAttribute('data-index')}/${await viewer.getAttribute('data-total')}`;
}

/** The shown page's own state: its title, its probe, whether its overlays are open, its heading and scroll. */
function pageState(app: ElectronApplication): Promise<{ title: string; probe: string; target: string; lightbox: boolean; heading: string; scrolled: boolean; href: string }> {
  return inApprovalPage(app, `({
    title: document.title,
    probe: document.getElementById('probe')?.textContent ?? '',
    target: getComputedStyle(document.getElementById('big') ?? document.body).display,
    lightbox: document.getElementById('lb')?.classList.contains('on') ?? false,
    heading: document.querySelector('h1')?.textContent ?? '',
    scrolled: window.scrollY > 0,
    href: location.href,
  })`);
}

test('another machine\'s approval: its pages run walled off, and every image opens in Pane\'s viewer', async ({ baseURL }) => {
  test.setTimeout(6 * 60_000);
  const a = isolatedPane('viewer-a', { PANE_DISABLE_TAILSCALE: '1' });
  const b = isolatedPane('viewer-b', { PANE_DISABLE_TAILSCALE: '1' });
  // Listeners a page's WebRTC would reach if the wall let it (check of #2146).
  const reached: string[] = [];
  const udp = dgram.createSocket('udp4');
  udp.on('message', (_message, from) => reached.push(`udp from ${from.address}`));
  await new Promise<void>(resolve => udp.bind(0, '0.0.0.0', resolve));
  const tcp = net.createServer(socket => { reached.push(`tcp to ${socket.localAddress}`); socket.destroy(); });
  await new Promise<void>(resolve => tcp.listen(0, '0.0.0.0', resolve));
  // This machine's loopback and its LAN address: the page may reach neither.
  const lan = Object.values(os.networkInterfaces()).flat().find(entry => entry?.family === 'IPv4' && !entry.internal)?.address;
  // SAFETY: a server listening on a TCP port answers its AddressInfo.
  const tcpAddress = tcp.address() as net.AddressInfo;
  const files = pages(path.join(a.root, 'review'), { udp: udp.address().port, tcp: tcpAddress.port, hosts: lan ? ['127.0.0.1', lan] : ['127.0.0.1'] });
  const code = connectionCode(a);
  const waiting: ChildProcess[] = [];
  const A = await launchIsolated(a, baseURL);
  try {
    await dismissDialogs(A.page);
    const card = spawn(path.join(a.paneDir, 'bin', 'runpane'), ['notify', '--ui', 'approve', '--title', 'Q-1: Check the new screens',
      '--context', JSON.stringify({ needs_you: { why: 'The screens are in the Explainer.', summary: files.summary } }),
      '--links', JSON.stringify([{ label: 'Plan', path: files.plan }, { label: 'Shot', path: files.shot }]), '--json'], { env: a.env });
    waiting.push(card);
    card.stderr?.on('data', (chunk: Buffer) => console.log(`[card] ${chunk}`));

    const B = await launchIsolated(b, baseURL);
    try {
      await dismissDialogs(B.page);
      await B.page.evaluate(async (connection) => window.electronAPI.remoteDaemon.importConnectionCode(connection, { connect: true }), code);
      await openCard(B.page, 'Q-1: Check the new screens');
      await B.page.getByRole('tab', { name: /Explainer/ }).click();

      // The page runs its own script, walled off: nothing of Pane's, no storage, no network.
      await expect.poll(async () => (await pageState(B.app).catch(() => undefined))?.probe ?? '', { timeout: 30_000 }).toContain('fetch');
      const first = await pageState(B.app);
      expect(first.title).toBe('script ran');
      expect(first.href).toMatch(/^pane-page:\/\/[0-9a-f-]+\/$/u);
      expect(JSON.parse(first.probe)).toEqual({ top: true, storage: '0 true', cookie: '', electron: 'undefined undefined undefined', webrtc: 'tried', fetch: 'blocked' });
      // ICE gathering has had its time: no STUN packet anywhere, no TURN connection off the machine.
      // Known gap (Electron 43): Chromium opens TURN over TCP to loopback directly, past the session's
      // proxy, so only "tcp to 127.0.0.1" may show; anything else is the wall broken.
      await B.page.waitForTimeout(3_000);
      expect(reached.filter(entry => entry !== 'tcp to 127.0.0.1')).toEqual([]);
      await expect(B.page.getByTestId('approval-summary')).toContainText('walled off, no network');
      await shot(B.page, 'b-explainer');

      // A # link scrolls within the page; it used to load about:blank in the frame and blank it.
      await clickInApprovalPage(B.app, '#jump');
      await expect.poll(async () => (await pageState(B.app)).scrolled, { timeout: 10_000 }).toBe(true);
      expect((await pageState(B.app)).heading).toBe('Explainer: screens to check');
      // The page's own lightboxes: a CSS :target one and a script one. Pane leaves them to the page.
      await clickInApprovalPage(B.app, '#thumb');
      await expect.poll(async () => (await pageState(B.app)).target, { timeout: 10_000 }).toBe('block');
      await clickInApprovalPage(B.app, '#js');
      await expect.poll(async () => (await pageState(B.app)).lightbox, { timeout: 10_000 }).toBe(true);
      await expect(B.page.getByTestId('approval-image-viewer')).toHaveCount(0);
      await shot(B.page, 'b-page-lightboxes');

      // A plain image opens Pane's viewer over the approval's split, at that image.
      await clickInApprovalPage(B.app, '#a');
      const viewer = B.page.getByTestId('approval-image-viewer');
      await expect(viewer).toBeVisible({ timeout: 10_000 });
      await expect(B.page.getByTestId('approval-image-caption')).toContainText('Sign-up screen · Explainer');
      // Explainer: a, thumb, the :target copy is the same picture, js, huge; then the plan's image, then the shot.
      await expect.poll(() => place(B.page), { timeout: 30_000 }).toBe('0/6');
      await shot(B.page, 'b-viewer-first');

      // → walks on, across tabs, and wraps; the approval pager stays on Q-1.
      const captions: string[] = [];
      for (let step = 0; step < 6; step++) {
        await B.page.keyboard.press('ArrowRight');
        captions.push(await B.page.getByTestId('approval-image-caption').textContent() ?? '');
      }
      expect(captions).toEqual([
        'Thumbnail · Explainer',
        "Opens the page's own lightbox · Explainer",
        'Big screenshot · Explainer',
        'Plan diagram · Plan',
        'Shot · Shot',
        'Sign-up screen · Explainer',
      ]);
      await expect(B.page.getByRole('tab', { name: /Explainer/ })).toHaveAttribute('aria-selected', 'true');
      await B.page.keyboard.press('ArrowLeft');
      await expect(B.page.getByTestId('approval-image-caption')).toHaveText('Shot · Shot');
      // A long screenshot opens at Full size; F fits it.
      await expect(viewer).toHaveAttribute('data-mode', 'full', { timeout: 10_000 });
      await shot(B.page, 'b-viewer-long-full');
      await B.page.keyboard.press('f');
      await expect(viewer).toHaveAttribute('data-mode', 'fit');

      // The screenshot A shrank to send: its original comes from A.
      await B.page.keyboard.press('Home');
      for (let step = 0; step < 3; step++) await B.page.keyboard.press('ArrowRight');
      await expect(B.page.getByTestId('approval-image-caption')).toHaveText('Big screenshot · Explainer');
      await expect.poll(() => B.page.getByTestId('approval-image-shown').evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout: 60_000 }).toBe(2000);
      await expect(B.page.getByTestId('approval-image-reduced')).toHaveCount(0);
      await shot(B.page, 'b-viewer-original');

      // Esc closes it; the approval is where it was.
      await B.page.keyboard.press('Escape');
      await expect(viewer).toHaveCount(0);
      await expect(B.page.getByRole('tab', { name: /Explainer/ })).toHaveAttribute('aria-selected', 'true');
      expect((await pageState(B.app)).heading).toBe('Explainer: screens to check');

      // The linked image file opens the viewer too.
      await B.page.getByRole('tab', { name: /^Files/ }).click();
      await B.page.getByTestId('approval-reference').filter({ hasText: /^Shot/ }).click();
      await B.page.getByTestId('linked-image-doc').getByRole('button').click();
      await expect(B.page.getByTestId('approval-image-caption')).toHaveText('Shot · Shot');
      await B.page.keyboard.press('Escape');
    } finally {
      await B.app.close();
    }

    // On A, the machine that holds it, the linked page is walled off the same way.
    await openCard(A.page, 'Q-1: Check the new screens');
    await A.page.getByRole('tab', { name: /^Files/ }).click();
    await A.page.getByTestId('approval-reference').filter({ hasText: /^Plan/ }).click();
    await expect.poll(async () => inApprovalPage<string>(A.app, 'location.protocol + document.querySelector("h1")?.textContent').catch(() => ''), { timeout: 30_000 }).toBe('pane-page:The plan');
    await clickInApprovalPage(A.app, '#p');
    await expect(A.page.getByTestId('approval-image-caption')).toHaveText('Plan diagram · Plan', { timeout: 10_000 });
    await shot(A.page, 'a-viewer-local');
    // A page's guest never got Pane's window API: only the shown page's own world is checked here.
    expect(await evaluateInMain(A.app, ({ webContents }) => webContents.getAllWebContents()
      .filter(contents => contents.getURL().startsWith('pane-page://'))
      .every(contents => contents.session.getStoragePath() === null))).toBe(true);
  } finally {
    for (const child of waiting) child.kill();
    udp.close();
    tcp.close();
    await A.app.close();
  }
});
