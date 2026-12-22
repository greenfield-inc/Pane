import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeShortNames, codexModels, shortNameOption, withStartingModels } from './startingModels';

// Claude Code 2.1.356's own words.
const HELP = `  --mcp-config <configs...>             Load MCP servers from 'files'
  --model <model>                       Model for the current session. Use an
                                        alias for the latest model (e.g.
                                        'fable', 'opus', or 'sonnet') or a
                                        model's full name.
  -n, --name <name>                     Set a display name ('mine')
`;
const CATALOG = JSON.stringify({ models: [{ slug: 'gpt-6.1-sol', visibility: 'list', priority: 1 }, { slug: 'codex-auto-review', visibility: 'hide' }, { slug: 'gpt-6-luna', visibility: 'list' }] });

describe('the models of an agent no chat has shown yet', () => {
  it('reads Claude Code short names and the models Codex lists', () => {
    expect(claudeShortNames(HELP)).toEqual(['default', 'opus', 'sonnet', 'haiku', 'fable']);
    expect(claudeShortNames('no such option')).toEqual(['default', 'opus', 'sonnet', 'haiku']);
    expect(codexModels(CATALOG)).toEqual(['gpt-6.1-sol', 'gpt-6-luna']);
  });

  it('finds a short name in an account\'s own list, for Claude only', () => {
    const options = [{ value: 'default' }, { value: 'opus[1m]' }, { value: 'claude-haiku-5-5' }];
    expect(shortNameOption('claude', 'opus', options)?.value).toBe('opus[1m]');
    expect(shortNameOption('claude', 'haiku', options)?.value).toBe('claude-haiku-5-5');
    expect(shortNameOption('claude', 'sonnet', options)).toBeUndefined();
    expect(shortNameOption('codex', 'opus', options)).toBeUndefined();
  });

  describe.skipIf(process.platform === 'win32')('from the installed CLIs', () => {
    let bin = '';
    const read = (known: Parameters<typeof withStartingModels>[0]) => withStartingModels(known, `${bin}:/usr/bin:/bin`);
    beforeEach(() => { bin = mkdtempSync(path.join(tmpdir(), 'starting-models-')); });
    afterEach(() => { rmSync(bin, { recursive: true, force: true }); });
    const install = (name: string, output: string, exit = 0) => {
      writeFileSync(path.join(bin, name), `#!/bin/sh\ncat <<'END'\n${output}\nEND\nexit ${exit}\n`);
      chmodSync(path.join(bin, name), 0o755);
    };

    it('fills in only what no chat has shown, and leaves out a CLI that cannot say', async () => {
      install('claude', HELP);
      install('codex', CATALOG);
      const shown = { model: { id: 'model', name: 'Model', currentValue: 'opus', options: [{ value: 'opus', name: 'Opus 5.6' }] } };
      const choices = await read({ claude: shown });
      expect(choices.claude).toBe(shown);
      expect(choices.codex?.model?.options).toEqual([{ value: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' }, { value: 'gpt-6-luna', name: 'GPT-6 Luna' }]);
      expect((await read({})).claude?.model?.options.map(option => option.name)).toEqual(['Default (recommended)', 'Opus', 'Sonnet', 'Haiku', 'Fable']);
      install('codex', 'error: unrecognized subcommand', 2);
      expect((await read({ claude: shown })).codex).toBeUndefined();
    });
  });
});
