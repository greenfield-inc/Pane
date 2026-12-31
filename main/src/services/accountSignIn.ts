import { randomUUID } from 'crypto';
import os from 'os';
import * as pty from '@lydell/node-pty';
import { ACCOUNT_VENDOR_INFO, accountVendor, SIGN_IN_TERMINAL, type AccountId, type AccountSignIn, type AccountVendor } from '../../../shared/types/agentAccounts';
import { PaneError } from '../../../shared/paneError';
import { getRuntimeConfigManager } from '../core/runtime';
import { holdOpenUntilExit } from '../utils/holdTerminalOpen';
import { interactiveTerminalEnv } from '../utils/inheritedProcessEnv';
import { ShellDetector } from '../utils/shellDetector';
import { clearShellPathCache, findExecutableInPath, getShellPath } from '../utils/shellPath';
import { LOOKUP_GUARD } from '../utils/windowsProgram';
import { accountEnv, accountWithLogin, earlierLogin, forgetAccountStatus, prepareAccountFolder, readAccountLogin } from './agentAccounts';

/*
 * The vendor's own sign-in, run for the sign-in dialog instead of in a tab (docs/ACCOUNTS.md). What it
 * prints and what the person types into it can hold a sign-in link or a code, so both stay in memory,
 * go only to the dialog that asks with the run's id, and are never logged, saved or sent as an event.
 */

const TIME_LIMIT_MS = 10 * 60_000;
/** The dialog asks several times a second, and at least once a minute behind the browser. Silence means it is gone. */
const DIALOG_GONE_MS = 3 * 60_000;
const KILL_AFTER_MS = 2_000;
const MAX_OUTPUT = 256 * 1024;

/** Only a page of the vendor's own is offered as its sign-in link. */
const LINK = {
  claude: /https:\/\/(?:[a-z0-9-]+\.)*(?:claude\.ai|claude\.com|anthropic\.com)\/[^\s"'<>]*(?=\s)/,
  codex: /https:\/\/(?:[a-z0-9-]+\.)*(?:openai\.com|chatgpt\.com)\/[^\s"'<>]*(?=\s)/,
} as const satisfies Record<AccountVendor, RegExp>;

/** The sign-in page in what the tool printed, once the whole link is there. */
export function signInLink(vendor: AccountVendor, output: string): string | undefined {
  // oxlint-disable-next-line no-control-regex -- terminal control sequences are what is removed: hyperlinks and titles, then colours.
  return LINK[vendor].exec(output.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '').replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, ''))?.[0];
}

interface Run {
  id: AccountId;
  view: Omit<AccountSignIn, 'output' | 'next'>;
  output: string;
  terminal?: pty.IPty;
  limit?: ReturnType<typeof setTimeout>;
  silence?: ReturnType<typeof setTimeout>;
}

export class AccountSignIns {
  private readonly runs = new Map<string, Run>();

  /** `changed` runs once an account is signed in and the person has not been asked to try another login. */
  constructor(private readonly changed: () => void, private readonly timeLimitMs = TIME_LIMIT_MS) {}

  /** Starts the sign-in on this computer. `elsewhere`: the person's browser is on another one, so it can't come back here. */
  start(id: AccountId, elsewhere: boolean): AccountSignIn {
    for (const [run, { id: running }] of this.runs) if (running === id) this.stop(run);
    const vendor = accountVendor(id);
    const run: Run = { id, view: { run: randomUUID(), state: 'starting' }, output: '' };
    // Read again, so Check again finds a tool that was just installed.
    if (!findExecutableInPath(vendor)) clearShellPathCache();
    if (findExecutableInPath(vendor)) this.launch(run, vendor, elsewhere);
    else run.view.state = 'not-installed';
    this.runs.set(run.view.run, run);
    return this.read(run.view.run, 0);
  }

