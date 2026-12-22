import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountId, AccountSignIn } from '../../../shared/types/agentAccounts';
import { resetPaneRuntimeForTests, setPaneRuntime } from '../core/runtime';
import type { AppConfig } from '../types/config';
import { clearShellPathCache } from '../utils/shellPath';
import { AccountSignIns, signInLink } from './accountSignIn';
import { accountFolder } from './agentAccounts';
import { ConfigManager } from './configManager';

const WORK: AccountId = 'claude/work';
const SIDE: AccountId = 'claude/side-project';
const TEAM: AccountId = 'codex/team';

/** Stand-ins for the tools. The code typed at the prompt is the email that signs in; `bad` fails. */
const CLAUDE = `#!/bin/bash
dir="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
if [ "$2" = "login" ]; then
  echo $$ > "$dir/pid"; echo "$BROWSER" > "$dir/browser"
  printf 'Opening browser to sign in…\\r\\nvisit:\\r\\n\\033]8;;https://claude.ai/oauth/authorize?made-up=1\\007\\033[94mhttps://claude.ai/oauth/authorize?made-up=1\\033[39m\\033]8;;\\007\\r\\nPaste code here if prompted > '
  read -r code
  if [ "$code" = "bad" ]; then echo "Invalid code"; exit 1; fi
  echo "$code" > "$dir/signed-in"; echo "Login successful."; exit 0
fi
if [ -f "$dir/signed-in" ]; then printf '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"pro","email":"%s","orgId":"org-%s","configDirectory":"%s"}' "$(cut -d/ -f1 "$dir/signed-in")" "$(cut -s -d/ -f2 "$dir/signed-in")" "$dir"
else echo '{"loggedIn":false,"authMethod":"none"}'; exit 1; fi
`;
const CODEX = `#!/bin/bash
if [ "$1 $2" = "login status" ]; then if [ -f "$CODEX_HOME/signed-in" ]; then echo "Logged in using ChatGPT"; else echo "Not logged in"; exit 1; fi; exit 0; fi
if [ "$1" = "login" ]; then
  echo "$*" > "$CODEX_HOME/line"
  printf 'Open this link\\r\\n   \\033[94mhttps://auth.openai.com/codex/device\\033[0m\\r\\n'
  read -r _; touch "$CODEX_HOME/signed-in"; exit 0
fi
while read -r line; do case "$line" in
  *'"id":1'*) echo '{"id":1,"result":{}}';;
  *account/read*) echo '{"id":2,"result":{"account":{"type":"chatgpt","email":"sam@team.example","planType":"business"}}}';;
  *rateLimits*) echo '{"id":3,"result":{}}';;
esac; done
`;

const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-sign-in-bin-'));
afterAll(() => fs.rmSync(bin, { recursive: true, force: true }));

