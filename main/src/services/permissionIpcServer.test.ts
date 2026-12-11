import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAppSubdirectory } from '../utils/appDirectory';
import { getPermissionIpcEndpoint, PermissionIpcServer } from './permissionIpcServer';
import { PermissionManager } from './permissionManager';

describe('PermissionIpcServer', () => {
  let server: PermissionIpcServer | null = null;
  const scratch: string[] = [];

  afterEach(async () => {
    await server?.stop();
    server = null;
    vi.unstubAllEnvs();
    for (const directory of scratch.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
  });

  it('uses a Windows named pipe instead of a filesystem socket path', () => {
    expect(getPermissionIpcEndpoint('win32', 42, 'C:\\Users\\test\\.pane\\sockets'))
      .toBe('\\\\.\\pipe\\pane-permissions-42');
  });

  it('uses a socket file on Unix platforms', () => {
    expect(getPermissionIpcEndpoint('linux', 42, '/tmp/pane-sockets'))
      .toBe('/tmp/pane-sockets/pane-permissions-42.sock');
  });

  it('starts and stops the platform endpoint', async () => {
    server = new PermissionIpcServer();

    await server.start();

    if (process.platform === 'win32') {
      expect(server.getSocketPath()).toMatch(/^\\\\\.\\pipe\\pane-permissions-\d+$/);
    } else {
      expect(server.getSocketPath()).toMatch(/pane-permissions-\d+\.sock$/);
    }
  });

  it.skipIf(process.platform === 'win32')('is private to its owner, even over the folder and socket an earlier run left', async () => {
    const directory = getAppSubdirectory('sockets');
    fs.mkdirSync(directory, { recursive: true });
    fs.chmodSync(directory, 0o755);
    const socketPath = getPermissionIpcEndpoint(process.platform, process.pid, directory);
    // Closing a listener removes its file, so move the file aside to leave a dead socket, as a crash does.
    const earlier = net.createServer();
    await new Promise<void>((resolve) => earlier.listen(socketPath, resolve));
    fs.renameSync(socketPath, path.join(directory, 'aside'));
    await new Promise((resolve) => earlier.close(resolve));
    fs.renameSync(path.join(directory, 'aside'), socketPath);

    server = new PermissionIpcServer();
    await server.start();

    expect(server.getSocketPath()).toBe(socketPath);
    expect(fs.statSync(directory).mode & 0o777).toBe(0o700);
    expect(fs.statSync(socketPath).mode & 0o777).toBe(0o600);
  });

  it.skipIf(process.platform === 'win32')('falls back to a private temp folder when the data folder cannot hold the socket', async () => {
    const paneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-ipc-'));
    scratch.push(paneDir);
    vi.stubEnv('PANE_DIR', paneDir);
    fs.writeFileSync(path.join(paneDir, 'sockets'), 'not a folder');

    server = new PermissionIpcServer();
    await server.start();

    const directory = path.dirname(server.getSocketPath());
    expect(directory).not.toBe(os.tmpdir());
    scratch.push(directory);
    expect(fs.statSync(directory).mode & 0o777).toBe(0o700);
    expect(fs.statSync(server.getSocketPath()).mode & 0o777).toBe(0o600);
  });

  it('answers a permission request', async () => {
    server = new PermissionIpcServer();
    await server.start();
    const client = net.createConnection(server.getSocketPath());
    const reply = new Promise<string>((resolve, reject) => {
      client.once('data', (data) => resolve(data.toString()));
      client.once('error', reject);
    });
    client.write(JSON.stringify({
      type: 'permission-request', requestId: 'r1', sessionId: 's1', toolName: 'Bash', input: { command: 'ls' },
    }));

    const manager = PermissionManager.getInstance();
    await vi.waitFor(() => expect(manager.getPendingRequests()).toHaveLength(1));
    manager.respondToRequest(manager.getPendingRequests()[0].id, { behavior: 'allow' });

    expect(JSON.parse(await reply)).toEqual({ type: 'permission-response', requestId: 'r1', response: { behavior: 'allow' } });
    client.destroy();
  });

  it('stops promptly even when a connected client never closes its half', async () => {
    server = new PermissionIpcServer();
    await server.start();
    const client = net.createConnection(server.getSocketPath());
    await new Promise<void>((resolve, reject) => {
      client.once('connect', () => resolve());
      client.once('error', reject);
    });
    client.on('error', () => undefined);

    const started = Date.now();
    await server.stop();
    server = null;
    expect(Date.now() - started).toBeLessThan(1_000);
    client.destroy();
  });
});
