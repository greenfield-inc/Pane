import type { TestContext } from 'node:test';
import type { Socket } from 'node:net';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { test } = require('node:test');
const { boundary } = require('../dist/boundaryDecoder');
const { getPaneDaemonEndpoint, invokeDaemon } = require('../dist/daemonClient');

const posixOnly = { skip: process.platform === 'win32' && 'Windows uses a named pipe' };

test('connects to its own user\'s socket folder, and sends nothing to another user\'s', posixOnly, async (t: TestContext) => {
  const paneDir = path.join(__dirname, `socket-owner-${process.pid}`);
  const received: string[] = [];
  const listen = async () => {
    const { path: socketPath } = getPaneDaemonEndpoint(paneDir);
    fs.mkdirSync(path.dirname(socketPath), { mode: 0o700 });
    const server = net.createServer((socket: Socket) => {
      socket.on('data', (chunk) => {
        received.push(String(chunk));
        socket.write(`${JSON.stringify({ type: 'response', id: 1, ok: true, result: 'answered' })}\n`);
      });
    });
    await new Promise((resolve) => server.listen(socketPath, resolve));
    t.after(() => {
      server.close();
      fs.rmSync(path.dirname(socketPath), { recursive: true, force: true });
    });
  };
  const ask = () => invokeDaemon('runpane:doctor', [], boundary.string, { paneDir, timeoutMs: 5_000 });

  await listen();
  assert.equal(await ask(), 'answered');
  received.length = 0;

  // As another user, this user's folder is the foreign one.
  const uid = process.getuid!() + 1;
  t.mock.method(process, 'getuid', () => uid);
  await listen();
  await assert.rejects(ask(), { code: 'ERR_RUNPANE_DAEMON_FOREIGN_SOCKET', message: /belongs to another user.*Nothing was sent/ });
  assert.deepEqual(received, []);
});
