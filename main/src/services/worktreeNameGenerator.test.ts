import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { WorktreeNameGenerator, type RunCli } from './worktreeNameGenerator';

const directory = mkdtempSync(path.join(tmpdir(), 'pane-naming-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));
vi.spyOn(console, 'warn').mockImplementation(() => undefined);

const model = (args: string[]) => {
  const flag = args.findIndex(arg => arg === '--model' || arg === '-m');
  return flag < 0 ? undefined : args[flag + 1];
};
const claudeSays = (result: string) => JSON.stringify({ result });
const generator = (installed: string[], run: RunCli) =>
  new WorktreeNameGenerator(name => (installed.includes(name) ? `/bin/${name}` : null), run, () => directory);

describe('WorktreeNameGenerator', () => {
  it('asks claude with its small model and no tools', async () => {
    const run = vi.fn<RunCli>(async () => claudeSays('fix-webhook-retries\n'));
    await expect(generator(['claude', 'codex'], run).generateWorktreeName('Fix payment webhook retries')).resolves.toBe('fix-webhook-retries');
    expect(run).toHaveBeenCalledTimes(1);
    const [executable, args, options] = run.mock.calls[0];
    expect(executable).toBe('/bin/claude');
    expect(model(args)).toBe('haiku');
    expect(args).toContain('--tools=');
    expect(options.input).toContain('Fix payment webhook retries');
    expect(args.join(' ')).not.toContain('Fix payment');
  });

  it('gives a session name with spaces', async () => {
    await expect(generator(['claude'], async () => claudeSays('"Fix Webhook Retries."')).generateSessionName('x')).resolves.toBe('Fix Webhook Retries');
  });

  it("uses the CLI's default model when the small one is unavailable", async () => {
    const run = vi.fn<RunCli>(async (_executable, args) => {
      if (model(args)) throw new Error('model not found');
      return claudeSays('webhook retries');
    });
    await expect(generator(['claude'], run).generateWorktreeName('x')).resolves.toBe('webhook-retries');
    expect(run.mock.calls.map(call => model(call[1]))).toEqual(['haiku', undefined]);
  });

  it('asks codex, with each enabled MCP server turned off, when claude is not installed', async () => {
    const run = vi.fn<RunCli>(async (_executable, args) => {
      if (args[0] === 'mcp') return JSON.stringify([{ name: 'linear', enabled: true }, { name: 'off', enabled: false }]);
      writeFileSync(args[args.indexOf('--output-last-message') + 1], 'add-dark-mode\n');
      return '';
    });
    await expect(generator(['codex'], run).generateWorktreeName('Add dark mode')).resolves.toBe('add-dark-mode');
    const exec = run.mock.calls[1][1];
    expect(model(exec)).toBe('gpt-6-luna');
    expect(exec).toContain('mcp_servers.linear.enabled=false');
    expect(exec).not.toContain('mcp_servers.off.enabled=false');
  });

  it('names from the prompt when no CLI is installed or none answers', async () => {
    const failing: RunCli = async () => { throw new Error('not signed in'); };
    await expect(generator([], failing).generateWorktreeName('Fix payment webhook retries')).resolves.toBe('fix-payment-webhook');
    await expect(generator(['claude', 'codex'], failing).generateWorktreeName('Fix payment webhook retries')).resolves.toBe('fix-payment-webhook');
  });
});
