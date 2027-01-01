import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { raiseSessionInstructionLimit, withWholeSessionInstructions } from './codexInstructionLimit';

const LIMIT = 'project_doc_max_bytes=2147483647';
const folders: string[] = [];

/** A Session folder whose AGENTS.md has `bytes` bytes. */
function sessionFolder(bytes: number): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-codex-limit-'));
  folders.push(folder);
  fs.writeFileSync(path.join(folder, 'AGENTS.md'), 'x'.repeat(bytes));
  return folder;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
});

describe('a Codex command in a Session', () => {
  it.each([
    ['a fresh start', 'codex --yolo', 'codex --yolo', `codex -c ${LIMIT} --yolo`],
    ['a start with a first prompt', 'codex --yolo', `codex --yolo 'a & b'`, `codex -c ${LIMIT} --yolo 'a & b'`],
    ['a resume', 'codex --yolo', `codex --yolo resume "id" --cd '/tmp/s'`, `codex -c ${LIMIT} --yolo resume "id" --cd '/tmp/s'`],
    ['its own CODEX_HOME', 'CODEX_HOME=~/codex codex', 'CODEX_HOME=~/codex codex resume "id"', `CODEX_HOME=~/codex codex -c ${LIMIT} resume "id"`],
  ])('reads the whole file on %s', (_label, saved, command, expected) => {
    expect(withWholeSessionInstructions({ saved, command, agent: 'codex', platform: 'linux' })).toBe(expected);
  });

  it.each([
    ['C:\\tools\\codex', 'codex'],
    ['& "C:\\Program Files\\codex.exe"', 'codex'],
    ['codex.cmd', 'codex'],
    // Pane detects no agent for this one.
    ['codex.exe', undefined],
  ])('reads the whole file through a Windows executable: %s', (executable, agent) => {
    const saved = `${executable} --yolo`;
    expect(withWholeSessionInstructions({ saved, command: saved, agent, platform: 'win32' })).toBe(`${executable} -c ${LIMIT} --yolo`);
  });

  it.each([
    'codex -c project_doc_max_bytes=90000 --yolo',
    'codex --config=project_doc_max_bytes=90000',
    'agent-farm run pane/codex --native-arg=-c --native-arg=project_doc_max_bytes=90000',
  ])('keeps a limit the command sets itself: %s', own => {
    expect(withWholeSessionInstructions({ saved: own, command: own, agent: 'codex', platform: 'linux' })).toBe(own);
  });

  it('raises the limit when only a prompt mentions it', () => {
    const command = `codex "why is project_doc_max_bytes=4096?"`;
    expect(withWholeSessionInstructions({ saved: 'codex', command, agent: 'codex', platform: 'linux' })).toBe(`codex -c ${LIMIT} "why is project_doc_max_bytes=4096?"`);
  });

  it('passes the limit through Agent Farm to a Codex profile, on a start and a resume', () => {
    const saved = 'agent-farm run greenfield/orchestrator:codex';
    const flags = `--native-arg=--config --native-arg=${LIMIT}`;
    expect(withWholeSessionInstructions({ saved, command: saved, agent: 'codex', platform: 'linux' })).toBe(`${saved} ${flags}`);
    expect(withWholeSessionInstructions({ saved, command: `${saved} --resume "id"`, agent: 'codex', platform: 'linux' })).toBe(`${saved} ${flags} --resume "id"`);
  });

  it('leaves another agent\'s command alone', () => {
    for (const saved of ['claude --yolo', 'agent-farm run greenfield/orchestrator']) {
      expect(withWholeSessionInstructions({ saved, command: saved, agent: 'claude', platform: 'linux', folder: sessionFolder(60_000) })).toBe(saved);
    }
  });
});

describe('a Session file Codex would still cut', () => {
  it.each(['./my-codex.sh', "bash -lc 'codex'", 'env -C /opt/codex codex'])('is logged when Pane can\'t add the limit, with how to fix it: %s', saved => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const folder = sessionFolder(55_279);
    expect(withWholeSessionInstructions({ saved, command: saved, agent: 'codex', platform: 'linux', folder })).toBe(saved);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/55279 bytes.*first 32768.*project_doc_max_bytes/s));
  });

  it('is logged with the last of the command\'s own limits, which Codex uses', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const own = 'codex -c project_doc_max_bytes=90000 -c project_doc_max_bytes=40000';
    withWholeSessionInstructions({ saved: own, command: own, agent: 'codex', platform: 'linux', folder: sessionFolder(55_279) });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('first 40000'));
  });

  it('doesn\'t stop the launch, or log its command, when the file can\'t be checked', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(fs, 'statSync').mockImplementation(() => { throw Object.assign(new Error('denied: private'), { code: 'EACCES' }); });
    const saved = './my-codex.sh --message private';
    expect(withWholeSessionInstructions({ saved, command: saved, agent: 'codex', platform: 'linux', folder: '/session' })).toBe(saved);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('EACCES'));
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('private'));
  });

  it('is not logged when the whole file fits', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    withWholeSessionInstructions({ saved: 'codex', command: 'codex', agent: 'codex', platform: 'linux', folder: sessionFolder(55_279) });
    withWholeSessionInstructions({ saved: './my-codex.sh', command: './my-codex.sh', agent: 'codex', platform: 'linux', folder: sessionFolder(20_000) });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('a chat in a Session', () => {
  const configAfter = (agent: string, env: NodeJS.ProcessEnv, folder = sessionFolder(55_279)) => { raiseSessionInstructionLimit(agent, env, folder); return env.CODEX_CONFIG; };

  it('adds the limit to the Codex adapter\'s config and keeps the rest', () => {
    expect(JSON.parse(configAfter('codex', {}) ?? '')).toEqual({ project_doc_max_bytes: 2147483647 });
    expect(JSON.parse(configAfter('codex', { CODEX_CONFIG: '{"model":"m"}' }) ?? '')).toEqual({ project_doc_max_bytes: 2147483647, model: 'm' });
    expect(JSON.parse(configAfter('codex', { CODEX_CONFIG: '{"project_doc_max_bytes":90000}' }) ?? '')).toEqual({ project_doc_max_bytes: 90000 });
  });

  it('logs when the chat\'s own limit cuts the file', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    configAfter('codex', { CODEX_CONFIG: '{"project_doc_max_bytes":4096}' });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/55279 bytes.*first 4096/));
  });

  it('leaves another agent, and a config it can\'t read, alone', () => {
    expect(configAfter('claude', {})).toBeUndefined();
    expect(configAfter('codex', { CODEX_CONFIG: 'not json' })).toBe('not json');
  });
});
