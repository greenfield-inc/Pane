import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { evaluateInMain, isolatedPane, launchIsolated, runpane, type IsolatedPane } from './isolatedPane';

// An agent driving a browser tab in a split never takes the person's typing: whatever the agent
// does in the page (click, type, keys, dialogs, navigation, popups, screenshots, the page's own
// focus()), the person's keys keep reaching the chat, terminal or Approvals reply box they are in,
// and only their own click puts focus in the page. Before the fix, an agent's click moved the
// window's keyboard focus into the page and the person's next keys never reached their chat.
//
// The person's keys go to Pane's window through Electron (sendInputEvent). The keyboard's keys go to
// the page while it has focus; sendInputEvent's are dropped instead, so J1 to J6 type a dropped key
// again once focus is back (before the fix it never came back): they show where typing ends up, not
// that no key is lost. J7 sends the keys typed meanwhile to the page itself, as the keyboard would.
// Each journey's checks are soft, so one run reports every case that fails.

const AGENT = path.resolve('main/src/services/chatTabs/testing/scriptedAgent.mjs');
const SHOTS = process.env.BROWSER_FOCUS_SHOTS;

const FORM = `<!doctype html><html><head><meta charset="utf-8"><title>Form</title></head><body style="margin:0">
<label>Name <input id="name" style="width:200px"></label>
<button onclick="document.getElementById('name').focus()">Focus the field</button>
<button onclick="setTimeout(() => document.getElementById('name').focus(), 300)">Focus the field later</button>
<button onclick="alert('Saved')">Save</button>
<a href="/form" target="_blank">Open in a new window</a>
<a href="/autofocus">Next page</a>
<div style="height:1500px"></div>
</body></html>`;
const AUTOFOCUS = `<!doctype html><html><head><title>Autofocus</title></head><body>
<input id="search" autofocus><script>setTimeout(() => { window.focus(); document.getElementById('search').focus(); }, 100);</script>
</body></html>`;

interface Reply { ok: boolean; tab?: string; snapshot?: string; dialog?: { type: string }; value?: unknown }
interface Caller { paneId: string; panelId: string }

/** `runpane browser <verb>` as the agent in `from` runs it; a failed call fails the test. */
function browser(pane: IsolatedPane, from: Caller, verb: string, args: string[] = []): Promise<Reply> {
  const env = { ...pane.env, PANE_SESSION_ID: from.paneId, PANE_PANEL_ID: from.panelId };
  return new Promise((resolve, reject) => {
    // Windows cannot execute the `bin/runpane` shell shim, so there the bundled CLI runs through Node.
    const win = process.platform === 'win32';
    const cli = ['browser', verb, ...args, '--json'];
    execFile(win ? process.execPath : path.join(pane.paneDir, 'bin', 'runpane'), win ? [path.resolve('main/dist/runpane/runpane.cjs'), ...cli] : cli, { env, timeout: 120_000 }, (error, stdout, stderr) => {
      if (!stdout.trim()) {
        reject(new Error(`runpane browser ${verb} printed nothing (${error?.message ?? 'no error'}): ${stderr}`));
        return;
      }
      // SAFETY: `runpane … --json` prints one JSON object, a result or { ok: false, error }.
      const parsed = JSON.parse(stdout) as Reply & { error?: { code: string; message: string } };
      if (!parsed.ok) reject(new Error(`runpane browser ${verb} failed: ${parsed.error?.code} ${parsed.error?.message}`));
      else resolve(parsed);
    });
  });
}

function refIn(snapshot: string | undefined, label: string): string {
  const ref = new RegExp(`${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\n]*\\[ref=(e\\d+)\\]`).exec(snapshot ?? '')?.[1];
  if (!ref) throw new Error(`No ref for ${label} in the snapshot:\n${snapshot ?? ''}`);
  return ref;
}

function serve(): Promise<{ server: Server; origin: string }> {
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(request.url === '/autofocus' ? AUTOFOCUS : FORM);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    // SAFETY: a server listening on a TCP port reports an AddressInfo.
    const { port } = server.address() as AddressInfo;
    resolve({ server, origin: `http://127.0.0.1:${port}` });
  }));
}

/**
 * The person types `text` into Pane's window, a key every 30 ms, from main so nothing in the test
 * slows it; resolves once the last key arrived, or once a key found no focus in the window for 5 s.
 */
