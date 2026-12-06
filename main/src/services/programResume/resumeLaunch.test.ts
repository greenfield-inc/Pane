import { spawnSync } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { displayProgramResumeCommand, prepareProgramResumeLaunch } from './resumeLaunch';

// Arguments a shell would rewrite if any of them ever became shell source.
const HOSTILE = ['$(touch pwned)', 'a; touch pwned', '`touch pwned`', "it's", '', 'two  spaces', '*', '~', '-n'];

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(path.join(os.tmpdir(), 'pane-resume-'));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** A script that prints its arguments as JSON, so a test can see exactly what the program received. */
function echoScript(): string {
  const script = path.join(directory, 'echo-args.cjs');
  writeFileSync(script, 'process.stdout.write(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));');
  return script;
}

describe('prepareProgramResumeLaunch', () => {
  it('types only its own two paths, never a word of the command', async () => {
    const line = await prepareProgramResumeLaunch({
      directory, panelId: 'panel-1', command: { argv: ['pi', ...HOSTILE] }, shellType: 'zsh', isWSL: false, platform: 'linux',
    });
    expect(line).toBe(`sh '${path.join(directory, 'pane-resume.sh')}' '${path.join(directory, 'panel-1.args')}'`);
    expect(readFileSync(path.join(directory, 'panel-1.args'), 'utf8')).toBe(['', 'pi', ...HOSTILE, ''].join('\n'));
  });

  it('hands PowerShell and cmd the node helper, and WSL and Git Bash the sh helper with paths they can read', async () => {
    const options = { directory: 'C:\\Users\\me\\.pane\\resume', panelId: 'p', command: { argv: ['pi'] } };
    const real = { ...options, directory };
    expect(await prepareProgramResumeLaunch({ ...real, shellType: 'powershell.exe', isWSL: false, platform: 'win32' }))
      .toBe(`pane-node '${path.join(directory, 'pane-resume.cjs')}' '${path.join(directory, 'p.args')}'`);
    expect(await prepareProgramResumeLaunch({ ...real, shellType: 'cmd', isWSL: false, platform: 'win32' }))
      .toBe(`pane-node "${path.join(directory, 'pane-resume.cjs')}" "${path.join(directory, 'p.args')}"`);
    const gitBash = await prepareProgramResumeLaunch({ ...real, shellType: 'bash', isWSL: false, platform: 'win32' });
    expect(gitBash).toBe(`sh '${path.join(directory, 'pane-resume.sh').replace(/\\/g, '/')}' '${path.join(directory, 'p.args').replace(/\\/g, '/')}'`);
    // The WSL line is built from the Windows path Pane wrote to; only its spelling is checked here.
    expect(options.directory.replace(/^C:\\/, '/mnt/c/').replace(/\\/g, '/')).toBe('/mnt/c/Users/me/.pane/resume');
  });

  it('gives no line, and leaves no arguments behind, when cmd cannot be given the path unchanged', async () => {
    const odd = path.join(directory, '100% mine');
    expect(await prepareProgramResumeLaunch({ directory: odd, panelId: 'p', command: { argv: ['pi'] }, shellType: 'cmd', isWSL: false, platform: 'win32' })).toBeUndefined();
    expect(existsSync(path.join(odd, 'p.args'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('starts the program with every argument unchanged, in the reported folder (sh helper)', async () => {
    const folder = mkdtempSync(path.join(directory, 'work '));
    const line = await prepareProgramResumeLaunch({
      directory, panelId: 'p', command: { argv: [process.execPath, echoScript(), ...HOSTILE], cwd: folder }, shellType: 'bash', isWSL: false,
    });
    const run = spawnSync('sh', ['-c', line ?? 'false'], { cwd: directory, encoding: 'utf8' });
    expect(run.stderr).toBe('');
    // SAFETY: echoScript() prints one JSON object with the arguments and folder it was started with.
    const result = JSON.parse(run.stdout) as { args: string[]; cwd: string };
    expect(result.args).toEqual(HOSTILE);
    expect(path.basename(result.cwd)).toBe(path.basename(folder));
    expect(existsSync(path.join(directory, 'pwned'))).toBe(false);
    expect(existsSync(path.join(folder, 'pwned'))).toBe(false);
    // The arguments are used once.
    expect(existsSync(path.join(directory, 'p.args'))).toBe(false);
    expect(spawnSync('sh', ['-c', line ?? 'false'], { encoding: 'utf8' }).status).toBe(1);
  });

  it('adds a note for the helper to print, and with run off a line that starts nothing', async () => {
    const options = { directory, panelId: 'p', command: { argv: ['nvim', '-S'] }, shellType: 'zsh', isWSL: false, platform: 'linux' as const };
    const helper = `'${path.join(directory, 'pane-resume.sh')}'`;
    const args = `'${path.join(directory, 'p.args')}'`;
    const note = `'${path.join(directory, 'p.note')}'`;

    expect(await prepareProgramResumeLaunch({ ...options, note: () => 'Resuming nvim' })).toBe(`sh ${helper} ${args} ${note}`);
    expect(readFileSync(path.join(directory, 'p.note'), 'utf8')).toBe('\x1b[36m[Pane]\x1b[0m Resuming nvim\n');

    expect(await prepareProgramResumeLaunch({ ...options, run: false, note: runLine => `To resume it, run: ${runLine}` })).toBe(`sh ${helper} - ${note}`);
    expect(readFileSync(path.join(directory, 'p.note'), 'utf8')).toContain(`To resume it, run: sh ${helper} ${args}\n`);
    // The arguments stay for the line the note names.
    expect(readFileSync(path.join(directory, 'p.args'), 'utf8')).toBe('\nnvim\n-S\n');
  });

  it('prints the note once, then starts the program or nothing (the helper this system runs)', async () => {
    const windows = process.platform === 'win32';
    const options = { directory, panelId: 'p', command: { argv: [process.execPath, echoScript(), 'a b'] }, shellType: windows ? 'powershell' : 'bash', isWSL: false };
    const helper = (words: string[]) => (windows
      ? spawnSync(process.execPath, [path.join(directory, 'pane-resume.cjs'), ...words], { cwd: directory, encoding: 'utf8' })
      : spawnSync('sh', [path.join(directory, 'pane-resume.sh'), ...words], { cwd: directory, encoding: 'utf8' }));
    const args = path.join(directory, 'p.args');
    const note = path.join(directory, 'p.note');

    await prepareProgramResumeLaunch({ ...options, run: false, note: () => 'Not resumed yet.' });
    const shown = helper(['-', note]);
    expect(shown.status).toBe(0);
    expect(shown.stdout).toBe('\x1b[36m[Pane]\x1b[0m Not resumed yet.\n');
    expect(existsSync(note)).toBe(false);
    expect(existsSync(args)).toBe(true);

    await prepareProgramResumeLaunch({ ...options, note: () => 'Resuming.' });
    const ran = helper([args, note]);
    expect(ran.stderr).toBe('');
    expect(ran.stdout.startsWith('\x1b[36m[Pane]\x1b[0m Resuming.\n')).toBe(true);
    // SAFETY: after the note line, echoScript() prints one JSON object with the arguments it was started with.
    expect((JSON.parse(ran.stdout.slice(ran.stdout.indexOf('\n') + 1)) as { args: string[] }).args).toEqual(['a b']);
    expect(existsSync(args)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('does not start the program when its folder is gone (sh helper)', async () => {
    const line = await prepareProgramResumeLaunch({
      directory, panelId: 'p', command: { argv: [process.execPath, echoScript()], cwd: path.join(directory, 'gone') }, shellType: 'bash', isWSL: false,
    });
    const run = spawnSync('sh', ['-c', line ?? 'false'], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain('is gone');
  });

  it.runIf(process.platform === 'win32')('starts the program with every argument unchanged, in the reported folder (node helper)', async () => {
    const folder = mkdtempSync(path.join(directory, 'work '));
    await prepareProgramResumeLaunch({
      directory, panelId: 'p', command: { argv: [process.execPath, echoScript(), ...HOSTILE, 'say "hi"', 'C:\\dir\\'], cwd: folder }, shellType: 'powershell', isWSL: false,
    });
    const run = spawnSync(process.execPath, [path.join(directory, 'pane-resume.cjs'), path.join(directory, 'p.args')], { cwd: directory, encoding: 'utf8' });
    expect(run.stderr).toBe('');
    // SAFETY: echoScript() prints one JSON object with the arguments and folder it was started with.
    const result = JSON.parse(run.stdout) as { args: string[]; cwd: string };
    expect(result.args).toEqual([...HOSTILE, 'say "hi"', 'C:\\dir\\']);
    expect(path.basename(result.cwd)).toBe(path.basename(folder));
    expect(existsSync(path.join(directory, 'p.args'))).toBe(false);
  });

  it.runIf(process.platform === 'win32')('finds a bare name on PATH, and runs a batch file only with arguments cmd leaves alone (node helper)', async () => {
    const bin = mkdtempSync(path.join(directory, 'bin'));
    writeFileSync(path.join(bin, 'qa-tool.cmd'), `@echo off\r\n"${process.execPath}" "${echoScript()}" %*\r\n`);
    const env = { ...process.env, PATH: `${bin};${process.env.PATH ?? ''}` };
    const helper = [path.join(directory, 'pane-resume.cjs'), path.join(directory, 'p.args')];

    await prepareProgramResumeLaunch({ directory, panelId: 'p', command: { argv: ['qa-tool', '--session', 'a b', ''] }, shellType: 'powershell', isWSL: false });
    const plain = spawnSync(process.execPath, helper, { cwd: directory, env, encoding: 'utf8' });
    expect(plain.stderr).toBe('');
    // SAFETY: echoScript() prints one JSON object with the arguments it was started with.
    expect((JSON.parse(plain.stdout) as { args: string[] }).args).toEqual(['--session', 'a b', '']);

    await prepareProgramResumeLaunch({ directory, panelId: 'p', command: { argv: ['qa-tool', 'a & echo pwned'] }, shellType: 'powershell', isWSL: false });
    const refused = spawnSync(process.execPath, helper, { cwd: directory, env, encoding: 'utf8' });
    expect(refused.status).toBe(1);
    expect(refused.stdout).toBe('');
    expect(refused.stderr).toContain('batch file');

    await prepareProgramResumeLaunch({ directory, panelId: 'p', command: { argv: ['no-such-program-qa'] }, shellType: 'powershell', isWSL: false });
    expect(spawnSync(process.execPath, helper, { cwd: directory, env, encoding: 'utf8' }).stderr).toContain('was not found');
  });
});

describe('displayProgramResumeCommand', () => {
  it('shows plain words as they are and quotes the rest, with invisible characters removed', () => {
    expect(displayProgramResumeCommand({ argv: ['pi', '--session', '/home/me/a.jsonl'] })).toBe('pi --session /home/me/a.jsonl');
    expect(displayProgramResumeCommand({ argv: ['sh', '', 'a b', 'safe\u202Eevil'] })).toBe('sh "" "a b" safeevil');
  });
});
