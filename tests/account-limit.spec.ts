import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createSession, transcript, type SessionRef } from './scriptedChatHarness';
import { launchWithScriptedAgent } from './scriptedChats';
import { dismissDialogs, isolatedPane, type IsolatedPane } from './isolatedPane';

// Sessions that stop at a usage limit (docs/ACCOUNTS.md), in a real, isolated Pane. The chats run the
// scripted ACP agent and `claude` and `codex` are the stand-ins below, so no real account is asked or used.

/** Every account is signed in and has something left, until the test uses it up (`useUp`). */
const TOOLS = `
import { existsSync } from 'node:fs';
import path from 'node:path';
const [tool, ...args] = process.argv.slice(2);
const folder = tool === 'claude' ? process.env.CLAUDE_CONFIG_DIR : process.env.CODEX_HOME;
// The original login has the tool's own folder (~/.claude, ~/.codex); an added account has one named after it.
const own = path.basename(folder ?? '.');
const account = own.startsWith('.') ? 'main' : own;
const usedUp = existsSync(path.join(import.meta.dirname, 'used-up-' + tool + '-' + account));
const say = value => console.log(JSON.stringify(value));
if (args[0] === '--version') console.log(tool === 'claude' ? '2.1.400 (Claude Code)' : 'codex-cli 0.200.0');
else if (tool === 'claude' && args[0] === 'auth') say({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: account + '@example.com', configDirectory: folder });
else if (tool === 'claude' && args.includes('/usage')) say({ result: 'Current session\\n' + (usedUp ? 100 : 10) + '% used\\n\\nCurrent week (all models)\\n40% used\\n' });
else if (tool === 'codex' && args[0] === 'login') console.log('Logged in using ChatGPT');
else if (tool === 'codex' && args[0] === 'app-server') {
  const { createInterface } = await import('node:readline');
  const week = { usedPercent: usedUp ? 100 : 25, windowDurationMins: 10080, resetsAt: Math.round(Date.now() / 1000) + 86400 };
  const answers = { 'initialize': {}, 'account/read': { account: { email: account + '@example.com', planType: 'plus' } }, 'account/rateLimits/read': { rateLimits: { limitId: 'codex', primary: week } } };
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method } = JSON.parse(line);
    if (id !== undefined) say({ id, result: answers[method] ?? {} });
  }
} else process.exitCode = 1;
`;

function withStandInTools(pane: IsolatedPane): void {
  const bin = path.join(pane.root, 'bin');
  mkdirSync(bin);
  // Claude's own folder, as its first run makes it: Pane asks from there.
  mkdirSync(path.join(pane.home, '.claude'), { recursive: true });
  const script = path.join(bin, 'tools.mjs');
  writeFileSync(script, TOOLS);
  for (const tool of ['claude', 'codex']) {
    // On Windows as npm installs a tool: one for cmd and PowerShell, one for Git Bash.
    if (process.platform === 'win32') writeFileSync(path.join(bin, `${tool}.cmd`), `@"${process.execPath}" "${script}" ${tool} %*\r\n`);
    writeFileSync(path.join(bin, tool), `#!/bin/sh\nexec "${process.execPath.replaceAll('\\', '/')}" "${script.replaceAll('\\', '/')}" ${tool} "$@"\n`, { mode: 0o755 });
  }
  // Pane asks the tools through the person's shell, which reads these.
  for (const profile of ['.bash_profile', '.bashrc', '.zprofile', '.zshrc']) writeFileSync(path.join(pane.home, profile), `export PATH="${bin}:$PATH"\n`);
  pane.env.PATH = `${bin}${path.delimiter}${pane.env.PATH}`;
}

async function send(page: Page, panelId: string, text: string): Promise<void> {
  await page.evaluate(async message => {
    const sent = await window.electronAPI.chatTab.send(message.panelId, { operationId: crypto.randomUUID(), text: message.text });
    if (sent && 'error' in sent && sent.error) throw new Error(String(sent.error));
  }, { panelId, text });
}

const leadOf = (page: Page, sessionId: string) => page.evaluate(async id => {
  const { data } = await window.electronAPI.orchestrationSessions.get({ sessionId: id });
  // SAFETY: orchestration-sessions:get returns an OrchestrationSessionView in `data` when it succeeds.
  const view = data as { session: { agent: string; accounts?: Record<string, string> }; panel: { id: string } };
  return { agent: view.session.agent, accounts: view.session.accounts ?? {}, panelId: view.panel.id };
}, sessionId);

