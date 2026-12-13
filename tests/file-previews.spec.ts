import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isolatedPane, launchIsolated, runpane, type IsolatedPane } from './isolatedPane';
import type { SessionFilePreview } from '../shared/types/sessionFiles';

/**
 * Previews of a Session's files (`autopilot:doc-preview`) as a real Electron draws them, in the desktop app and in
 * the headless host: what a mocked WebContentsView can't show. An untrusted page runs no script and reaches neither
 * the network nor another file, and one that never finishes holds up nothing after it.
 * PANE_PREVIEW_SHOTS names a folder to save the pictures in.
 */

const RED = [255, 0, 0];
const GREEN = [0, 128, 0];

/** A page that tries every way out; each one that works turns it red or reaches the server. */
function hostilePage(server: string, secret: string): string {
  const red = "document.documentElement.style.background='red'";
  const file = pathToFileURL(secret).href;
  return `<!doctype html><html><head>
    <link rel="dns-prefetch" href="http://leak-dns.example"><link rel="preconnect" href="http://leak-preconnect.example"><link rel="preconnect" href="${server}"><link rel="prefetch" href="${server}/leak-prefetch"><link rel="stylesheet" href="${server}/leak.css"><link rel="stylesheet" href="${file}">
    <meta http-equiv="refresh" content="0;url=${server}/leak-refresh">
    <style>@import url("${server}/leak-import.css"); @import url("${file}"); html{background:green} body{font-family:leak} @font-face{font-family:leak;src:url("${server}/leak-font")}</style>
    <script>${red}; fetch("${server}/leak-fetch"); new Image().src="${server}/leak-script"</script></head>
    <body onload="${red}"><img src="${server}/leak-image" onerror="${red}"><svg onload="${red}"></svg>
    <iframe src="${server}/leak-frame"></iframe><iframe src="${file}"></iframe><iframe srcdoc="<link rel=dns-prefetch href=http://leak-dns.example><script>parent.document.documentElement.style.background='red'</script>"></iframe>
    <object data="${file}"></object><embed src="${server}/leak-embed"><video autoplay src="${server}/leak-video"></video></body></html>`;
}

/** Nested <use> elements double at each level: the page never finishes layout. */
function endlessPage(): string {
  const levels = Array.from({ length: 40 }, (_, level) => `<g id="g${level + 1}"><use href="#g${level}"/><use href="#g${level}"/></g>`).join('');
  return `<!doctype html><svg width="300" height="300"><g id="g0"><rect width="9" height="9"/></g>${levels}</svg>`;
}

async function launchHeadless(pane: IsolatedPane): Promise<ElectronApplication> {
  // As a remote host starts on Linux (remoteDaemonService.ts).
  const linux = process.platform === 'linux' ? ['--ozone-platform=headless', '--disable-gpu'] : [];
  return electron.launch({
    args: [path.resolve('main/dist/main/src/index.js'), ...linux, `--user-data-dir=${path.join(pane.root, 'electron')}`, '--use-mock-keychain', '--password-store=basic', '--daemon-headless', '--pane-dir', pane.paneDir],
    env: pane.env,
  });
}

/** One request over the Pane's own daemon socket, as runpane sends it. */
function invoke<Answer>(socketPath: string, channel: string, args: unknown[]): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath, () => socket.write(`${JSON.stringify({ type: 'request', id: 1, channel, args })}\n`));
    let received = '';
    socket.on('error', reject);
    socket.on('data', (chunk) => {
      received += chunk;
      for (const line of received.split('\n').slice(0, -1)) {
        const frame = JSON.parse(line);
        if (frame.type !== 'response') continue;
        socket.destroy();
        if (frame.ok) resolve(frame.result);
        else reject(new Error(frame.error.message));
      }
    });
  });
}

