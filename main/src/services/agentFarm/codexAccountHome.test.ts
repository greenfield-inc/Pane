import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';
import { afterEach, beforeEach, expect, it } from 'vitest';

/** patches/README.md, "@greenfieldco/agent-farm": which Codex login an Agent Farm profile runs on. */
let root: string;
let codexHome: (bundle: string, route: string, env: Record<string, string>, home: string) => string;

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-codex-account-'));
  ({ codexHome } = await import(pathToFileURL(path.resolve(__dirname, '../../../node_modules/@greenfieldco/agent-farm/dist/runtime.js')).href));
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