function personTypes(app: ElectronApplication, text: string): Promise<void> {
  return evaluateInMain(app, async (electron, typed) => {
    const { webContents } = electron.BrowserWindow.getAllWindows().find(candidate => candidate.isVisible() && !candidate.webContents.getURL().includes('notify.html'))!;
    const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
    const inWindow = (code: string) => webContents.executeJavaScript(code);
    // A key sent just as a page takes focus still shows a keydown here, but types nothing.
    await inWindow(`window.__keysSeen ??= (addEventListener('keydown', () => { if (document.activeElement?.tagName !== 'WEBVIEW') window.__keysSeen += 1; }, true), 0); undefined`);
    for (const key of typed) {
      const before = await inWindow('window.__keysSeen');
      const arrived = async () => await inWindow('window.__keysSeen') > before;
      for (const giveUp = Date.now() + 5_000; !await arrived();) {
        if (Date.now() > giveUp) return;
        if (await inWindow('document.activeElement?.tagName === "WEBVIEW"')) { await sleep(5); continue; }
        webContents.sendInputEvent({ type: 'keyDown', keyCode: key });
        webContents.sendInputEvent({ type: 'char', keyCode: key });
        webContents.sendInputEvent({ type: 'keyUp', keyCode: key });
        for (let waited = 0; waited < 500 && !await arrived(); waited += 5) await sleep(5);
      }
      await sleep(30);
    }
  }, text);
}

/** The person types `word` over and over until `agentActs` is done, so the two always overlap; returns all they typed. */
async function typesWhile(app: ElectronApplication, word: string, agentActs: () => Promise<void>): Promise<string> {
  let acting = true;
  const done = agentActs().finally(() => { acting = false; });
  let typed = '';
  do {
    await personTypes(app, word);
    typed += word;
  } while (acting);
  await done;
  return typed;
}