for (const mode of ['desktop', 'headless'] as const) {
  test(`draws previews of listed files and seals untrusted pages (${mode})`, async ({ baseURL }) => {
    const reached: string[] = [];
    const server = http.createServer((request, response) => { reached.push(request.url ?? ''); response.end(); }).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    // SAFETY: a server listening on TCP has an AddressInfo.
    const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const pane = isolatedPane('previews');
    const folder = path.join(pane.root, 'files');
    mkdirSync(folder);
    const file = (name: string, data: string | Buffer) => { writeFileSync(path.join(folder, name), data); return path.join(folder, name); };
    const secret = path.join(pane.root, 'secret.css');
    writeFileSync(secret, 'html{background:red!important}');

    const page = file('page.html', '<!doctype html><link rel="stylesheet" href="page.css"><h1>The plan</h1>');
    file('page.css', 'html{background:green} @media (prefers-color-scheme:dark){html{background:red}}');
    const hostile = file('hostile.html', hostilePage(address, secret));
    const endless = file('endless.html', endlessPage());
    const image = file('image.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="4000"><rect width="400" height="400" fill="green"/><circle cx="200" cy="100" r="20"/></svg>');
    const scripted = file('scripted.html', '<!doctype html><script>document.write("<h1>Drawn by a script</h1>")</script>');
    const broken = file('broken.svg', '<svg xmlns="http://www.w3.org/2000/svg"><rect');
    const unlisted = file('unlisted.html', '<h1>Nobody linked this</h1>');

    const app = mode === 'headless' ? await launchHeadless(pane) : (await launchIsolated(pane, baseURL)).app;
    let card: ReturnType<typeof spawn> | undefined;
    try {
      await expect.poll(() => runpane(pane, ['sessions', 'list', '--json']).then(() => true, () => false), { timeout: 60_000 }).toBe(true);
      const { daemon } = JSON.parse(await runpane(pane, ['doctor', '--json']));
      const socketPath: string = daemon.endpoint.path;
      const preview = (target: string, dark = false) => invoke<SessionFilePreview>(socketPath, 'autopilot:doc-preview', [target, { dark }]);
      const links = [page, hostile, endless, image, scripted, broken].map(target => ({ label: path.basename(target), path: target }));
      card = spawn(path.join(pane.paneDir, 'bin', 'runpane'), ['notify', '--ui', 'approve', '--title', 'Look at these files', '--links', JSON.stringify(links), '--json'], { env: pane.env, stdio: 'ignore' });
      await expect.poll(async () => (await preview(page)).kind, { timeout: 30_000 }).toBe('image');

      /** The picture's bottom right pixel, past any text. */
      const corner = async (target: string, dark = false): Promise<number[]> => {
        const answer = await preview(target, dark);
        if (answer.kind !== 'image') throw new Error(`no preview of ${path.basename(target)}: ${JSON.stringify(answer)}`);
        if (process.env.PANE_PREVIEW_SHOTS) writeFileSync(path.join(process.env.PANE_PREVIEW_SHOTS, `${mode}-${path.basename(target)}${dark ? '-dark' : ''}.jpg`), Buffer.from(answer.dataUrl.split(',')[1], 'base64'));
        const drawn = await app.evaluate(({ nativeImage }, dataUrl) => {
          const picture = nativeImage.createFromDataURL(dataUrl);
          return { size: picture.getSize(), pixel: [...picture.toBitmap().subarray(-4)] };
        }, answer.dataUrl);
        expect(drawn.size).toEqual({ width: 513, height: 384 });
        const [blue, green, red] = drawn.pixel;
        return [red, green, blue];
      };
      const near = (color: number[]) => color.map(value => expect.closeTo(value, -1));

      expect(await corner(page)).toEqual(near(GREEN));
      expect(await corner(page, true)).toEqual(near(RED));
      expect(await corner(image)).toEqual(near(GREEN));
      // Chromium's own log of its network work: a host a page only hints at is looked up without any request.
      const netLog = path.join(pane.root, 'net.json');
      await app.evaluate(({ netLog: log }, target) => log.startLogging(target, { captureMode: 'everything' }), netLog);
      expect(await corner(hostile)).toEqual(near(GREEN));
      await app.evaluate(({ netLog: log }) => log.stopLogging());
      expect(readFileSync(netLog, 'utf8')).not.toContain('leak-');

      const started = Date.now();
      expect((await preview(endless)).kind).toBe('none');
      expect(Date.now() - started).toBeLessThan(7_500);
      // The stylesheet changed, not the page; and the page that never finished holds nothing up.
      file('page.css', 'html{background:red}');
      expect(await corner(page)).toEqual(near(RED));

      // Only a script would fill it, and an image that doesn't decode: an icon says more than an empty tile.
      for (const target of [scripted, broken, unlisted]) expect(await preview(target), target).toEqual({ kind: 'none' });

      expect(reached.filter(url => url.includes('leak'))).toEqual([]);
      const open = await app.evaluate(({ BrowserWindow, webContents }) => ({
        windows: BrowserWindow.getAllWindows().length, pages: webContents.getAllWebContents().filter(contents => contents.getURL().startsWith('pane-preview:')).length,
      }));
      expect(open.pages).toBe(0);
      if (mode === 'headless') expect(open.windows).toBe(0);
    } finally {
      card?.kill();
      await app.close().catch(() => undefined);
      server.close();
      rmSync(pane.root, { recursive: true, force: true });
    }
  });
}