  private launch(run: Run, vendor: AccountVendor, elsewhere: boolean): void {
    prepareAccountFolder(run.id);
    forgetAccountStatus(run.id);
    run.view.earlier = earlierLogin(run.id);
    const { signIn, signInElsewhere } = ACCOUNT_VENDOR_INFO[vendor];
    const shell = ShellDetector.getTabCommand(elsewhere ? signInElsewhere : signIn, getRuntimeConfigManager().getPreferredShell());
    const env = {
      ...interactiveTerminalEnv(), TERM: 'xterm-256color', COLORTERM: 'truecolor', ...accountEnv(run.id), PATH: getShellPath(),
      // Claude Code opens its page with this, so no page opens on a computer nobody is at.
      ...(elsewhere && { BROWSER: 'true' }),
      ...(process.platform === 'win32' && LOOKUP_GUARD),
    };
    const terminal = pty.spawn(shell.shell, shell.args, { name: 'xterm-256color', ...SIGN_IN_TERMINAL, cwd: os.homedir(), env });
    run.terminal = terminal;
    holdOpenUntilExit(terminal);
    terminal.onData(data => {
      if (run.output.length < MAX_OUTPUT) run.output += data;
      if (run.view.state !== 'starting') return;
      const link = signInLink(vendor, run.output);
      if (link) Object.assign(run.view, { link, state: 'waiting' });
    });
    terminal.onExit(({ exitCode, signal }) => {
      run.terminal = undefined;
      clearTimeout(run.limit);
      if (!this.runs.has(run.view.run) || run.view.state === 'too-long') return;
      run.view.state = 'checking';
      void this.settle(run, exitCode === 0 && !signal);
    });
    run.limit = setTimeout(() => {
      run.view.state = 'too-long';
      endProcess(terminal);
    }, this.timeLimitMs);
  }

  /** The tool has ended: asks it whether the account is signed in, and whether another account already uses that login. */
  private async settle(run: Run, succeeded: boolean): Promise<void> {
    const { view } = run;
    const outcome: Partial<AccountSignIn> = { state: 'failed' };
    try {
      forgetAccountStatus(run.id);
      const status = await readAccountLogin(run.id);
      if (status.state === 'other-login') outcome.detail = `${ACCOUNT_VENDOR_INFO[accountVendor(run.id)].tool} uses ${status.detail}, not this login.`;
      else if (status.state === 'unknown') Object.assign(outcome, { detail: status.detail, state: succeeded ? 'unchecked' : 'failed' });
      // It can fail while an earlier login still works: that is not this sign-in's doing.
      else if (succeeded && status.state === 'signed-in') {
        const sameAs = status.login && await accountWithLogin(run.id, status.login);
        Object.assign(outcome, { status, state: sameAs ? 'same-login' : 'done', sameAs });
      }
    } catch {
      // The reason could quote what the tool printed.
      if (succeeded) outcome.state = 'unchecked';
    }
    Object.assign(view, outcome);
    if (view.state === 'done') this.changed();
  }

  private required(run: string): Run {
    const found = this.runs.get(run);
    if (!found) throw new PaneError('ACCOUNT_SIGN_IN_GONE', 'This sign-in has ended.', 'Press Try again.');
    return found;
  }

  read(run: string, from: number): AccountSignIn {
    const found = this.required(run);
    clearTimeout(found.silence);
    found.silence = setTimeout(() => this.stop(run), DIALOG_GONE_MS);
    return { ...found.view, output: found.output.slice(from), next: found.output.length };
  }

  type(run: string, data: string): void {
    this.required(run).terminal?.write(data);
  }

  /**
   * The dialog closed. A sign-in that hasn't finished ends with it, and the account stays as it was. `keep`: the
   * person chose to keep a login another account has too. Nothing else says so, or a stopped Session would start on it.
   */
  stop(run: string, keep = false): void {
    const found = this.runs.get(run);
    if (!found) return;
    this.runs.delete(run);
    clearTimeout(found.limit);
    clearTimeout(found.silence);
    if (found.terminal) endProcess(found.terminal);
    if (keep && found.view.state === 'same-login') this.changed();
  }
}

/** Ends the shell and the tool in it. Pane quitting does the same without this: their terminal closes with it. */
function endProcess(terminal: pty.IPty): void {
  if (process.platform === 'win32') {
    terminal.kill();
    return;
  }
  const signal = (name: NodeJS.Signals) => {
    try {
      process.kill(-terminal.pid, name);
    } catch {
      // Already gone.
    }
  };
  // Even once the shell is gone: what it started can outlive it.
  setTimeout(() => signal('SIGKILL'), KILL_AFTER_MS);
  signal('SIGTERM');
}
