import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_PERMISSION_IPC_MESSAGE_BYTES, getPermissionIpcEndpoint, PermissionIpcServer } from './permissionIpcServer';
import { PermissionManager } from './permissionManager';

const tempDirs: string[] = [];

const unixTmpBase = () => (process.platform === 'win32' ? os.tmpdir() : '/tmp');

describe('PermissionIpcServer', () => {
  let server: PermissionIpcServer | null = null;

  afterEach(async () => {
    vi.restoreAllMocks();
    await server?.stop();
    server = null;
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('uses a Windows named pipe instead of a filesystem socket path', () => {
    expect(getPermissionIpcEndpoint('win32', 42, 'C:\\Users\\test\\.pane\\sockets'))
      .toBe('\\\\.\\pipe\\pane-permissions-42');
  });

  it('uses a socket file on Unix platforms', () => {
    expect(getPermissionIpcEndpoint('linux', 42, '/tmp/pane-sockets'))
      .toBe('/tmp/pane-sockets/pane-permissions-42.sock');
  });

  it('starts and stops the platform endpoint with private permissions on Unix', async () => {
    const dir = fs.mkdtempSync(path.join(unixTmpBase(), 'pane-perm-'));
    tempDirs.push(dir);
    const socketDir = path.join(dir, 's');
    server = new PermissionIpcServer(socketDir);

    await server.start();

    if (process.platform === 'win32') {
      expect(server.getSocketPath()).toMatch(/^\\\\\.\\pipe\\pane-permissions-\d+$/);
    } else {
      expect(server.getSocketPath()).toMatch(/pane-permissions-\d+\.sock$/);
      expect(fs.lstatSync(socketDir).mode & 0o777).toBe(0o700);
      expect(fs.lstatSync(server.getSocketPath()).mode & 0o777).toBe(0o600);
    }
  });

  it.skipIf(process.platform === 'win32')('refuses a symlinked socket directory', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-perm-sym-'));
    tempDirs.push(dir);
    const target = path.join(dir, 'target');
    fs.mkdirSync(target, { mode: 0o700 });
    const symlinkDir = path.join(dir, 'link');
    fs.symlinkSync(target, symlinkDir);

    expect(() => new PermissionIpcServer(symlinkDir)).toThrow(/unsafe permission IPC socket directory/i);
  });

  it('frames newline-delimited requests, validates schema, and closes clients exceeding the payload cap', async () => {
    const dir = fs.mkdtempSync(path.join(unixTmpBase(), 'pane-perm-'));
    tempDirs.push(dir);
    const socketDir = path.join(dir, 's');
    server = new PermissionIpcServer(socketDir);
    await server.start();

    const requestPermission = vi.spyOn(PermissionManager.getInstance(), 'requestPermission').mockResolvedValue({
      behavior: 'allow',
    });

    // Split a single newline-delimited JSON frame across two chunks + send an invalid schema frame first.
    const response = await new Promise<string>((resolve, reject) => {
      const client = net.createConnection(server!.getSocketPath());
      let received = '';
      client.on('data', (chunk) => {
        received += chunk.toString('utf8');
        if (received.includes('\n')) {
          client.end();
          resolve(received.trim());
        }
      });
      client.on('error', reject);
      client.on('connect', () => {
        // Invalid schema (missing sessionId / non-object input) must be ignored without invoking PermissionManager.
        client.write(`${JSON.stringify({ type: 'permission-request', requestId: 'bad', input: 'not-object' })}\n`);
        const valid = `${JSON.stringify({
          type: 'permission-request',
          requestId: 'req-1',
          sessionId: 'sess-1',
          toolName: 'Bash',
          input: { command: 'ls' },
        })}\n`;
        client.write(valid.slice(0, 25));
        setTimeout(() => client.write(valid.slice(25)), 10);
      });
    });

    expect(JSON.parse(response)).toEqual({
      type: 'permission-response',
      requestId: 'req-1',
      response: { behavior: 'allow' },
    });
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(requestPermission).toHaveBeenCalledWith('sess-1', 'Bash', { command: 'ls' });

    // Oversized payload without newline must close the connection cleanly.
    const closed = await new Promise<boolean>((resolve) => {
      const client = net.createConnection(server!.getSocketPath());
      client.on('close', () => resolve(true));
      client.on('error', () => undefined);
      client.on('connect', () => {
        client.write('a'.repeat(MAX_PERMISSION_IPC_MESSAGE_BYTES + 128));
      });
    });
    expect(closed).toBe(true);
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
