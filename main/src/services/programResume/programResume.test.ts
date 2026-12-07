import { describe, expect, it } from 'vitest';
import {
  isProgramResumeCommand,
  isProgramResumeProgram,
  newProgramResumeToken,
  programResumeMac,
  ProgramResumeRecords,
  readProgramResumeReport,
  type ProgramResumePathStyle,
} from './programResume';

// Bodies and macs are the Program Resume Protocol 0.6 examples at
// https://www.superlogical.com/rex/docs/build/program-resume
const TOKEN = 'dummy-token-replace-me';
const NOW = 1795543200;
const NVIM = 'pid=74877:time=1795543200:argv=bnZpbQ==,LVM=,L2hvbWUvdXNlci8ubG9jYWwvc3RhdGUvbnZpbS9zZXNzaW9ucy84ZjJjMWQudmlt:mac=9dbb99bfb856749a87563839d7ce9062818d78cf25909db93f309e0cd3b1909b';
const LAZYGIT = 'pid=74877:time=1795543200:argv=bGF6eWdpdA==:cwd=L2hvbWUvdXNlci9zcmMvcHJvamVjdA==:mac=35cb909805c380336efd3689a125acc774a9dec8422a1d21492ebec06ca758e1';
const WRAPPER = 'pid=90412:time=1795543200:argv=cmVzdW1lLXdyYXA=,c3No,ZGV2Ym94:mac=e76149d0ba54a83570ffab0583867dacdfa23928ba9d18604f0badea88b62b65';
const CLEAR = 'pid=74877:time=1795543200:clear=1:mac=c30603369f98fef581a4098be889175b0c74f0641e49f8b25f4326cb38f97c93';

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');
const signed = (body: string, token = TOKEN) => `${body}:mac=${programResumeMac(body, token)}`;
const read = (body: string, pathStyle: ProgramResumePathStyle = 'posix', nowSeconds = NOW) =>
  readProgramResumeReport(body, { token: TOKEN, nowSeconds, pathStyle });
const argvReport = (argv: string[], extra = '') => signed(`pid=42:time=${NOW}:argv=${argv.map(b64).join(',')}${extra}`);

describe('readProgramResumeReport', () => {
  it('reads the spec examples', () => {
    expect(read(NVIM)).toEqual({
      kind: 'report',
      record: { pid: 74877, time: NOW, argv: ['nvim', '-S', '/home/user/.local/state/nvim/sessions/8f2c1d.vim'] },
    });
    expect(read(LAZYGIT)).toEqual({ kind: 'report', record: { pid: 74877, time: NOW, argv: ['lazygit'], cwd: '/home/user/src/project' } });
    expect(read(WRAPPER)).toEqual({ kind: 'report', record: { pid: 90412, time: NOW, argv: ['resume-wrap', 'ssh', 'devbox'] } });
    expect(read(CLEAR)).toEqual({ kind: 'clear', pid: 74877, time: NOW });
  });

  it('ignores a report whose mac was made with another token, has no mac, or is not last', () => {
    expect(read(signed(`pid=42:time=${NOW}:clear=1`, 'another-token-0123456789')).kind).toBe('ignored');
    expect(read(`pid=42:time=${NOW}:clear=1`).kind).toBe('ignored');
    expect(read(`${CLEAR}:need=pid`).kind).toBe('ignored');
    expect(read('?').kind).toBe('ignored');
    expect(read(CLEAR.toUpperCase()).kind).toBe('ignored');
  });

  it('ignores a signed report made outside the time window or older than the last one', () => {
    expect(read(CLEAR, 'posix', NOW + 61).kind).toBe('ignored');
    expect(read(CLEAR, 'posix', NOW - 61).kind).toBe('ignored');
    expect(read(CLEAR, 'posix', NOW + 60).kind).toBe('clear');
    expect(readProgramResumeReport(CLEAR, { token: TOKEN, nowSeconds: NOW, pathStyle: 'posix', lastAccepted: () => NOW + 1 }).kind).toBe('ignored');
    expect(readProgramResumeReport(CLEAR, { token: TOKEN, nowSeconds: NOW, pathStyle: 'posix', lastAccepted: () => NOW }).kind).toBe('clear');
  });

  it.each([
    ['a pair with no key', `pid=42:time=${NOW}:=x:clear=1`],
    ['a value outside the set', `pid=42:time=${NOW}:clear=1:note=a b`],
    ['a repeated key', `pid=42:time=${NOW}:clear=1:clear=1`],
    ['a second mac', `pid=42:time=${NOW}:clear=1:mac=00`],
    ['no time', 'pid=42:clear=1'],
    ['both argv and clear', `pid=42:time=${NOW}:argv=${b64('vim')}:clear=1`],
    ['neither argv nor clear', `pid=42:time=${NOW}`],
    ['clear that is not 1', `pid=42:time=${NOW}:clear=2`],
    ['a key Pane lacks named in need', `pid=42:time=${NOW}:clear=1:need=env`],
    ['an empty argv', `pid=42:time=${NOW}:argv=`],
    ['base64 that does not decode', `pid=42:time=${NOW}:argv=${b64('vim')},Q`],
    ['wrong padding', `pid=42:time=${NOW}:argv=QQ=`],
    ['invalid UTF-8', `pid=42:time=${NOW}:argv=${b64('vim')},${Buffer.from([0xff, 0xfe]).toString('base64')}`],
    ['a control character', `pid=42:time=${NOW}:argv=${b64('vim')},${b64('a\nb')}`],
    ['a relative program', `pid=42:time=${NOW}:argv=${b64('./vim')}`],
    ['a program that is an option', `pid=42:time=${NOW}:argv=${b64('-rf')}`],
    ['a relative cwd', `pid=42:time=${NOW}:argv=${b64('vim')}:cwd=${b64('src/project')}`],
  ])('rejects %s and names the owner', (_name, body) => {
    expect(read(signed(body))).toMatchObject({ kind: 'rejected', pid: 42 });
  });

  it('rejects a signed report with no usable pid without naming an owner', () => {
    expect(read(signed(`pid=0:time=${NOW}:clear=1`))).toMatchObject({ kind: 'rejected', pid: undefined });
  });

  it('keeps every argument as text: empty ones, shell syntax and unknown keys', () => {
    expect(read(argvReport(['sh', '', '$(reboot)', 'a; b', "it's"], ':future=1'))).toMatchObject({
      kind: 'report', record: { argv: ['sh', '', '$(reboot)', 'a; b', "it's"] },
    });
    expect(read(signed(`pid=42:time=${NOW}:argv=${b64('vim').replace(/=+$/, '')}:need=argv,cwd`))).toMatchObject({ kind: 'report', record: { argv: ['vim'] } });
  });

  it('rejects more arguments than Pane holds, and ignores a report too long to read', () => {
    expect(read(argvReport(Array.from({ length: 257 }, () => 'a'))).kind).toBe('rejected');
    expect(read(argvReport(Array.from({ length: 256 }, () => 'a'))).kind).toBe('report');
    expect(read(argvReport(['vim', 'x'.repeat(16 * 1024)])).kind).toBe('ignored');
  });

  it('reads paths by the system the program runs on', () => {
    for (const program of ['C:\\Program Files\\Git\\bin\\git.exe', 'C:/tools/pi.cmd', '\\\\server\\share\\tool.exe', 'pi']) {
      expect(isProgramResumeProgram(program, 'windows')).toBe(true);
    }
    for (const program of ['\\code', '/code', 'C:code', '/C:/Users/me/code', 'bin\\pi', '-x', '']) {
      expect(isProgramResumeProgram(program, 'windows')).toBe(false);
    }
    expect(isProgramResumeProgram('/usr/bin/vim', 'posix')).toBe(true);
    expect(isProgramResumeProgram('C:\\vim.exe', 'posix')).toBe(false);
    expect(read(argvReport(['pi'], `:cwd=${b64('C:\\Users\\me\\code')}`), 'windows')).toMatchObject({ kind: 'report', record: { cwd: 'C:\\Users\\me\\code' } });
    expect(read(argvReport(['pi'], `:cwd=${b64('C:\\Users\\me\\code')}`), 'posix').kind).toBe('rejected');
  });

  it('checks a command read back from disk against the same grammar', () => {
    expect(isProgramResumeCommand({ argv: ['pi', '--session', 'a b'], cwd: '/home/me' }, 'posix')).toBe(true);
    expect(isProgramResumeCommand({ argv: [] }, 'posix')).toBe(false);
    expect(isProgramResumeCommand({ argv: ['pi', 'a\nb'] }, 'posix')).toBe(false);
    expect(isProgramResumeCommand({ argv: ['../pi'] }, 'posix')).toBe(false);
    expect(isProgramResumeCommand({ argv: ['pi'], cwd: 'relative' }, 'posix')).toBe(false);
  });
});

