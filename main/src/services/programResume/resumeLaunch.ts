/**
 * Runs a command a program reported over OSC 7577 in a tab's own shell, at its
 * first prompt, without any reported text becoming shell source. Pane writes
 * the arguments to a private file, one per line (a report cannot hold a line
 * break), and types one line made only of Pane's own paths: a fixed helper
 * that reads the file and starts the program with those exact arguments.
 *
 * What Pane has to say about a resume (that it is resuming, or why it is not)
 * is printed by the same helper from a second file. A line Pane only draws in
 * its own terminal is lost on Windows, where the console layer repaints the
 * screen from its own copy when the tab is resized.
 */

import { promises as fs } from 'fs';
import * as path from 'path';
import { quoteShellWord } from '../agents/shellWord';
import { windowsPathToWSLMount } from '../../utils/wslUtils';
import type { ProgramResumeCommand } from './programResume';

/**
 * POSIX shells (bash, zsh, fish, sh, WSL, Git Bash): `sh <helper> <file>`.
 * `exec` looks the program up on PATH in the shell's environment, after its
 * startup files, and never as an alias, function or builtin.
 */
const POSIX_RESUME_HELPER = [
  '#!/bin/sh',
  '# Written by Pane; edits are lost. Starts the command a program reported with OSC 7577.',
  '# $1 holds the directory on its first line, then one argument per line; "-" starts nothing.',
  '# $2, when given, holds what Pane has to say first.',
  'f=$1',
  'if [ -n "$2" ] && [ -r "$2" ]; then cat "$2"; rm -f "$2"; fi',
  '[ "$f" = - ] && exit 0',
  '[ -r "$f" ] || { echo "Pane: nothing to resume." >&2; exit 1; }',
  '{ IFS= read -r d; set --; while IFS= read -r a; do set -- "$@" "$a"; done; } < "$f"',
  'rm -f "$f"',
  '[ "$#" -gt 0 ] || { echo "Pane: nothing to resume." >&2; exit 1; }',
  'if [ -n "$d" ]; then',
  '  cd "$d" 2>/dev/null || { echo "Pane: $d is gone, so the program was not resumed." >&2; exit 1; }',
  'fi',
  'exec "$@"',
  '',
].join('\n');

/**
 * PowerShell and cmd: `pane-node <helper> <file>`. The program is found on
 * PATH (never in the current folder) and started without a shell. A batch
 * file is read by cmd, so it runs only when no argument holds a character cmd
 * would rewrite.
 */
const WINDOWS_RESUME_HELPER = String.raw`// Written by Pane; edits are lost. Starts the command a program reported with OSC 7577.
// argv[2] holds the directory on its first line, then one argument per line; "-" starts nothing.
// argv[3], when given, holds what Pane has to say first.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function fail(message) {
  console.error('Pane: ' + message);
  process.exit(1);
}

if (process.argv[3]) {
  try {
    process.stdout.write(fs.readFileSync(process.argv[3], 'utf8'));
    fs.unlinkSync(process.argv[3]);
  } catch {}
}
if (process.argv[2] === '-') process.exit(0);

let lines;
try {
  lines = fs.readFileSync(process.argv[2], 'utf8').split('\n');
} catch {
  fail('nothing to resume.');
}
try { fs.unlinkSync(process.argv[2]); } catch {}
if (lines[lines.length - 1] === '') lines.pop();
const cwd = lines.shift();
if (lines.length === 0) fail('nothing to resume.');
if (cwd && !fs.existsSync(cwd)) fail(cwd + ' is gone, so the program was not resumed.');

function find(program) {
  const extensions = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const names = path.extname(program) ? [program] : extensions.map((extension) => program + extension);
  const folders = /[\\/]/.test(program) ? [''] : (process.env.PATH || '').split(';').filter(Boolean);
  for (const folder of folders) {
    for (const name of names) {
      const file = folder ? path.join(folder, name) : name;
      try { if (fs.statSync(file).isFile()) return file; } catch {}
    }
  }
  return undefined;
}

const file = find(lines[0]);
if (!file) fail(lines[0] + ' was not found, so the program was not resumed.');
const args = lines.slice(1);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const options = { stdio: 'inherit', cwd: cwd || undefined, env };
let child;
if (/\.(cmd|bat)$/i.test(file)) {
  if ([file, ...args].some((word) => /[&|<>^%!"()\r\n]/.test(word) || word.endsWith('\\'))) {
    fail(path.basename(file) + ' is a batch file and cannot take these arguments unchanged, so the program was not resumed.');
  }
  const cmd = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
  const line = [file, ...args].map((word) => '"' + word + '"').join(' ');
  child = spawn(cmd, ['/d', '/s', '/c', '"' + line + '"'], { ...options, windowsVerbatimArguments: true });
} else {
  child = spawn(file, args, options);
}
// The program owns the console: Ctrl+C is its to handle.
process.on('SIGINT', () => {});
process.on('SIGBREAK', () => {});
child.on('error', (error) => fail(lines[0] + ' could not start: ' + error.message));
child.on('exit', (code) => process.exit(code === null ? 1 : code));
`;

