import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isolatedPane, launchIsolated } from './isolatedPane';

/** A stand-in Claude Code: the code typed at its prompt is who signs in, and starting it as an agent leaves a mark. */
const CLAUDE = `#!/bin/bash
dir="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
if [ "$1" = "--version" ]; then echo "2.1.400 (Claude Code)"; exit 0; fi
if [ "$1 $2" = "auth login" ]; then
  printf 'Visit https://claude.ai/oauth/authorize?made-up=1\\r\\nPaste code here if prompted > '
  read -r code; echo "$code" > "$dir/signed-in"; exit 0
fi
if [ "$1 $2" = "auth status" ]; then
  if [ -f "$dir/signed-in" ]; then printf '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"pro","email":"%s","configDirectory":"%s"}' "$(cat "$dir/signed-in")" "$dir"
  else printf '{"loggedIn":false,"authMethod":"none","configDirectory":"%s"}' "$dir"; exit 1; fi
  exit 0
fi
if [ -t 0 ] && [ "$1" != "-p" ]; then touch "$dir/started"; echo "STAND-IN AGENT"; exec sleep 600; fi
`;

test('a stopped Session starts on a login another account has only when the person keeps it', async ({ baseURL }) => {
  test.skip(process.platform === 'win32', 'The stand-in tool is a shell script.');
  const pane = isolatedPane('pane-account-sign-in', { SHELL: '/bin/bash' });
  const bin = path.join(pane.root, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'claude'), CLAUDE, { mode: 0o755 });
  for (const profile of ['.bash_profile', '.bashrc']) writeFileSync(path.join(pane.home, profile), `export PATH="${bin}:$PATH"\n`);
  writeFileSync(path.join(pane.home, '.claude', 'signed-in'), 'sam@work.example');
  const { app, page } = await launchIsolated(pane, baseURL, { PATH: `${bin}:${pane.env.PATH}` });
  try {
    const firstRun = (title: string) => page.getByRole('dialog', { name: title }).getByRole('button', { name: /^Skip( for now)?$/ });
    await firstRun('Which agent do you use?').click({ timeout: 90_000 });
    await firstRun('Open your project').click({ timeout: 30_000 });
    await firstRun('Take your agents with you').click({ timeout: 30_000 });
    await page.evaluate(async () => {
      // Its agent runs in a terminal tab, so the Session shows the signed-out card.
      await window.electronAPI.config.update({ chatTabsEnabled: false });
      const added = await window.electronAPI.accounts!.add('claude', 'side');
      if (!added.data) throw new Error(added.error);
      const created = await window.electronAPI.orchestrationSessions.create({ name: 'Shop launch', agent: 'claude', accounts: { claude: added.data.id } });
      if (!created.data) throw new Error(created.error);
    });
    await page.getByTestId(/^orchestration-session-/).filter({ hasText: 'Shop launch' }).first().click();
    const card = page.getByTestId('account-signed-out');
    const dialog = page.getByTestId('account-sign-in-dialog');
    const started = () => existsSync(path.join(pane.paneDir, 'accounts', 'claude', 'side', 'started'));
    const signInAsTheWrongPerson = async () => {
      await page.getByRole('button', { name: 'Paste a code instead' }).click();
      await expect(dialog.getByRole('textbox')).toBeFocused();
      await page.keyboard.type('sam@work.example\n');
      await expect(dialog).toHaveAttribute('data-state', 'same-login', { timeout: 30_000 });
    };
    const staysStopped = async () => {
      await page.waitForTimeout(3_000);
      await expect(card).toHaveCount(1);
      expect(started()).toBe(false);
    };
    await expect(card).toBeVisible({ timeout: 30_000 });

    await card.getByRole('button', { name: 'Sign in…' }).click();
    await signInAsTheWrongPerson();
    await page.getByRole('button', { name: 'Try again' }).click();
    // The one that closes fades out over the new one.
    await expect(dialog).toHaveCount(1);
    await expect(dialog).toHaveAttribute('data-state', 'waiting');
    await staysStopped();

    await signInAsTheWrongPerson();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await staysStopped();

    await card.getByRole('button', { name: 'Sign in…' }).click();
    await signInAsTheWrongPerson();
    await page.getByRole('button', { name: 'Keep it anyway' }).click();
    await expect.poll(started, { timeout: 30_000 }).toBe(true);
    await expect(card).toHaveCount(0);
  } finally {
    await app.close();
  }
});
