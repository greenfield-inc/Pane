import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, beforeEach, expect, it } from 'vitest';

/** patches/README.md, "@greenfieldco/agent-farm": what the patch does for an added account. */
let root: string;
let codexHome: (bundle: string, route: string, env: Record<string, string>, home: string) => string;
let command: (bundle: string, route: string, options: { mcp: 'inherit' | 'strict'; home: string; env: Record<string, string>; prepare: false }) => { argv: string[] };

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-codex-account-'));
  ({ codexHome, command } = await import(pathToFileURL(path.resolve(__dirname, '../../../node_modules/@greenfieldco/agent-farm/dist/runtime.js')).href));
  fs.mkdirSync(path.join(root, 'bundle', 'main', 'skills'), { recursive: true });
  fs.writeFileSync(path.join(root, 'bundle', 'manifest.json'), JSON.stringify({ profile: 'x/builder', directory: root }));
  for (const account of ['first', 'second']) {
    fs.mkdirSync(path.join(root, account));
    fs.writeFileSync(path.join(root, account, 'auth.json'), account);
  }
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function homeFor(folder: string, account?: string): string {
  const env = { CODEX_HOME: path.join(root, folder) };
  return codexHome(path.join(root, 'bundle'), 'main', account ? { ...env, AGENT_FARM_CODEX_ACCOUNT: account } : env, root);
}
const loginIn = (home: string) => fs.readFileSync(path.join(home, 'auth.json'), 'utf8');

it('gives the same profile in the same folder its own home, and login, per account', () => {
  const original = homeFor('first');
  const second = homeFor('second', 'codex/second');

  expect(second).not.toBe(original);
  expect([loginIn(original), loginIn(second)]).toEqual(['first', 'second']);
});

it('refuses an account whose login is gone, rather than run on the one it linked before', () => {
  homeFor('second', 'codex/second');
  fs.rmSync(path.join(root, 'second', 'auth.json'));

  expect(() => homeFor('second', 'codex/second')).toThrow(/codex\/second has no login/);
});

it('gives Claude the person\'s own MCP servers when the launch asks for them, before the profile\'s, and never to a strict one', () => {
  const bundle = path.join(root, 'bundle');
  fs.writeFileSync(path.join(bundle, 'manifest.json'), JSON.stringify({ profile: 'x/builder', directory: root, nodes: { main: { harness: 'claude', connections: {}, children: {}, launch: { model: { name: 'opus' } } } } }));
  const argv = (mcp: 'inherit' | 'strict') => command(bundle, 'main', { mcp, home: root, env: { AGENT_FARM_CLAUDE_MCP_CONFIG: '/home/.claude.json' }, prepare: false }).argv;

  const inherit = argv('inherit');
  expect(inherit[inherit.indexOf('--mcp-config=/home/.claude.json') + 1]).toBe('--mcp-config');
  expect(argv('strict').join(' ')).not.toContain('/home/.claude.json');
});