const PLAIN_WORD = /^[A-Za-z0-9_@%+=:,./\\-]+$/;
// Format characters (direction overrides, zero-width and tag characters) and line separators never reach the screen.
const INVISIBLE_FORMATTING = /[\p{Cf}\u2028\u2029]/gu;

/** The command as text for a notice or a log: every argument visible, none able to pose as another. */
export function displayProgramResumeCommand(command: ProgramResumeCommand): string {
  return command.argv
    .map(word => word.replace(INVISIBLE_FORMATTING, ''))
    .map(word => (PLAIN_WORD.test(word) ? word : JSON.stringify(word)))
    .join(' ');
}

function usesWindowsHelper(shellType: string, platform: NodeJS.Platform, isWSL: boolean): boolean {
  if (platform !== 'win32' || isWSL) return false;
  const shell = shellType.split(/[\\/]/).pop()?.toLowerCase().replace(/\.exe$/, '') ?? '';
  return shell === 'powershell' || shell === 'pwsh' || shell === 'cmd';
}

/**
 * Write the helper and the command's arguments under `directory`, readable by
 * this user only, and return the line to type at the shell's prompt. Undefined
 * when this shell cannot be given the paths as literal words.
 *
 * `note` is what the helper prints first; it is given the line that runs the
 * command, for a note that tells the person how to. With `run` false the typed
 * line prints the note and starts nothing, and the arguments stay for that line.
 */
export async function prepareProgramResumeLaunch(options: {
  directory: string;
  panelId: string;
  command: ProgramResumeCommand;
  shellType: string;
  isWSL: boolean;
  platform?: NodeJS.Platform;
  note?: (runLine: string) => string;
  run?: boolean;
}): Promise<string | undefined> {
  const platform = options.platform ?? process.platform;
  const windowsHelper = usesWindowsHelper(options.shellType, platform, options.isWSL);
  await fs.mkdir(options.directory, { recursive: true, mode: 0o700 });
  const helper = path.join(options.directory, windowsHelper ? 'pane-resume.cjs' : 'pane-resume.sh');
  const name = options.panelId.replace(/[^A-Za-z0-9_-]/g, '_');
  const data = path.join(options.directory, `${name}.args`);
  const noteFile = path.join(options.directory, `${name}.note`);
  await fs.writeFile(helper, windowsHelper ? WINDOWS_RESUME_HELPER : POSIX_RESUME_HELPER, { mode: 0o600 });
  await fs.writeFile(data, [options.command.cwd ?? '', ...options.command.argv, ''].join('\n'), { mode: 0o600 });

  const shellPath = (file: string) => {
    if (options.isWSL && platform === 'win32') return windowsPathToWSLMount(file);
    // Git Bash reads a drive path with forward slashes.
    return platform === 'win32' && !windowsHelper ? file.replace(/\\/g, '/') : file;
  };
  const words = [helper, data, noteFile].map(file => quoteShellWord(shellPath(file), options.shellType));
  if (words.some(word => word === undefined)) {
    await fs.rm(data, { force: true });
    return undefined;
  }
  const program = windowsHelper ? 'pane-node' : 'sh';
  const runLine = `${program} ${words[0]} ${words[1]}`;
  if (!options.note) return runLine;
  await fs.writeFile(noteFile, `\x1b[36m[Pane]\x1b[0m ${options.note(runLine)}\n`, { mode: 0o600 });
  return options.run === false ? `${program} ${words[0]} - ${words[2]}` : `${runLine} ${words[2]}`;
}