test('Sessions that stop at a usage limit wait for the person, then go on where they choose with one click', async ({ baseURL }, testInfo) => {
  test.setTimeout(240_000);
  const pane = isolatedPane('pane-limit', { SHELL: '/bin/bash' });
  withStandInTools(pane);
  const titleBar = process.platform !== 'linux';
  const useUp = (tool: string, account: string) => writeFileSync(path.join(pane.root, 'bin', `used-up-${tool}-${account}`), '');
  const { app, page } = await launchWithScriptedAgent(pane, baseURL);
  // Pane lists the SSH hosts of whoever runs the test, whatever its folder: they stay out of the pictures.
  const shot = (name: string) => page.screenshot({ path: testInfo.outputPath(`${name}.png`), style: '[data-testid^="ssh-host"] { visibility: hidden }' });
  try {
    await page.evaluate(async () => {
      await window.electronAPI.config.update({ chatTabsEnabled: true, sessionProfilesEnabled: true });
      for (const [vendor, name] of [['claude', 'work'], ['codex', 'team']] as const) {
        const added = await window.electronAPI.accounts!.add(vendor, name);
        if (!added.data) throw new Error(added.error);
      }
    });
    const sessions: SessionRef[] = [];
    for (const name of ['Shop launch', 'Bug sweep', 'Docs refresh']) sessions.push(await createSession(page, name));
    for (const { panelId } of sessions) {
      await expect.poll(() => page.evaluate(async id => (await window.electronAPI.chatTab.get(id)).status, panelId), { timeout: 60_000 }).toBe('idle');
      await send(page, panelId, 'the button is blue');
      await expect.poll(() => transcript(page, panelId), { timeout: 30_000 }).toContain('You said: the button is blue');
    }
    // The first Session has a second chat, as a worker or a review of it would.
    const worker = await page.evaluate(async sessionId => (await window.electronAPI.chatTab.create({ sessionId, agent: 'claude', title: 'Review', activate: false })).panelId, sessions[0].paneId);
    await send(page, worker, 'the review is half done');
    await expect.poll(() => transcript(page, worker), { timeout: 60_000 }).toContain('You said: the review is half done');

    const notice = page.getByTestId('used-up-notice');
    await expect(notice).toHaveCount(0);
    // On a slow computer the first-run question opens only now, and every notice waits for its answer.
    await expect(async () => {
      await dismissDialogs(page);
      await page.getByTestId(`orchestration-session-${sessions[0].id}`).first().click({ timeout: 2_000 });
    }).toPass({ timeout: 60_000 });

    // One model's limit leaves the account's other models, so there is nothing to say.
    await send(page, sessions[0].panelId, 'limit model');
    await expect.poll(() => transcript(page, sessions[0].panelId), { timeout: 30_000 }).toContain('limit model');
    await expect.poll(() => page.evaluate(async id => (await window.electronAPI.chatTab.get(id)).status, sessions[0].panelId), { timeout: 30_000 }).toBe('idle');
    await page.waitForTimeout(1_000);
    await expect(notice).toHaveCount(0);

    // The title bar shows what is left, from before the account runs out. Linux has none.
    if (titleBar) await expect(page.getByRole('button', { name: 'Claude account: main, 60% left' })).toBeVisible({ timeout: 60_000 });
    useUp('claude', 'main');
    for (const panelId of [worker, ...sessions.map(session => session.panelId)]) await send(page, panelId, 'limit 90');

    // One notice for all three, with the other agent first.
    await expect(notice).toContainText('3 Sessions stopped', { timeout: 30_000 });
    await expect(notice).toHaveCount(1);
    for (const name of ['Shop launch', 'Bug sweep', 'Docs refresh']) await expect(notice).toContainText(name);
    await expect(notice.getByRole('button', { name: /^Go on with ChatGPT/ })).toBeEnabled({ timeout: 60_000 });
    await expect(notice).toContainText('1 more stopped tab stays as it is.');
    await shot('1-stopped');

    // Pane waits: nothing moves until the person clicks.
    await page.waitForTimeout(4_000);
    for (const session of sessions) {
      expect(await leadOf(page, session.id)).toEqual({ agent: 'claude', accounts: {}, panelId: session.panelId });
      expect(await transcript(page, session.panelId)).not.toContain('Go on from where it stopped');
    }

    // Another Claude account of the person's: each conversation goes along, on that account's folder.
    await notice.getByRole('button', { name: 'Other choices' }).click();
    await expect(page.getByRole('menuitem', { name: /ChatGPT · / })).toHaveCount(1);
    await expect(page.getByRole('menuitem', { name: /Claude · work/ })).toContainText(/60% of the week left\..*1 more stopped tab goes along\./);
    await shot('2-choices');
    await page.getByRole('menuitem', { name: /Claude · work/ }).click();
    await expect(notice).toHaveCount(0, { timeout: 90_000 });
    for (const session of sessions) {
      expect(await leadOf(page, session.id)).toEqual({ agent: 'claude', accounts: { claude: 'claude/work' }, panelId: session.panelId });
      await expect.poll(() => transcript(page, session.panelId), { timeout: 60_000 }).toContain('You said: Your last turn stopped');
      const said = await transcript(page, session.panelId);
      expect(said).toContain('You said: the button is blue');
      expect(said).toContain('Moved to another Claude account');
      expect(said).not.toContain('Claude · work');
    }
    await page.getByTestId(`orchestration-session-${sessions[0].id}`).first().click();
    await shot('3-went-on');
    for (const { panelId } of sessions) {
      await send(page, panelId, 'env CLAUDE_CONFIG_DIR');
      await expect.poll(() => transcript(page, panelId), { timeout: 30_000 }).toMatch(/accounts[\\/]+claude[\\/]+work/);
    }
    await expect.poll(() => transcript(page, worker), { timeout: 60_000 }).toContain('You said: Your last turn stopped');
    await send(page, worker, 'env CLAUDE_CONFIG_DIR');
    await expect.poll(() => transcript(page, worker), { timeout: 30_000 }).toMatch(/accounts[\\/]+claude[\\/]+work/);

    // That account runs out too: the other agent takes over in a new chat that reads this one first.
    const [first] = sessions;
    useUp('claude', 'work');
    await send(page, first.panelId, 'limit 90');
    await expect(notice).toContainText('Claude · work is used up', { timeout: 30_000 });
    await expect(notice).toContainText('Shop launch stopped');
    // Not now hides it until the person's own next message runs into the limit.
    await notice.getByRole('button', { name: 'Not now' }).click();
    await expect(notice).toHaveCount(0);
    await page.waitForTimeout(1_000);
    await expect(notice).toHaveCount(0);
    await send(page, first.panelId, 'limit 90');
    await expect(notice).toContainText('Claude · work is used up', { timeout: 30_000 });
    const goOn = notice.getByRole('button', { name: /^Go on with ChatGPT/ });
    await expect(goOn).toBeEnabled({ timeout: 60_000 });
    await shot('4-stopped-again');
    await goOn.click();
    await expect(notice).toHaveCount(0, { timeout: 90_000 });
    await expect.poll(async () => (await leadOf(page, first.id)).agent, { timeout: 60_000 }).toBe('codex');
    const codex = await leadOf(page, first.id);
    await expect.poll(() => transcript(page, codex.panelId), { timeout: 60_000 }).toContain('You said: ');
    await shot('5-other-agent');

    // ChatGPT runs out, and both Claude accounts are used up: the person's second ChatGPT account has plenty
    // left, but it is never offered.
    if (titleBar) await expect(page.getByRole('button', { name: 'ChatGPT account: main, 75% left' })).toBeVisible({ timeout: 60_000 });
    useUp('codex', 'main');
    await send(page, codex.panelId, 'limit 90');
    await expect(notice).toContainText('ChatGPT · main is used up', { timeout: 30_000 });
    await expect(notice).toContainText('Nothing else can go on now.', { timeout: 60_000 });
    await expect(notice.getByRole('button', { name: 'Open Accounts' })).toBeVisible();
    await expect(notice.getByRole('button', { name: /^Go on|Other choices/ })).toHaveCount(0);
    await expect(notice).not.toContainText('team');
    // What was left before the stop is gone from the title bar too, however short ago Pane asked.
    if (titleBar) await expect(page.getByRole('button', { name: /^ChatGPT account: main, Blocked/ })).toBeVisible({ timeout: 30_000 });
    await shot('6-chatgpt-used-up');
  } finally {
    await app.close();
  }
});