describe.skipIf(process.platform === 'win32')('signing in to an account from the dialog', () => {
  let root: string;
  let config: AppConfig;
  let signIns: AccountSignIns;
  let open: string[];
  const changed = vi.fn();

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-sign-in-'));
    fs.mkdirSync(path.join(root, 'home', '.claude'), { recursive: true });
    fs.writeFileSync(path.join(root, 'home', '.bash_profile'), `export PATH="${bin}:/usr/bin:/bin"\n`);
    fs.writeFileSync(path.join(bin, 'claude'), CLAUDE, { mode: 0o700 });
    fs.writeFileSync(path.join(bin, 'codex'), CODEX, { mode: 0o700 });
    vi.stubEnv('HOME', path.join(root, 'home'));
    vi.stubEnv('PANE_DIR', path.join(root, 'pane'));
    vi.stubEnv('SHELL', '/bin/bash');
    vi.stubEnv('PATH', `${bin}:/usr/bin:/bin`);
    for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'ANTHROPIC_API_KEY', 'BROWSER']) vi.stubEnv(name, undefined);
    const configManager = new ConfigManager();
    config = { ...configManager.getConfig(), preferredShell: 'auto', agentAccounts: { [WORK]: { name: 'work', changedAt: 1 }, [SIDE]: { name: 'side project', changedAt: 1 }, [TEAM]: { name: 'team', changedAt: 1 } } };
    vi.spyOn(configManager, 'getConfig').mockImplementation(() => config);
    setPaneRuntime({ eventSink: { send: () => undefined }, getConfigManager: () => configManager, getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map() });
    clearShellPathCache();
    changed.mockReset();
    signIns = new AccountSignIns(changed);
    open = [];
  });

  afterEach(() => {
    for (const run of open) signIns.stop(run);
    resetPaneRuntimeForTests();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const start = (id: AccountId, elsewhere = false) => {
    const view = signIns.start(id, elsewhere);
    open.push(view.run);
    return view;
  };
  const until = (run: string, state: AccountSignIn['state']) => vi.waitFor(() => {
    const view = signIns.read(run, 0);
    expect(view.state).toBe(state);
    return view;
  }, { timeout: 15_000, interval: 50 });
  const signIn = async (id: AccountId, code: string) => {
    const { run } = start(id);
    await until(run, 'waiting');
    signIns.type(run, `${code}\r`);
    return run;
  };
  const inFolder = (id: AccountId, name: string) => path.join(accountFolder(id), name);

  it('waits with the tool\'s own link, then says who signed in and that the accounts changed', async () => {
    expect(start(SIDE).state).toBe('starting');
    const run = open[0];
    expect((await until(run, 'waiting')).link).toBe('https://claude.ai/oauth/authorize?made-up=1');
    signIns.type(run, 'sam@side.example\r');
    expect((await until(run, 'done')).status).toMatchObject({ plan: 'Pro', login: { email: 'sam@side.example' } });
    expect(changed).toHaveBeenCalledOnce();
  });

  it('says when it is the login another account has, and tells nobody unless the person keeps it', async () => {
    await until(await signIn(WORK, 'sam@work.example/one'), 'done');
    changed.mockReset();
    const wrong = async () => {
      const run = await signIn(SIDE, 'Sam@work.example/one');
      expect((await until(run, 'same-login')).sameAs).toBe(WORK);
      return run;
    };
    await wrong();
    // Try again: the next run ends this one. Then the dialog is closed.
    signIns.stop(await wrong());
    expect(changed).not.toHaveBeenCalled();
    signIns.stop(await wrong(), true);
    expect(changed).toHaveBeenCalledOnce();
  });

  it('says it could not check when the tool finished but will not say who is signed in', async () => {
    const { run } = start(SIDE);
    await until(run, 'waiting');
    fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/bash\necho nonsense\n', { mode: 0o700 });
    signIns.type(run, 'sam@side.example\r');
    await until(run, 'unchecked');
    expect(changed).not.toHaveBeenCalled();
  });

  it('ends what the tool started too, even when that ignores the polite stop', async () => {
    fs.writeFileSync(path.join(bin, 'claude'), CLAUDE.replace('echo $$ > "$dir/pid"', '(trap "" TERM HUP; while :; do sleep 1; done) & echo $! > "$dir/pid"'), { mode: 0o700 });
    const { run } = start(SIDE);
    await until(run, 'waiting');
    const child = Number(fs.readFileSync(inFolder(SIDE, 'pid'), 'utf8'));
    signIns.stop(run);
    await vi.waitFor(() => expect(() => process.kill(child, 0)).toThrow(), { timeout: 6_000 });
  });

  it('takes the same email in another organization as another subscription', async () => {
    await until(await signIn(WORK, 'sam@work.example/one'), 'done');
    await until(await signIn(SIDE, 'sam@work.example/two'), 'done');
  });

  it('keeps two sign-ins at once in their own folders', async () => {
    const runs = await Promise.all([signIn(WORK, 'sam@work.example'), signIn(SIDE, 'sam@side.example')]);
    await Promise.all(runs.map(run => until(run, 'done')));
    expect(fs.readFileSync(inFolder(WORK, 'signed-in'), 'utf8')).toBe('sam@work.example\n');
    expect(fs.readFileSync(inFolder(SIDE, 'signed-in'), 'utf8')).toBe('sam@side.example\n');
  });

  it('ends the tool and leaves the account as it was when the dialog closes', async () => {
    const { run } = start(SIDE);
    await until(run, 'waiting');
    const pid = Number(fs.readFileSync(inFolder(SIDE, 'pid'), 'utf8'));
    signIns.stop(run);
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 5_000 });
    expect(fs.existsSync(inFolder(SIDE, 'signed-in'))).toBe(false);
    expect(() => signIns.read(run, 0)).toThrow('This sign-in has ended.');
    expect(changed).not.toHaveBeenCalled();
  });

  it('stops waiting after the time limit', async () => {
    signIns = new AccountSignIns(changed, 300);
    const { run } = start(SIDE);
    await until(run, 'too-long');
    await vi.waitFor(() => expect(() => process.kill(Number(fs.readFileSync(inFolder(SIDE, 'pid'), 'utf8')), 0)).toThrow(), { timeout: 5_000 });
    expect(signIns.read(run, 0).state).toBe('too-long');
  });

  it('does not take an earlier login that still works for a sign-in that failed', async () => {
    await until(await signIn(SIDE, 'sam@side.example'), 'done');
    changed.mockReset();
    expect((await until(await signIn(SIDE, 'bad'), 'failed')).output).toContain('Invalid code');
    expect(changed).not.toHaveBeenCalled();
  });

  it('says when the tool is not installed, and finds it on the next try', async () => {
    fs.rmSync(path.join(bin, 'claude'));
    clearShellPathCache();
    expect(start(SIDE).state).toBe('not-installed');
    fs.writeFileSync(path.join(bin, 'claude'), CLAUDE, { mode: 0o700 });
    expect(start(SIDE).state).toBe('starting');
  });

  it('remembers who an ended login was for', () => {
    fs.mkdirSync(accountFolder(SIDE), { recursive: true });
    fs.writeFileSync(inFolder(SIDE, '.claude.json'), '{"oauthAccount":{"emailAddress":"sam@side.example"}}');
    expect(start(SIDE).earlier).toEqual({ email: 'sam@side.example' });
    expect(start(WORK).earlier).toBeUndefined();
  });

  it('uses each tool\'s way for a browser on another computer', async () => {
    await until(start(SIDE, true).run, 'waiting');
    expect(fs.readFileSync(inFolder(SIDE, 'browser'), 'utf8')).toBe('true\n');
    const { run } = start(TEAM, true);
    expect((await until(run, 'waiting')).link).toBe('https://auth.openai.com/codex/device');
    expect(fs.readFileSync(inFolder(TEAM, 'line'), 'utf8')).toBe('login --device-auth\n');
    signIns.type(run, '\r');
    expect((await until(run, 'done')).status).toMatchObject({ plan: 'Business', login: { email: 'sam@team.example' } });
  });

  it('logs neither the link nor what is typed', async () => {
    const logs = (['log', 'warn', 'error', 'info', 'debug'] as const).map(name => vi.spyOn(console, name).mockImplementation(() => undefined));
    await until(await signIn(SIDE, 'made-up-code'), 'done');
    const logged = JSON.stringify(logs.map(log => log.mock.calls));
    expect(logged).not.toMatch(/oauth|made-up-code/);
  });
});

it('offers only a whole link to the vendor\'s own page', () => {
  expect(signInLink('claude', 'visit https://claude.ai/oauth/auth')).toBeUndefined();
  expect(signInLink('claude', 'visit https://claude.ai.example.com/oauth \r\n')).toBeUndefined();
  expect(signInLink('codex', 'http://localhost:1455.\r\nhttps://auth.openai.com/oauth/authorize?a=b\r\n')).toBe('https://auth.openai.com/oauth/authorize?a=b');
});
