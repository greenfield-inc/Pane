import { copyFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Transcripts } from './transcripts';

const ID = '11111111-1111-4111-8111-111111111111';
let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'pane-transcripts-'));
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(home, 'claude'));
  vi.stubEnv('CODEX_HOME', path.join(home, 'codex'));
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); rmSync(home, { recursive: true, force: true }); });

it('follows a conversation to the profile’s store it was brought to, whichever store is read last', async () => {
  const at = (store: string) => {
    const file = path.join(home, store, 'sessions', '2026', '12', '20', `rollout-2026-12-20T10-00-00-${ID}.jsonl`);
    mkdirSync(path.dirname(file), { recursive: true });
    return file;
  };
  const profile = (name: string) => at(path.join('.cache', 'agent-farm', 'native-proof', name));
  const later = () => new Promise(resolve => setTimeout(resolve, 20));
  const own = at('codex');
  writeFileSync(own, '{}\n');
  const transcripts = new Transcripts();
  transcripts.find(ID);
  await transcripts.look();
  expect(transcripts.find(ID)).toBe(own);

  const [brought, older] = [profile('a'), profile('b')];
  await later();
  copyFileSync(own, older);
  await later();
  copyFileSync(own, brought);
  // As a copy on Windows keeps the original's modified time.
  utimesSync(brought, 60, 60);
  transcripts.lookAgain(ID);
  // Until it was looked for, the one known stays, so a saved Session never reads as missing it.
  expect(transcripts.find(ID)).toBe(own);
  expect(transcripts.unfound([ID])).toBeUndefined();
  expect(transcripts.waiting()).toBe(true);
  await transcripts.look();
  expect(transcripts.find(ID)).toBe(brought);
  expect(transcripts.waiting()).toBe(false);
});
