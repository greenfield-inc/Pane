import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupRemoteHost } from '../daemon/setupRemoteHost';
import { ConfigManager } from './configManager';

// Windows has no owner-only mode bits to check.
describe.skipIf(process.platform === 'win32')('settings files that can hold keys', () => {
  let dir: string;
  const file = (name: string) => path.join(dir, name);
  const mode = async (name: string) => ((await fs.stat(file(name))).mode & 0o777).toString(8);
  const write = async (name: string, text: string, bits = 0o644) => {
    await fs.writeFile(file(name), text);
    await fs.chmod(file(name), bits);
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pane-file-modes-'));
    vi.stubEnv('PANE_DIR', dir);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('saves config.json readable only by its owner', async () => {
    const manager = new ConfigManager();
    await manager.initialize();
    expect(await mode('config.json')).toBe('600');
    await fs.chmod(file('config.json'), 0o644);
    await manager.updateConfig({ verbose: true });
    expect(await mode('config.json')).toBe('600');
  });

  it('keeps config.json readable only by its owner when remote host setup saves it', async () => {
    await write('config.json', '{"verbose":true}');
    await setupRemoteHost({ paneDir: dir, preferTunnel: 'ssh', installService: false });
    expect(JSON.parse(await fs.readFile(file('config.json'), 'utf8'))).toMatchObject({ verbose: true });
    expect(await mode('config.json')).toBe('600');
  });

  it('makes files from earlier versions private at startup and leaves every other file alone', async () => {
    // Pane never saves over a file it cannot parse, so only the startup step can change its mode.
    await write('config.json', '{ not json');
    // A save that never finished leaves its temporary copy behind.
    await write('config.json.123.1700000000000.abc.tmp', '{}');
    await write('pane-mcp-one.json', '{"mcpServers":{}}');
    await write('pane-base-mcp-two.json', '{"mcpServers":{}}');
    const earlierNames = ['config.json.tmp', 'foozol-mcp-one.json', 'foozol-base-mcp-two.json'];
    for (const name of earlierNames) await write(name, '{}');
    const others = ['custom-theme.json', 'custom-theme.json.1.2.tmp', 'config.json.bak', 'pane-mcp-one.json.tmp', 'pane-mcp-one.txt', 'my-pane-mcp-one.json', 'linked.txt'];
    for (const name of others) await write(name, '{}');
    await fs.symlink(file('linked.txt'), file('pane-mcp-link.json'));
    await fs.mkdir(file('pane-mcp-folder.json'));
    await fs.chmod(file('pane-mcp-folder.json'), 0o755);

    await new ConfigManager().initialize();

    expect(await mode('config.json')).toBe('600');
    expect(await fs.readFile(file('config.json'), 'utf8')).toBe('{ not json');
    expect(await mode('config.json.123.1700000000000.abc.tmp')).toBe('600');
    expect(await mode('pane-mcp-one.json')).toBe('600');
    expect(await mode('pane-base-mcp-two.json')).toBe('600');
    for (const name of earlierNames) expect(await mode(name)).toBe('600');
    for (const name of others) expect(await mode(name)).toBe('644');
    expect(await mode('pane-mcp-folder.json')).toBe('755');
  });

  it('starts when a file cannot be changed, and still makes the others private', async () => {
    await write('config.json', '{"verbose":true}');
    // Its owner cannot open this one.
    await write('pane-mcp-one.json', '{}', 0o044);
    await write('pane-mcp-two.json', '{}');
    const manager = new ConfigManager();
    await manager.initialize();
    expect(manager.getConfig().verbose).toBe(true);
    expect(await mode('pane-mcp-one.json')).toBe('44');
    expect(await mode('pane-mcp-two.json')).toBe('600');
  });
});
