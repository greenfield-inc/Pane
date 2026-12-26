import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { getClaudeConfigDir, getCodexHomeDir } from '../../utils/env';

const FIRST_WAIT_MS = 5_000;
const LONGEST_WAIT_MS = 10 * 60_000;

/** The transcript file of a conversation, by the agent's own id. One not found is looked for again, less and less often. */
export class Transcripts {
  private readonly found = new Map<string, string>();
  private readonly wanted = new Map<string, { wait: number; at: number }>();
  private readonly launches = new Map<string, string>();

  noteLaunch(panelId: string, launch: string): void { this.launches.set(panelId, launch); }
  launchOf(panelId: string): string | undefined { return this.launches.get(panelId); }

  find(id: string): string | undefined {
    const file = this.found.get(id);
    if (!file && !this.wanted.has(id)) this.wanted.set(id, { wait: FIRST_WAIT_MS, at: 0 });
    return file;
  }

  /** Of these conversations: whether one wasn't looked for yet, and whether one was and has no file. */
  unfound(ids: readonly string[]): 'soon' | 'missing' | undefined {
    const waiting = ids.flatMap(id => this.wanted.get(id) ?? []);
    return waiting.some(item => item.at === 0) ? 'soon' : waiting.length > 0 ? 'missing' : undefined;
  }

  /** One wasn't looked for yet. */
  waiting(): boolean { return this.unfound([...this.wanted.keys()]) === 'soon'; }

  async look(): Promise<void> {
    const due = [...this.wanted].filter(([, item]) => item.at <= Date.now());
    if (due.length === 0) return;
    const files = new Map<string, string>();
    await collect(path.join(getClaudeConfigDir(), 'projects'), 1, files);
    await collect(path.join(getCodexHomeDir(), 'sessions'), 3, files);
    // Agent Farm gives each Codex profile a home of its own.
    const homes = path.join(os.homedir(), '.cache', 'agent-farm', 'native-proof');
    for (const home of await fs.readdir(homes).catch(() => [])) await collect(path.join(homes, home, 'sessions'), 3, files);
    for (const [id, item] of due) {
      const file = files.get(id.toLowerCase());
      if (file) { this.found.set(id, file); this.wanted.delete(id); }
      else this.wanted.set(id, { ...item, at: Date.now() + item.wait, wait: Math.min(LONGEST_WAIT_MS, item.wait * 2) });
    }
  }
}

/** Every `<…id>.jsonl` exactly `depth` folders down, by its conversation id. */
async function collect(folder: string, depth: number, into: Map<string, string>): Promise<void> {
  const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const file = path.join(folder, entry.name);
    if (depth > 0) { if (entry.isDirectory() || entry.isSymbolicLink()) await collect(file, depth - 1, into); continue; }
    const id = /([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/i.exec(entry.name)?.[1];
    if (id && entry.isFile()) into.set(id.toLowerCase(), file);
  }
}