/** What has focus in Pane's window: its tag, and its label or class. */
function focused(page: Page): Promise<string> {
  return page.evaluate(() => {
    const element = document.activeElement;
    return `${element?.tagName ?? 'none'} ${element?.getAttribute('aria-label') ?? element?.className ?? ''}`.trim();
  });
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

test('an agent driving a browser tab beside the person never takes their typing or their focus', async ({ baseURL }) => {
  test.setTimeout(360_000);
  const pane = isolatedPane('pane-browser-focus', { PANE_CHAT_TEST_AGENT: AGENT });
  // Electron on Windows needs these under a throwaway home.
  for (const folder of ['AppData/Roaming', 'AppData/Local']) mkdirSync(path.join(pane.home, folder), { recursive: true });
  const bin = path.join(pane.root, 'fake-bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.999 (Claude Code)"; exit 0; fi\nexit 1\n');
  chmodSync(path.join(bin, 'claude'), 0o755);
  writeFileSync(path.join(bin, 'claude.cmd'), '@echo off\r\nif "%1"=="--version" (echo 2.1.999 ^(Claude Code^) & exit /b 0)\r\nexit /b 1\r\n');
  pane.env.PATH = `${bin}${path.delimiter}${pane.env.PATH}`;
  const repo = path.join(pane.root, 'repo');
  mkdirSync(repo);
  await new Promise<void>((resolve, reject) => execFile('sh', ['-c', 'git init -q -b main && echo hi > README.md && git add . && git -c user.email=qa@example.com -c user.name=qa commit -qm init'], { cwd: repo }, error => (error ? reject(error) : resolve())));
  const { server, origin } = await serve();
  const { app, page } = await launchIsolated(pane, baseURL);
  // Playwright answers every dialog on a page it attaches to unless the page has a listener; leave them to Pane.
  const leaveDialogs = (attached: Page) => { attached.on('dialog', () => undefined); };
  app.context().pages().forEach(leaveDialogs);
  app.context().on('page', leaveDialogs);
  const waiting: ChildProcess[] = [];
  try {
    const firstRun = (title: string) => page.getByRole('dialog', { name: title });
    // A loaded machine can open the first-run dialogs well after the window shows.
    await firstRun('Which agent do you use?').getByRole('button', { name: 'Skip', exact: true }).click({ timeout: 90_000 });
    await firstRun('Open your project').getByRole('button', { name: 'Skip', exact: true }).click({ timeout: 30_000 });
    await firstRun('Take your agents with you').getByRole('button', { name: 'Skip for now', exact: true }).click({ timeout: 30_000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // Playwright makes every page it attaches to act focused, which hides where focus really is in
    // Pane's window; this window goes back to Chromium's own focus.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    await page.evaluate(() => window.electronAPI.config.update({ chatTabsEnabled: true }));
    await expect.poll(() => runpane(pane, ['sessions', 'list', '--json']).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
    await runpane(pane, ['repos', 'add', '--path', repo, '--yes', '--json']);
    // SAFETY: `panes create --json` prints its items with these fields.
    const created = JSON.parse(await runpane(pane, ['panes', 'create', '--repo', 'repo', '--name', 'focus', '--agent', 'claude', '--tool-command', 'bash', '--focus', '--yes', '--json'])) as { items: Array<{ paneId: string; panelId: string }> };
    const agent: Caller = created.items[0];

    // The person's chat tab, and the agent's page in a split beside it.
    await page.getByRole('button', { name: 'Add tool', exact: true }).first().click();
    await page.getByRole('menuitem', { name: 'Claude', exact: true }).click();
    const chat = page.getByRole('textbox', { name: 'Message Claude' });
    await expect(chat).toBeVisible();
    const opened = await browser(pane, agent, 'open', ['--url', `${origin}/`]);
    const tab = ['--tab', opened.tab ?? ''];
    await expect(page.locator(`[data-browser-page="${opened.tab}"] webview`)).toBeVisible();
    let form = (await browser(pane, agent, 'snapshot', tab)).snapshot;

    // J1: the person types a message while the agent clicks, types, presses keys, answers an
    // alert, scrolls, navigates, reloads, takes pictures, and the page focuses itself.
    await chat.click();
    const message = 'heythereagentpleasekeepoutofmychatboxwhileidrivethiswholelongmessage';
    const typing = personTypes(app, message);
    await browser(pane, agent, 'click', [...tab, '--ref', refIn(form, 'textbox "Name"')]);
    await browser(pane, agent, 'type', [...tab, '--ref', refIn(form, 'textbox "Name"'), '--text', 'agenttext']);
    await browser(pane, agent, 'press', [...tab, '--key', 'x']);
    const agentTyped = (await browser(pane, agent, 'evaluate', [...tab, '--expression', 'document.getElementById("name").value'])).value;
    await browser(pane, agent, 'press', [...tab, '--key', 'Enter']);
    await browser(pane, agent, 'click', [...tab, '--ref', refIn(form, 'button "Focus the field"')]);
    await browser(pane, agent, 'click', [...tab, '--ref', refIn(form, 'button "Focus the field later"')]);
    await browser(pane, agent, 'click', [...tab, '--x', '400', '--y', '300']);
    expect((await browser(pane, agent, 'click', [...tab, '--ref', refIn(form, 'button "Save"')])).dialog).toMatchObject({ type: 'alert' });
    await browser(pane, agent, 'dialog', [...tab, '--accept']);
    await browser(pane, agent, 'scroll', [...tab, '--dy', '300']);
    await browser(pane, agent, 'evaluate', [...tab, '--expression', 'window.focus(); document.getElementById("name").focus(); true']);
    await browser(pane, agent, 'screenshot', tab);
    await browser(pane, agent, 'navigate', [...tab, '--url', `${origin}/autofocus`]);
    await browser(pane, agent, 'navigate', [...tab, '--back']);
    await browser(pane, agent, 'navigate', [...tab, '--reload']);
    await typing;
    await page.waitForTimeout(300);
    await shot(page, 'j1-chat-while-agent-drives');
    await expect.soft(chat).toHaveValue(message);
    await expect.soft(chat).toBeFocused();
    // The agent's own typing went to the page, never to the chat.
    expect.soft(agentTyped).toBe('agenttextx');

    // J2: the person clicks into the page themselves: it keeps focus, and the agent's calls don't take it away.
    const box = (await browser(pane, agent, 'evaluate', [...tab, '--expression', 'JSON.stringify(document.getElementById("name").getBoundingClientRect())'])).value;
    // SAFETY: the expression returns a DOMRect as JSON.
    const rect = JSON.parse(String(box)) as { x: number; y: number; width: number; height: number };
    await evaluateInMain(app, ({ webContents }, point) => {
      const guest = webContents.getAllWebContents().find(contents => contents.getType() === 'webview' && contents.getURL().startsWith(point.origin))!;
      guest.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      guest.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 });
    }, { origin, x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) });
    await expect.poll(() => focused(page)).toMatch(/^WEBVIEW/);
    // The agent's next call waits until the person stops touching the page, then runs.
    form = (await browser(pane, agent, 'snapshot', tab)).snapshot;
    await browser(pane, agent, 'click', [...tab, '--ref', refIn(form, 'button "Focus the field"')]);
    await page.waitForTimeout(500);
    expect.soft(await focused(page)).toMatch(/^WEBVIEW/);
    // What they type there reaches the page, in order, though an agent has just clicked in it.
    await page.waitForTimeout(1_000);
    await evaluateInMain(app, async ({ webContents }, start) => {
      const guest = webContents.getAllWebContents().find(contents => contents.getType() === 'webview' && contents.getURL().startsWith(start))!;
      for (const key of 'mytextinpage') {
        guest.sendInputEvent({ type: 'keyDown', keyCode: key });
        guest.sendInputEvent({ type: 'char', keyCode: key });
        guest.sendInputEvent({ type: 'keyUp', keyCode: key });
        await new Promise(resolve => setTimeout(resolve, 30));
      }
    }, origin);
    await page.waitForTimeout(600);
    expect.soft((await browser(pane, agent, 'evaluate', [...tab, '--expression', 'document.getElementById("name").value'])).value).toBe('mytextinpage');
    await shot(page, 'j2-person-in-page');
    // Their click counts even a moment after the agent's own click in the same page.
    await chat.click();
    await page.waitForTimeout(1_000);
    await evaluateInMain(app, ({ webContents }, start) => {
      const guest = webContents.getAllWebContents().find(contents => contents.getType() === 'webview' && contents.getURL().startsWith(start))!;
      const onInput = (_event: Electron.Event, input: Electron.InputEvent) => {
        if (input.type !== 'mouseDown') return;
        guest.removeListener('input-event', onInput);
        setTimeout(() => {
          guest.sendInputEvent({ type: 'mouseDown', x: 300, y: 300, button: 'left', clickCount: 1 });
          guest.sendInputEvent({ type: 'mouseUp', x: 300, y: 300, button: 'left', clickCount: 1 });
        }, 150);
      };
      guest.on('input-event', onInput);
    }, origin);
    form = (await browser(pane, agent, 'snapshot', tab)).snapshot;
    await browser(pane, agent, 'click', [...tab, '--ref', refIn(form, 'textbox "Name"')]);
    await page.waitForTimeout(800);
    expect.soft(await focused(page)).toMatch(/^WEBVIEW/);

    // J3: the agent's own terminal tab, where the person types a command.
    await page.locator('[role="tab"][data-panel-type="terminal"]').first().click();
    const terminal = page.locator('.xterm-helper-textarea').first();
    await terminal.focus();
    await expect(terminal).toBeFocused();
    form = (await browser(pane, agent, 'snapshot', tab)).snapshot;
    const command = await typesWhile(app, 'mycommand', async () => {
      await browser(pane, agent, 'click', [...tab, '--ref', refIn(form, 'textbox "Name"')]);
      await browser(pane, agent, 'type', [...tab, '--ref', refIn(form, 'textbox "Name"'), '--text', 'more']);
    });
    // The terminal wraps a long line.
    await expect.soft.poll(async () => (await runpane(pane, ['panels', 'screen', '--panel', agent.panelId, '--limit', '40'])).replace(/\s/g, '')).toContain(command);
    await shot(page, 'j3-terminal');
    await expect.soft(terminal).toBeFocused();

    // J4: the Approvals reply box.
    const win = process.platform === 'win32';
    const ask = ['notify', '--ui', 'ask', '--title', 'Q-1: Which colour should the button be?', '--context', 'The button needs a colour before the build.', '--json'];
    waiting.push(win
      ? spawn(process.execPath, [path.resolve('main/dist/runpane/runpane.cjs'), ...ask], { env: pane.env })
      : spawn(path.join(pane.paneDir, 'bin', 'runpane'), ask, { env: pane.env }));
    await expect(async () => {
      if (await page.getByTestId('approvals-nav').getAttribute('aria-pressed') !== 'true') await page.getByTestId('approvals-nav').click({ timeout: 3_000 });
      await expect(page.getByText('Q-1: Which colour should the button be?').first()).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 60_000 });
    await page.getByText('Q-1: Which colour should the button be?').first().click();
    // Notify's card window can take focus when the question arrives: the person is back in Pane's window.
    // Window focus here and in J5 is Linux and Windows only: on macOS it activates the test Pane over the person's app.
    await evaluateInMain(app, ({ BrowserWindow }) => {
      if (process.platform !== 'darwin') BrowserWindow.getAllWindows().find(candidate => candidate.isVisible() && !candidate.webContents.getURL().includes('notify.html'))?.focus();
    });
    const reply = page.locator('[role="region"][aria-label^="Approval:"] textarea').first();
    await reply.click();
    const answer = 'makeitbluelikethesky';
    const answering = personTypes(app, answer);
    form = (await browser(pane, agent, 'snapshot', tab)).snapshot;
    await browser(pane, agent, 'click', [...tab, '--ref', refIn(form, 'textbox "Name"')]);
    await browser(pane, agent, 'click', [...tab, '--ref', refIn(form, 'button "Focus the field"')]);
    await answering;
    await page.waitForTimeout(300);
    await shot(page, 'j4-approvals-reply');
    await expect.soft(reply).toHaveValue(answer);
    await expect.soft(reply).toBeFocused();
    await page.getByTestId('approvals-nav').click();

    // J5: the agent clicks while Pane's window is in the background; the person comes back to their chat.
    await page.locator('[role="tab"][data-panel-type="chat"]').first().click();
    await chat.click();
    await expect(chat).toBeFocused();
    // Another window in front, as when the person switches away (BrowserWindow.blur() would itself move focus within Pane).
    await evaluateInMain(app, async ({ BrowserWindow }) => {
      const other = new BrowserWindow({ width: 300, height: 200, title: 'Another window', show: false });
      await other.loadURL('data:text/html,<title>Another window</title>');
      other.showInactive();
      if (process.platform !== 'darwin') other.focus();
    });
    form = (await browser(pane, agent, 'snapshot', tab)).snapshot;
    await browser(pane, agent, 'click', [...tab, '--ref', refIn(form, 'textbox "Name"')]);
    await evaluateInMain(app, ({ BrowserWindow }) => {
      const windows = BrowserWindow.getAllWindows();
      if (process.platform !== 'darwin') windows.find(candidate => candidate.isVisible() && !/notify\.html|^data:/.test(candidate.webContents.getURL()))?.focus();
      windows.find(candidate => candidate.webContents.getURL().startsWith('data:'))?.destroy();
    });
    await page.waitForTimeout(500);
    // The test's window may not come back to the front, so this asks where focus is within it.
    expect.soft(await focused(page)).toBe('TEXTAREA Message Claude');

    // J6: the agent opens a popup window and a second tab while the person types.
    await chat.click();
    await chat.fill('');
    form = (await browser(pane, agent, 'snapshot', tab)).snapshot;
    let second: Reply = { ok: false };
    const more = await typesWhile(app, 'stillmine', async () => {
      await browser(pane, agent, 'click', [...tab, '--ref', refIn(form, 'link "Open in a new window"')]);
      second = await browser(pane, agent, 'open', ['--url', `${origin.replace('127.0.0.1', 'localhost')}/`]);
    });
    const shown = ['--tab', second.tab ?? ''];
    await page.waitForTimeout(300);
    await shot(page, 'j6-popup-and-new-tab');
    await expect.soft(chat).toHaveValue(more);
    await expect.soft(chat).toBeFocused();

    // J7: on a slow machine the window takes a moment to give focus back after the agent's click,
    // and the person's keys reach the page meanwhile. Main holds them. They go to the chat, in
    // order, ahead of the ones typed next, when focus returns there; when it doesn't, they are
    // dropped, and never reach the page or another control. The window's question to main is slowed
    // here until the keys went to the page; main's own answer follows. J6's second tab is on screen.
    form = (await browser(pane, agent, 'snapshot', shown)).snapshot;
    const field = [...shown, '--expression', 'document.getElementById("name").value'];
    const fieldBefore = (await browser(pane, agent, 'evaluate', field)).value;
    const slowAnswer = (then: 'answers' | 'person moves' | 'too late') => evaluateInMain(app, ({ ipcMain, webContents, BrowserWindow }, next) => {
      const channel = 'browser-panel:page-took-focus';
      // SAFETY: Electron keeps ipcMain.handle's listeners in this private map; nothing public gives them back.
      const { _invokeHandlers: handlers } = ipcMain as typeof ipcMain & { _invokeHandlers: Map<string, (event: Electron.IpcMainInvokeEvent, id: number) => { keep: boolean }> };
      const answer = handlers.get(channel)!;
      const type = async (contents: Electron.WebContents, text: string) => {
        for (const key of text) {
          contents.sendInputEvent({ type: 'keyDown', keyCode: key });
          contents.sendInputEvent({ type: 'char', keyCode: key });
          contents.sendInputEvent({ type: 'keyUp', keyCode: key });
          await new Promise(resolve => setTimeout(resolve, 30));
        }
      };
      const window = BrowserWindow.getAllWindows().find(candidate => candidate.isVisible() && !candidate.webContents.getURL().includes('notify.html'))!;
      ipcMain.removeHandler(channel);
      const meanwhile = async (id: number) => {
        await type(webContents.fromId(id)!, 'every');
        if (next === 'answers') void type(window.webContents, 'keyarrivesinorder');
        if (next === 'person moves') await window.webContents.executeJavaScript('document.querySelector(\'[data-testid="approvals-nav"]\').focus()');
        if (next === 'too late') await new Promise(resolve => setTimeout(resolve, 700));
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, answer);
      };
      // The end of the agent's call asks again: every question waits for the same slow moment.
      let slow: Promise<void> | undefined;
      ipcMain.handle(channel, async (event, id: number) => {
        await (slow ??= meanwhile(id));
        return answer(event, id);
      });
    }, then);
    for (const then of ['answers', 'person moves', 'too late'] as const) {
      await chat.click();
      await chat.fill('');
      await slowAnswer(then);
      await browser(pane, agent, 'click', [...shown, '--ref', refIn(form, 'textbox "Name"')]);
      await page.waitForTimeout(1_200);
      await expect.soft(chat).toHaveValue(then === 'answers' ? 'everykeyarrivesinorder' : '');
      await shot(page, `j7-${then.replace(' ', '-')}`);
      await expect.soft(then === 'person moves' ? page.getByTestId('approvals-nav') : chat).toBeFocused();
      expect.soft((await browser(pane, agent, 'evaluate', field)).value).toBe(fieldBefore);
    }

    // J8: the agent's editing chords act on its page, never on the draft the person is typing.
    await chat.click();
    await chat.fill('');
    const draft = 'mydraftstayswholewhiletheagenteditsitsownfield';
    const typingDraft = personTypes(app, draft);
    const name = ['--ref', refIn(form, 'textbox "Name"')];
    await browser(pane, agent, 'type', [...shown, ...name, '--text', 'replaceme']);
    await browser(pane, agent, 'press', [...shown, ...name, '--key', 'Meta+A']);
    await browser(pane, agent, 'press', [...shown, '--key', 'x']);
    expect.soft((await browser(pane, agent, 'evaluate', field)).value).toBe('x');
    await browser(pane, agent, 'press', [...shown, '--key', 'Meta+Z']);
    expect.soft((await browser(pane, agent, 'evaluate', field)).value).not.toBe('x');
    // Copy, cut and paste would use the person's clipboard: refused. CI only, since the check writes to it.
    if (process.env.CI) {
      await evaluateInMain(app, ({ clipboard }) => clipboard.writeText('the person copied this'));
      const before = (await browser(pane, agent, 'evaluate', field)).value;
      await browser(pane, agent, 'press', [...shown, ...name, '--key', 'Meta+A']);
      for (const key of ['C', 'X', 'V']) await expect.soft(browser(pane, agent, 'press', [...shown, '--key', `${process.platform === 'darwin' ? 'Meta' : 'Control'}+${key}`])).rejects.toThrow('ERR_BROWSER_INVALID_REQUEST');
      expect.soft((await browser(pane, agent, 'evaluate', field)).value).toBe(before);
      expect.soft(await evaluateInMain(app, ({ clipboard }) => clipboard.readText())).toBe('the person copied this');
    }
    await typingDraft;
    await page.waitForTimeout(300);
    await shot(page, 'j8-agent-edits-its-page');
    await expect.soft(chat).toHaveValue(draft);
    await expect.soft(chat).toBeFocused();

    // J9: the list under the address stays while the agent clicks in the page and the person types,
    // closes on the person's own press in the page, and stays closed when the window comes back.
    const address = page.locator(`[data-browser-page="${second.tab}"]`).getByRole('textbox', { name: 'Address' });
    const list = page.getByRole('group', { name: 'Pages to open' });
    await address.click();
    await expect(list).toBeVisible();
    const typedAddress = await typesWhile(app, 'myaddress', async () => {
      await browser(pane, agent, 'click', [...shown, '--ref', refIn(form, 'textbox "Name"')]);
    });
    await page.waitForTimeout(300);
    await expect.soft(address).toHaveValue(typedAddress);
    await expect.soft(list).toBeVisible();
    await page.waitForTimeout(1_000);
    await evaluateInMain(app, ({ webContents }, start) => {
      const guest = webContents.getAllWebContents().find(contents => contents.getType() === 'webview' && contents.getURL().startsWith(start))!;
      guest.sendInputEvent({ type: 'mouseDown', x: 300, y: 200, button: 'left', clickCount: 1 });
      guest.sendInputEvent({ type: 'mouseUp', x: 300, y: 200, button: 'left', clickCount: 1 });
    }, origin.replace('127.0.0.1', 'localhost'));
    await expect.soft(list).toHaveCount(0);
    expect.soft(await focused(page)).toMatch(/^WEBVIEW/);
    await shot(page, 'j9-person-pressed-in-page');

    await address.click();
    await expect.soft(list).toBeVisible();
    await page.keyboard.press('Escape');
    await evaluateInMain(app, async ({ BrowserWindow }) => {
      const own = BrowserWindow.getAllWindows().find(candidate => candidate.isVisible() && !candidate.webContents.getURL().includes('notify.html'));
      const other = new BrowserWindow({ width: 300, height: 200, show: false });
      other.showInactive();
      if (process.platform !== 'darwin') other.focus();
      await new Promise(resolve => setTimeout(resolve, 300));
      if (process.platform !== 'darwin') own?.focus();
      other.destroy();
    });
    await page.waitForTimeout(500);
    await expect.soft(list).toHaveCount(0);

    // J10: a file replaced by an address where nothing listens comes back with Back, and with "Go back to".
    const closed = await serve();
    await new Promise(resolve => closed.server.close(resolve));
    const doc = path.join(repo, 'plan.html');
    writeFileSync(doc, '<!doctype html><title>Plan</title>The plan');
    const docUrl = pathToFileURL(doc).href;
    const tabPage = page.locator(`[data-browser-page="${second.tab}"]`);
    const goBackTo = tabPage.getByRole('button', { name: 'Go back to plan.html' });
    // Agents can't read a file page, so main does.
    const shownDoc = () => evaluateInMain(app, ({ webContents }, url) => webContents.getAllWebContents()
      .find(contents => contents.getType() === 'webview' && contents.getURL() === url)?.executeJavaScript('document.body.innerText'), docUrl);
    const goTo = async (url: string) => { await address.click(); await address.fill(url); await page.keyboard.press('Enter'); };
    await goTo(docUrl);
    await expect.poll(shownDoc).toBe('The plan');
    // The tab saves the pages it reaches 2 s later; each step runs past that.
    await page.waitForTimeout(3_000);
    for (const back of [tabPage.getByTitle('Back', { exact: true }), goBackTo]) {
      await goTo(`${closed.origin}/`);
      await expect(goBackTo).toBeVisible();
      await page.waitForTimeout(3_000);
      await shot(page, 'j10-failed-load');
      await back.click();
      await page.waitForTimeout(3_000);
      await expect.soft(address).toHaveValue(docUrl);
      expect.soft(await shownDoc()).toBe('The plan');
      await expect.soft(goBackTo).toHaveCount(0);
    }
  } finally {
    for (const child of waiting) child.kill();
    await app.close().catch(() => undefined);
    server.close();
  }
});
