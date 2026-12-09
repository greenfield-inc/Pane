import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentChatConfigOption } from '../../../../shared/types/agentChat';
import { AgentModelChoicesStore } from './agentModelChoices';

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

function store() {
  const folder = mkdtempSync(path.join(tmpdir(), 'pane-model-choices-'));
  folders.push(folder);
  const file = path.join(folder, 'chat-tabs', 'model-choices.json');
  return { file, choices: new AgentModelChoicesStore(file) };
}

const model = (current: string): AgentChatConfigOption => ({ id: 'model', name: 'Model', category: 'model', currentValue: current, options: [{ value: 'opus', name: 'Opus 5.5' }, { value: 'fable', name: 'Fable 5.2' }] });
const effort = (current: string, values: string[]): AgentChatConfigOption => ({ id: 'effort', name: 'Effort', category: 'thought_level', currentValue: current, options: values.map(value => ({ value, name: value })) });
const mode: AgentChatConfigOption = { id: 'mode', name: 'Mode', category: 'mode', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] };

describe('AgentModelChoicesStore (T-203)', () => {
  it('keeps the model setting and each model\'s own efforts, and nothing else the chat offers', () => {
    const { file, choices } = store();
    choices.record('claude', [mode, model('opus'), effort('medium', ['low', 'medium', 'high'])]);
    choices.record('claude', [mode, model('fable'), effort('medium', ['medium', 'max'])]);
    expect(choices.get('claude')).toEqual({
      model: model('fable'),
      efforts: { opus: effort('medium', ['low', 'medium', 'high']), fable: effort('medium', ['medium', 'max']) },
    });
    expect(choices.get('codex')).toBeUndefined();
    // Saved for the next start, readable only by this user.
    expect(new AgentModelChoicesStore(file).get('claude')).toEqual(choices.get('claude'));
    // POSIX permissions; Windows has none to check.
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('forgets a model\'s effort once it offers none, and ignores an agent with no model setting', () => {
    const { choices } = store();
    choices.record('claude', [model('opus'), effort('high', ['high'])]);
    choices.record('claude', [model('opus')]);
    expect(choices.get('claude')?.efforts).toEqual({});
    choices.record('cursor', [mode]);
    expect(choices.get('cursor')).toBeUndefined();
  });

  it('writes only when what the agent offers changed', () => {
    const { file, choices } = store();
    choices.record('claude', [model('opus')]);
    const first = readFileSync(file, 'utf8');
    const written = statSync(file).mtimeMs;
    choices.record('claude', [model('opus')]);
    expect(statSync(file).mtimeMs).toBe(written);
    expect(readFileSync(file, 'utf8')).toBe(first);
  });

  it('reads a damaged file as empty, and the next record writes it again cleanly', () => {
    for (const damaged of ['{"claude": {"model": ', JSON.stringify({ claude: { model: 'opus', efforts: [] } })]) {
      const { file } = store();
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, damaged);
      const fresh = new AgentModelChoicesStore(file);
      expect(fresh.get('claude')).toBeUndefined();
      fresh.record('claude', [model('opus'), effort('high', ['low', 'high'])]);
      const expected = { claude: { model: model('opus'), efforts: { opus: effort('high', ['low', 'high']) } } };
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(expected);
      expect(new AgentModelChoicesStore(file).get('claude')).toEqual(expected.claude);
    }
  });
});
