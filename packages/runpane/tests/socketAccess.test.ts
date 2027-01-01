import type { TestContext } from 'node:test';

const assert = require('node:assert/strict');
const net = require('node:net');
const { test } = require('node:test');
const { parseRunpaneArgs } = require('../dist/commands');
const { runNotify } = require('../dist/notify');
const { runDoctor } = require('../dist/doctor');
const releases = require('../dist/releases');

const args = ['notify', '--ui', 'info', '--title', 'Build finished', '--json', '--pane-dir', __dirname];

for (const code of ['EPERM', 'EACCES', 'ENOENT', 'ECONNREFUSED']) {
  test(`notify and doctor explain a failed connection (${code})`, async (t: TestContext) => {
    let path: string;
    t.mock.method(net, 'createConnection', (endpoint: string) => {
      path = endpoint;
      const socket = new net.Socket();
      process.nextTick(() => socket.destroy(Object.assign(new Error(code), { code })));
      return socket;
    });
    const log = t.mock.method(console, 'log', () => {});
    assert.equal(await runNotify(parseRunpaneArgs(args), {}), 0);
    const { unavailable, next } = JSON.parse(log.mock.calls[0].arguments[0]);
    if (code === 'ENOENT' || code === 'ECONNREFUSED') {
      assert.equal(unavailable, 'Pane is not running.');
      return;
    }
    assert.match(unavailable, /blocked.*sandbox/);
    assert.ok(unavailable.includes(code));
    assert.ok(unavailable.includes(path!));
    if (process.platform === 'win32') {
      assert.match(unavailable, /named pipe/);
      assert.match(next, /Windows account/);
      assert.doesNotMatch(next, /allowUnixSockets/);
    } else {
      assert.match(next, /sandbox\.network\.allowUnixSockets/);
    }
    assert.match(next, /terminals outside the sandbox/);
    await assert.rejects(runNotify(parseRunpaneArgs([...args, '--check']), {}), { code, message: unavailable, next });

    t.mock.method(releases, 'resolveRelease', async () => { throw new Error('offline'); });
    await runDoctor(parseRunpaneArgs(['doctor', '--json', '--pane-dir', __dirname]));
    const { daemon } = JSON.parse(log.mock.calls[1].arguments[0]);
    assert.equal(daemon.error, unavailable);
    assert.equal(daemon.nextCommand, next);
  });
}
