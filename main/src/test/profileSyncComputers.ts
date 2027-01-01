import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { afterEach } from 'vitest';
import { agentFarmConfigRoot, bundledAgentFarm, bundledAgentFarmProcess } from '../services/agentFarm/bundledAgentFarm';
import { ProfileEditor } from '../services/agentFarm/profileEditor';
import { ProfileSyncHost, runProfileSyncCommand, type ProfileSyncHostOptions } from '../services/agentFarm/profileSync';
import { ProfileSyncCoordinator, type ProfileSyncPeer } from '../services/agentFarm/profileSyncCoordinator';

export const execFileAsync = promisify(execFile);
const temporary: string[] = [];
/** Called at the top of a test file: each test's folders go when it ends. */
export function removeTempDirs(): void {
  afterEach(() => {
    for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
}

export function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'pane-profile-sync-'));
  temporary.push(dir);
  return dir;
}

export const bundle = bundledAgentFarm();
if (!bundle) throw new Error('Expected the pinned @greenfieldco/agent-farm package');

export async function agentFarm(paneDir: string, args: string[]): Promise<string> {
  const run = bundledAgentFarmProcess(bundle!, args, agentFarmConfigRoot(paneDir));
  return (await execFileAsync(run.executable, run.args, { env: run.env })).stdout;
}

/** A small plugin someone wrote, installed into a Pane's Agent Farm with the real CLI. */
export async function installFixture(paneDir: string, name = 'labtest', marker = 'APPLE'): Promise<void> {
  const source = path.join(tempDir(), name);
  const files = {
    'plugin.yaml': `name: ${name}\nversion: 0.1.0\ncli_major: 0\n`,
    'profiles/writer.yaml': 'agent: writer\n',
    'agents/writer.md': `---\nharness: claude\nmodel: claude-opus-5-5\ndescription: Drafts posts\n---\n\n# Writer\n\nMarker: ${marker}\n`,
  };
  for (const [relative, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(source, relative)), { recursive: true });
    writeFileSync(path.join(source, relative), content);
  }
  await agentFarm(paneDir, ['plugin', 'install', source]);
}

export const WRITER = (paneDir: string) => path.join(agentFarmConfigRoot(paneDir), 'plugins', 'labtest', 'agents', 'writer.md');

/** One computer: its Pane folder, its sync host, a clock and whether it is "online". */
export interface Computer {
  name: string;
  id: string;
  paneDir: string;
  host: ProfileSyncHost;
  editor: ProfileEditor;
  clock: { now: number };
  online: boolean;
}

export function computer(name: string, id: string, paneDir = tempDir(), extra: Partial<ProfileSyncHostOptions> = {}): Computer {
  const clock = { now: Date.now() };
  const host = new ProfileSyncHost({ paneDir, machine: () => id, name: () => name, bundle, now: () => clock.now, ...extra });
  // As ipc/profiles.ts wires it: every change runs under sync's lock and is recorded there.
  const editor = new ProfileEditor({ paneDir, machine: () => name, bundle, exclusive: (plugin, work) => host.exclusive(plugin, work) });
  return { name, id, paneDir, host, editor, clock, online: true };
}

/** How the desktop reaches another computer: its daemon's commands, with answers as JSON on the wire. */
export function peer(target: Computer): ProfileSyncPeer {
  return {
    key: `machine-${target.name}`,
    name: target.name,
    get online() { return target.online ? undefined : false; },
    async invoke(channel, args) {
      if (!target.online) throw new Error(`${target.name} is offline`);
      const answer = await runProfileSyncCommand(target.host, channel, JSON.parse(JSON.stringify(args[0] ?? null)));
      return JSON.parse(JSON.stringify(answer ?? null));
    },
  };
}

export function desktop(here: Computer, others: Computer[]): ProfileSyncCoordinator {
  return new ProfileSyncCoordinator({ local: here.host, peers: () => others.map(other => peer(other)), machine: () => here.id });
}

export const SVG = (fill: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="${fill}"/></svg>\n`;
export const OVERRIDES = (paneDir: string, plugin: string) => path.join(agentFarmConfigRoot(paneDir), 'profile-overrides', plugin);

/** Sets a profile's display with the real `agent-farm profiles set`, as the Profiles tab does, and records it. */
export async function setDisplay(on: Computer, ref: string, { title, description, photo }: { title?: string; description?: string; photo?: string }): Promise<void> {
  const args = ['profiles', 'set', ref];
  if (title !== undefined) args.push('--title', title);
  if (description !== undefined) args.push('--description', description);
  if (photo !== undefined) {
    let file = '';
    if (photo) {
      file = path.join(tempDir(), 'photo.svg');
      writeFileSync(file, photo);
    }
    args.push('--photo', file);
  }
  await agentFarm(on.paneDir, args);
  await on.host.recordChange();
}

export async function saveMarker(on: Computer, marker: string): Promise<void> {
  const text = readFileSync(WRITER(on.paneDir), 'utf8').replace(/Marker: \w+/, `Marker: ${marker}`);
  await on.editor.save('labtest', [{ path: 'agents/writer.md', content: text }]);
  await on.host.recordChange();
}
