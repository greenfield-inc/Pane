// node --test scripts/pane-guardrails.test.mjs
// The Claude Code PreToolUse hook .claude/hooks/pane-guardrails.sh, run the way
// Claude Code runs it: the tool call as JSON on stdin, exit 2 to block.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const hook = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.claude', 'hooks', 'pane-guardrails.sh');
const HOME = '/Users/tester';

/** Runs the hook for one Bash command; `paneDir` is PANE_DIR in the hook's environment. */
function run(command, paneDir) {
  const env = { ...process.env, HOME };
  delete env.PANE_DIR;
  if (paneDir !== undefined) env.PANE_DIR = paneDir;
  const input = JSON.stringify({
    session_id: 's',
    cwd: `${HOME}/repo/.pane/scratch`,
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command, description: 'a command' },
  });
  return spawnSync('bash', [hook], { input, encoding: 'utf8', env });
}

const BLOCKED = [
  'pnpm electron-dev',
  'pnpm run electron-dev',
  'cd main && pnpm electron-dev',
  'pnpm dev',
  'pnpm run dev',
  'pnpm daemon:headless',
  'pnpm test',
  'pnpm test tests/smoke.spec.ts',
  'pnpm build:main && pnpm dev',
  'pnpm dev\nPANE_DIR=~/.pane_test pnpm dev',
  'PANE_DIR=~/.pane_test pnpm build:main && pnpm dev',
  'PANE_DIR=~/.pane pnpm dev',
  'PANE_DIR=$HOME/.pane pnpm dev',
  'PANE_DIR="$HOME/.pane" pnpm dev',
  'PANE_DIR=/Users/someone/.pane/ pnpm test',
  'export PANE_DIR=~/.pane',
  'rm -rf ~/.pane',
  'rm -rf "$HOME/.pane"',
  'rm -rf /tmp/scratch ~/.pane/',
  'rm -rf ~/.pane/*',
  'rm -rf /tmp/pane-daemon-*',
  'rm -rf /tmp/pane-daemon-501-*',
  'pnpm release:mac:universal',
  'pnpm run release:linux',
  'npm publish',
  'npm publish --access public',
  'pnpm publish',
  'pnpm --filter runpane publish',
  'npm publish --dry-run && npm publish',
  'pnpm publish --dry-run\npnpm publish',
  'npm publish; npm publish --dry-run',
  'gh release create v2.5.0',
  'electron-builder --mac --publish always',
  'pnpm exec electron-builder --linux -p always',
];

const ALLOWED = [
  'PANE_DIR=~/.pane_test pnpm dev',
  'PANE_DIR=/tmp/pane-qa pnpm test',
  'PANE_DIR=~/.pane-qa pnpm daemon:headless',
  'PANE_DIR="$HOME/.pane_dev" pnpm dev',
  'export PANE_DIR=~/.pane_test && pnpm dev',
  'export PANE_DIR=/tmp/pane-qa\npnpm test',
  'cd main && PANE_DIR=~/.pane_test pnpm dev',
  'pnpm test:ci:minimal',
  'pnpm test:runpane-contract',
  'pnpm --filter frontend test',
  'pnpm --filter main exec vitest run',
  'pnpm --dir frontend test',
  'pnpm check:fast',
  'pnpm electron-dev:custom',
  'pnpm electron:rebuild',
  'pnpm run build:mac',
  'electron-builder --mac --publish never',
  'npm publish --dry-run',
  'pnpm publish --dry-run && npm publish --dry-run',
  'npm rebuild better-sqlite3-multiple-ciphers',
  'rm -rf ~/.pane_test',
  'rm -rf /tmp/pane-test-123',
  'rm -rf /tmp/pane-daemon-501-ab12cd',
  'rm -rf .pane/scratch/qa',
  'ls ~/.pane',
  'ls /tmp/pane-daemon-*',
  'gh release upload pr-assets-2 shot.png --clobber',
  'gh release view v2.4.279',
  'gh pr create --title "Add pnpm dev guard"',
  'git commit -m "never run pnpm electron-dev or rm -rf ~/.pane"',
  "echo 'npm publish and gh release create v1 are blocked'",
  "cat > notes.md <<'EOF'\nRun `pnpm dev` with a test data folder; `electron-builder --mac --publish always` and `npm publish` are blocked.\nEOF",
  'ls -la',
];

for (const command of BLOCKED) {
  test(`blocks: ${command}`, () => {
    const result = run(command);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /^BLOCKED: /);
  });
}

for (const command of ALLOWED) {
  test(`allows: ${command}`, () => {
    const result = run(command);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
  });
}

test('an isolated PANE_DIR in the environment allows a bare launch', () => {
  for (const command of ['pnpm dev', 'pnpm test', 'pnpm daemon:headless']) {
    assert.equal(run(command, '/tmp/pane-qa').status, 0, command);
  }
});

test('the real ~/.pane as PANE_DIR in the environment still blocks a bare launch', () => {
  assert.equal(run('pnpm dev', `${HOME}/.pane`).status, 2);
  assert.equal(run('pnpm test', `${HOME}/.pane/`).status, 2);
});

test('the blocked launch is named with the isolated command to run instead', () => {
  assert.match(run('pnpm run daemon:headless').stderr, /PANE_DIR=~\/\.pane_test pnpm daemon:headless/);
});

test('input that is not a tool call is allowed', () => {
  const result = spawnSync('bash', [hook], { input: 'pnpm dev', encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
