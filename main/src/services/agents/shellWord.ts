import { PaneError } from '../../../../shared/paneError';

/**
 * Quote a value as one literal word for the shell that will read it.
 *
 * `shellType` is the terminal's shell as Pane records it: a name such as
 * `powershell` or `gitbash`, an executable name such as `pwsh.exe`, or a path
 * such as `/bin/zsh`. An unknown or missing shell is treated as POSIX.
 *
 * Returns undefined when the shell has no quoting that keeps the value literal
 * (cmd expands `%` and `!` and cannot escape `"` inside quotes); callers then
 * leave the argument out rather than emit a word the shell would rewrite.
 */
export function quoteShellWord(value: string, shellType: string | undefined): string | undefined {
  const shell = shellName(shellType);
  if (shell === 'powershell' || shell === 'pwsh') {
    // PowerShell ends a single-quoted string at any of its single-quote characters, typographic ones included.
    return `'${value.replace(/['‘’‚‛]/g, quote => quote + quote)}'`;
  }
  if (shell === 'cmd') {
    // oxlint-disable-next-line no-control-regex -- control characters cannot be passed through cmd literally.
    return /[%!"\x00-\x1f\x7f]/.test(value) ? undefined : `"${value}"`;
  }
  if (shell === 'fish') {
    return `'${value.replace(/[\\']/g, character => `\\${character}`)}'`;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Quote a value as one literal argument the shell hands to a native program, such as an agent's
 * CLI. Like quoteShellWord, but also undefined for PowerShell when the value holds `"`: Windows
 * PowerShell (and pwsh before 7.3) drops embedded double quotes when it builds a native command line.
 */
export function quoteNativeArgument(value: string, shellType: string | undefined): string | undefined {
  const shell = shellName(shellType);
  if ((shell === 'powershell' || shell === 'pwsh') && value.includes('"')) return undefined;
  return quoteShellWord(value, shellType);
}

/** A word every supported shell (POSIX shells, fish, PowerShell, cmd) hands on unchanged without quotes. */
const LITERAL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * A conversation id (or Claude transcript path) as one literal argument on the agent's launch line,
 * for the terminal's own shell. Both the resume path and the `--session-id` path use it, so they
 * can't drift: an id of letters, digits, `.`, `_` and `-` (every UUID) stays bare, and any other id
 * is quoted with quoteNativeArgument. PowerShell expands `$(...)` inside double quotes and drops `"`
 * on its way to a native program, and cmd has no quoting that keeps `%`, `!` or `"` literal. An id
 * the shell would rewrite could open a different conversation or run code, so it is refused instead.
 */
export function agentIdWord(value: string, shellType: string | undefined, panelId?: string): string {
  if (LITERAL_ID.test(value)) return value;
  const word = quoteNativeArgument(value, shellType);
  if (word !== undefined) return word;
  throw new PaneError(
    'ERR_RESUME_ID_UNQUOTABLE',
    `${panelId ? `Panel ${panelId}` : 'The tab'} could not open its conversation: ${shellType ?? 'this shell'} can't pass the saved id ${JSON.stringify(value)} to the agent as one literal argument. No command was sent.`,
    'Pick a POSIX shell such as Git Bash under Settings > Terminal > Default shell and reopen the tab, or start a new conversation in it.',
  );
}

/** Whether the shell reads POSIX quoting: true for bash, zsh, sh and an unknown or missing shell. */
export function isPosixShell(shellType: string | undefined): boolean {
  return !['powershell', 'pwsh', 'cmd', 'fish'].includes(shellName(shellType));
}

function shellName(shellType: string | undefined): string {
  return (shellType ?? '').split(/[\\/]/).pop()?.toLowerCase().replace(/\.exe$/, '') ?? '';
}

/**
 * Words as one command line for the shell that will read it: plain words bare, the rest quoted with
 * quoteShellWord. Undefined when the shell can't keep one of them literal (cmd and `%` or `!`).
 */
export function shellCommandLine(words: readonly string[], shellType: string | undefined): string | undefined {
  // cmd and PowerShell read `\` literally, so a Windows path needs quotes only for spaces and the like.
  const bare = isPosixShell(shellType) || shellName(shellType) === 'fish' ? /^[\w@%+=:,./-]+$/ : /^[\w+=:./\\-]+$/;
  const quoted: string[] = [];
  for (const word of words) {
    const rendered = word && bare.test(word) ? word : quoteShellWord(word, shellType);
    if (rendered === undefined) return undefined;
    quoted.push(rendered);
  }
  return quoted.join(' ');
}