describe('ProgramResumeRecords', () => {
  const records = () => new ProgramResumeRecords(TOKEN, 'posix');

  it('resumes the latest report and says when that changes', () => {
    const store = records();
    expect(store.report(NVIM, NOW)).toMatchObject({ changed: true });
    expect(store.report(NVIM, NOW)).toMatchObject({ changed: false });
    expect(store.report(WRAPPER, NOW).changed).toBe(true);
    expect(store.current()?.argv).toEqual(['resume-wrap', 'ssh', 'devbox']);
    expect(store.owners()).toEqual([74877, 90412]);
    expect(store.drop(90412)).toBe(true);
    expect(store.current()?.argv[0]).toBe('nvim');
  });

  it('removes the owner\'s record on clear and on a rejected report, and nothing on an ignored one', () => {
    const store = records();
    store.report(NVIM, NOW);
    expect(store.report(signed(`pid=74877:time=${NOW}:clear=1`, 'another-token-0123456789'), NOW)).toMatchObject({ changed: false });
    expect(store.report('raw text from cat', NOW).changed).toBe(false);
    expect(store.current()).toBeDefined();
    expect(store.report(signed(`pid=74877:time=${NOW}:argv=${b64('./relative')}`), NOW)).toMatchObject({ changed: true, outcome: { kind: 'rejected' } });
    expect(store.current()).toBeUndefined();
    store.report(NVIM, NOW);
    expect(store.report(CLEAR, NOW).changed).toBe(true);
    expect(store.current()).toBeUndefined();
  });

  it('ignores a report older than the owner\'s last one, including after a clear', () => {
    const store = records();
    store.report(signed(`pid=7:time=${NOW + 5}:clear=1`), NOW);
    expect(store.report(signed(`pid=7:time=${NOW}:argv=${b64('vim')}`), NOW).outcome.kind).toBe('ignored');
    expect(store.report(signed(`pid=7:time=${NOW + 5}:argv=${b64('vim')}`), NOW).outcome.kind).toBe('report');
  });
});

describe('newProgramResumeToken', () => {
  it('is 22 to 64 characters of the token alphabet and differs every time', () => {
    const tokens = new Set(Array.from({ length: 50 }, newProgramResumeToken));
    expect(tokens.size).toBe(50);
    for (const token of tokens) expect(token).toMatch(/^[A-Za-z0-9_-]{22,64}$/);
  });
});
