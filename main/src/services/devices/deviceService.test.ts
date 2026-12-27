import { spawn } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { boundary, decodeBoundary } from '../../../../shared/validation/boundaryDecoder';
import { DeviceService, type DeviceChange } from './deviceService';

// Stand-ins installed where Pane looks for its helpers: a hub that serves one Pane iPhone on
// loopback, booting and shutting it down as asked (kept in a file beside it, so the simulator
// outlives the hub as a real one does), and an agent-device that answers every command.
const hub = (booted: boolean, stuck = false) => `
const fs = require('fs');
const http = require('http');
const file = require('path').join(__dirname, 'booted.json');
const bootFile = require('path').join(__dirname, 'boot.json');
const bootNumber = (add) => { const next = (fs.existsSync(bootFile) ? Number(fs.readFileSync(bootFile, 'utf8')) : 0) + add; fs.writeFileSync(bootFile, String(next)); return next; };
if (!fs.existsSync(file)) fs.writeFileSync(file, '${booted}');
const server = http.createServer((request, response) => {
  response.setHeader('content-type', 'application/json');
  // Each boot is a new boot: tests read its number as the device's boot identity.
  if (request.url === '/api/devices/boot') { fs.writeFileSync(file, 'true'); bootNumber(1); }
  if (request.url === '/api/devices/shutdown' && !${stuck}) fs.writeFileSync(file, 'false');
  const booted = JSON.parse(fs.readFileSync(file, 'utf8'));
  response.end(request.url === '/api/devices'
    ? JSON.stringify({ simulators: [{ id: 'D1', name: 'Pane iPhone', version: 'iOS 27.0', booted }], emulators: [] })
    : JSON.stringify({ ok: true }));
});
server.listen(0, '127.0.0.1', () => console.log('Local: http://localhost:' + server.address().port + '/?token=test'));
process.on('SIGTERM', () => process.exit(0));
`;
const AGENT_DEVICE = 'console.log("{}");';

// A hub as the real one (expo-device-hub 0.22.1) is for one device it can make: create boots it too, it is
// listed only once it exists, and an emulator has a serial only while it runs.
const makingHub = (platform: 'ios' | 'android', exists: boolean, bootFails = false) => `
const fs = require('fs');
const http = require('http');
const path = require('path');
const made = path.join(__dirname, 'made.json');
const file = path.join(__dirname, 'booted.json');
const bootFile = path.join(__dirname, 'boot.json');
const read = (from, otherwise) => fs.existsSync(from) ? JSON.parse(fs.readFileSync(from, 'utf8')) : otherwise;
const boot = () => { fs.writeFileSync(file, 'true'); fs.writeFileSync(bootFile, String(read(bootFile, 0) + 1)); };
const runtime = (label, model) => ({ runtimes: [{ value: label, label, models: [{ value: model, label: model }] }] });
const answer = (url) => {
  if (url === '/api/new-device-options') return { ios: runtime('iOS 27.0', 'iPhone 17 Pro'), android: runtime('API 37', 'Pixel 10') };
  if (url === '/api/devices/create') { fs.writeFileSync(made, 'true'); boot(); return { ok: true, id: ${JSON.stringify(platform)} === 'ios' ? 'D1' : 'emulator-5554' }; }
  if (url === '/api/devices/boot') { boot(); if (${bootFails}) return { ok: false, error: 'the emulator is already running' }; }
  if (url === '/api/devices/shutdown') fs.writeFileSync(file, 'false');
  if (url !== '/api/devices') return { ok: true };
  const booted = read(file, false);
  if (!read(made, ${exists})) return { simulators: [], emulators: [] };
  return ${JSON.stringify(platform)} === 'ios'
    ? { simulators: [{ id: 'D1', name: 'Pane iPhone', version: 'iOS 27.0', booted }], emulators: [] }
    : { simulators: [], emulators: [booted ? { id: 'emulator-5554', name: 'Pane_Android', booted, serial: 'emulator-5554' } : { id: 'Pane_Android', name: 'Pane_Android', booted }] };
};
const server = http.createServer((request, response) => {
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(answer(request.url)));
});
server.listen(0, '127.0.0.1', () => console.log('Local: http://localhost:' + server.address().port + '/?token=test'));
process.on('SIGTERM', () => process.exit(0));
`;

const services: DeviceService[] = [];
afterEach(async () => { for (const service of services.splice(0)) await service.dispose(); });

function setup(options: { booted?: boolean; root?: string; stuck?: boolean; /** One device the hub makes, or made earlier. */ makes?: { platform: 'ios' | 'android'; exists: boolean; /** The person's own boot of it wins. */ bootFails?: boolean } } = {}) {
  const root = options.root ?? mkdtempSync(path.join(os.tmpdir(), 'pane-device-service-'));
  const helpers = path.join(root, 'helpers', 'agent-device-0.21.36_hub-0.22.1');
  if (!options.root) {
    mkdirSync(helpers, { recursive: true });
    writeFileSync(path.join(helpers, 'hub.js'), options.makes ? makingHub(options.makes.platform, options.makes.exists, options.makes.bootFails) : hub(options.booted ?? true, options.stuck));
    writeFileSync(path.join(helpers, 'agent-device.js'), AGENT_DEVICE);
    writeFileSync(path.join(helpers, 'installed.json'), JSON.stringify({ hub: path.join(helpers, 'hub.js'), agentDevice: path.join(helpers, 'agent-device.js') }));
    const usage = { createdAt: 0, lastUsedAt: 0, users: [] };
    const made = options.makes?.platform === 'android'
      ? { Pane_Android: { platform: 'android', name: 'Pane_Android', model: 'Pixel 10', ...usage } }
      : { D1: { platform: 'ios', name: 'Pane iPhone', model: 'iPhone 17 Pro', ...usage } };
    writeFileSync(path.join(root, 'state.json'), JSON.stringify({ made: options.makes?.exists === false ? {} : made }));
  }
  const clock = { now: 0 };
  const changes: DeviceChange[] = [];
  const service = new DeviceService({
    root,
    machineName: () => 'Test Mac',
    findExecutable: () => null,
    node: { executable: process.execPath, env: {} },
    now: () => clock.now,
    probeEnvironment: () => ({
      platform: 'darwin',
      env: {},
      home: root,
      findExecutable: (name) => (name === 'xcrun' ? '/usr/bin/false' : null),
      // The Android SDK is there only for the emulator tests.
      exists: () => options.makes?.platform === 'android',
      run: async () => JSON.stringify({ runtimes: [{ platform: 'iOS', isAvailable: true }] }),
    }),
    maxBooted: () => 1,
    paneName: (paneId) => paneId,
    onChange: (change) => changes.push(change),
    // The stand-in hub's boot number, while the device runs.
    bootIdentity: async (device) => {
      // adb knows an emulator by its serial only, never by its AVD name.
      if (device.platform === 'android' && !device.serial) return undefined;
      if (!existsSync(path.join(helpers, 'booted.json')) || readFileSync(path.join(helpers, 'booted.json'), 'utf8') !== 'true') return undefined;
      return existsSync(path.join(helpers, 'boot.json')) ? `boot-${readFileSync(path.join(helpers, 'boot.json'), 'utf8')}` : 'boot-before-tests';
    },
  });
  services.push(service);
  /** Why each shutdown and release happened, in order. */
  const stops = () => changes.flatMap(change => change.kind === 'shutdown' ? [`shutdown by ${change.by}`] : change.kind === 'released' ? [`released ${change.reason}${change.by ? ` by ${change.by}` : ''}`] : []);
  /** Someone outside Pane shuts the device down and boots it again (Simulator, a script, another Pane). */
  const rebootOutsidePane = () => {
    writeFileSync(path.join(helpers, 'booted.json'), 'true');
    const next = existsSync(path.join(helpers, 'boot.json')) ? Number(readFileSync(path.join(helpers, 'boot.json'), 'utf8')) + 1 : 1;
    writeFileSync(path.join(helpers, 'boot.json'), String(next));
  };
  return { service, clock, root, stops, rebootOutsidePane };
}

const paneA = { paneId: 'pane-a', paneName: 'pane-a' };
const paneB = { paneId: 'pane-b', paneName: 'pane-b' };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('a device another Pane holds', () => {
  it('keeps the second Pane waiting until 60 seconds pass, then names the holder', async () => {
    const { service, clock } = setup();
    await service.open(paneA, { platform: 'ios' });
    let failure: unknown;
    const waiting = service.open(paneB, { platform: 'ios' }).catch((cause: unknown) => { failure = cause; });
    await pause(500);
    clock.now = 59_000;
    await pause(2_500);
    expect(failure).toBeUndefined();
    clock.now = 61_000;
    await waiting;
    expect(failure).toMatchObject({ code: 'ERR_DEVICE_BUSY', holder: 'pane-a' });
  }, 20_000);

  it('goes to the waiting Pane once the holder closes it', async () => {
    const { service } = setup();
    await service.open(paneA, { platform: 'ios' });
    const waiting = service.open(paneB, { platform: 'ios' });
    await pause(500);
    await service.close(paneA);
    await expect(waiting).resolves.toMatchObject({ device: { id: 'D1' } });
    expect(service.lifecycle.holderOf('D1')).toBe('pane-b');
  }, 20_000);
});

describe('why a device stopped', () => {
  it('says the person shut it down from the tab', async () => {
    const { service, stops } = setup({ booted: false });
    await service.open(paneA, { platform: 'ios' });
    await service.shutdownDevice('D1');
    expect(stops()).toEqual(['released closed by person', 'shutdown by person']);
  }, 20_000);

  it('says an agent\'s device_close let it go, and leaves it running for the next open', async () => {
    const { service, stops } = setup({ booted: false });
    await service.open(paneA, { platform: 'ios' });
    await service.close(paneA);
    expect(stops()).toEqual(['released closed by agent']);
    expect(await service.isBooted('D1')).toBe(true);
  }, 20_000);

  it('says the idle timer shut down a device Pane booted, after 10 minutes unwatched', async () => {
    const { service, clock, stops } = setup({ booted: false });
    await service.open(paneA, { platform: 'ios' });
    clock.now = 11 * 60_000;
    await service.sweep();
    expect(stops()).toEqual(['released idle', 'shutdown by idle']);
  }, 20_000);

  it.each(['ios', 'android'] as const)('shuts down a device Pane made for this open once it idles: the hub boots what it makes (%s, #1885)', async (platform) => {
    const { service, clock, stops } = setup({ makes: { platform, exists: false } });
    const { device } = await service.open(paneA, { platform });
    await service.close(paneA);
    expect(await service.isBooted(device.id)).toBe(true);
    clock.now = 11 * 60_000;
    await service.sweep();
    expect(stops()).toEqual(['released closed by agent', 'shutdown by idle']);
    expect(await service.isBooted(device.id)).not.toBe(true);
  }, 20_000);

  it('shuts down an emulator Pane booted, whose serial is known only once it runs (#1885)', async () => {
    const { service, clock, stops } = setup({ makes: { platform: 'android', exists: true } });
    await service.open(paneA, { platform: 'android' });
    await service.close(paneA);
    clock.now = 11 * 60_000;
    await service.sweep();
    expect(stops()).toEqual(['released closed by agent', 'shutdown by idle']);
  }, 20_000);

  // Not for a simulator: the real hub answers ok when it is already booted, so Pane cannot tell.
  it('never shuts down an emulator that someone booted while Pane tried to', async () => {
    const { service, clock, stops } = setup({ makes: { platform: 'android', exists: true, bootFails: true } });
    await service.open(paneA, { platform: 'android' });
    await service.close(paneA);
    clock.now = 11 * 60_000;
    await service.sweep();
    expect(stops()).toEqual(['released closed by agent']);
  }, 20_000);

  it('never shuts down a device the person booted, idle or on quit', async () => {
    const { service, clock, stops } = setup({ booted: true });
    await service.open(paneA, { platform: 'ios' });
    clock.now = 60 * 60_000;
    await service.sweep();
    await service.dispose();
    expect(stops()).toEqual(['released idle']);
  }, 20_000);
});

describe('devices Pane booted, when Pane stops', () => {
  it('shuts them down when Pane quits', async () => {
    const { service, stops } = setup({ booted: false });
    await service.open(paneA, { platform: 'ios' });
    await service.dispose();
    expect(stops()).toEqual(['shutdown by quit']);
  }, 20_000);

  it('shuts down at the next start what a crash left running', async () => {
    const first = setup({ booted: false });
    await first.service.open(paneA, { platform: 'ios' });
    // A crash: no dispose. The next run reads what Pane booted from its state file.
    const next = setup({ root: first.root });
    expect(await next.service.shutDownLeftovers()).toEqual(['D1']);
    expect(next.stops()).toEqual(['shutdown by quit']);
    expect(await next.service.shutDownLeftovers()).toEqual([]);
  }, 20_000);

  it('stops the device hub a crashed run left running', async () => {
    const first = setup({ booted: false });
    await first.service.open(paneA, { platform: 'ios' });
    const { pid } = decodeBoundary(JSON.parse(readFileSync(path.join(first.root, 'hub.json'), 'utf8')), boundary.object({ pid: boundary.number }));
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    expect(alive()).toBe(true);
    const next = setup({ root: first.root });
    await next.service.shutDownLeftovers();
    await expect.poll(alive, { timeout: 5_000 }).toBe(false);
  }, 20_000);

  it('on quit leaves a program alone that now has the process number in agent-device\'s old record, and has agent-device stop its own', async () => {
    const { service, root } = setup();
    const script = path.join(root, 'helpers', 'agent-device-0.21.36_hub-0.22.1', 'agent-device.js');
    writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(path.join(root, 'asked.json'))}, JSON.stringify(process.argv.slice(2)));`);
    const stateDir = path.join(root, 'agent-device');
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1_000)'], { stdio: 'ignore' });
    const exited = new Promise((resolve) => other.once('exit', () => resolve('stopped')));
    try {
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(path.join(stateDir, 'daemon.json'), JSON.stringify({ pid: other.pid }));
      await service.dispose();
      expect(await Promise.race([exited, pause(1_000).then(() => 'running')])).toBe('running');
      expect(JSON.parse(readFileSync(path.join(root, 'asked.json'), 'utf8'))).toEqual(['daemon', 'stop', '--state-dir', stateDir]);
    } finally {
      other.kill('SIGKILL');
    }
  }, 20_000);

  it('leaves running a leftover that an agent in this run has opened again', async () => {
    const first = setup({ booted: false });
    await first.service.open(paneA, { platform: 'ios' });
    const next = setup({ root: first.root });
    await next.service.open(paneA, { platform: 'ios' });
    expect(await next.service.shutDownLeftovers()).toEqual([]);
    expect(await next.service.isBooted('D1')).toBe(true);
    // It is still Pane's to shut down: quitting does.
    await next.service.dispose();
    expect(next.stops()).toEqual(['shutdown by quit']);
  }, 20_000);

  it('leaves running a Pane-made device an earlier version left, whose boot Pane never recorded', async () => {
    const { service, stops } = setup({ booted: true });
    expect(await service.shutDownLeftovers()).toEqual([]);
    expect(stops()).toEqual([]);
  }, 20_000);

  it('never shuts down a device Pane booted once that someone else has booted again since', async () => {
    const { service, rebootOutsidePane, stops } = setup({ booted: false });
    await service.open(paneA, { platform: 'ios' });
    await service.close(paneA);
    // The perf job reboots it for its own run; Pane's quit must leave it running.
    rebootOutsidePane();
    await service.dispose();
    expect(stops()).toEqual(['released closed by agent']);
  }, 20_000);

  it('leaves a crashed run\'s device running when it was booted again before the next start', async () => {
    const first = setup({ booted: false });
    await first.service.open(paneA, { platform: 'ios' });
    first.rebootOutsidePane();
    const next = setup({ root: first.root });
    expect(await next.service.shutDownLeftovers()).toEqual([]);
    expect(next.stops()).toEqual([]);
  }, 20_000);

  it('keeps a device that would not shut down on its list, so the next start tries again', async () => {
    const { service, clock, stops } = setup({ booted: false, stuck: true });
    await service.open(paneA, { platform: 'ios' });
    const shuttingDown = service.shutdownDevice('D1');
    await pause(1_500);
    clock.now += 61_000;
    await expect(shuttingDown).rejects.toMatchObject({ code: 'ERR_DEVICE_SHUTDOWN_TIMEOUT' });
    expect(stops()).not.toContain('shutdown by person');
    expect(service.lifecycle.booted()).toEqual(['D1']);
    // Quitting tries once more; the stuck device times out again, against the same clock.
    const quitting = service.dispose();
    await pause(1_500);
    clock.now += 61_000;
    await quitting;
  }, 20_000);

  it('shuts it down at once when its Pane is archived', async () => {
    const { service, stops } = setup({ booted: false });
    await service.open(paneA, { platform: 'ios' });
    await service.paneArchived('pane-a');
    expect(stops()).toEqual(['released archived', 'shutdown by archived']);
  }, 20_000);

  it('shuts it down at once when a linked computer quitting closes its Pane\'s device', async () => {
    const { service, stops } = setup({ booted: false });
    await service.open(paneA, { platform: 'ios' });
    await service.close(paneA, undefined, { shutdownBy: 'quit' });
    expect(stops()).toEqual(['released closed by agent', 'shutdown by quit']);
  }, 20_000);

  it('leaves a device the person booted running when their linked computer quits', async () => {
    const { service, stops } = setup({ booted: true });
    await service.open(paneA, { platform: 'ios' });
    expect(await service.close(paneA, undefined, { shutdownBy: 'quit' })).toMatchObject({ shutDown: [] });
    expect(stops()).toEqual(['released closed by agent']);
  }, 20_000);

  it('shuts down even a device the person booted when they press Shut down on a linked computer, and says so when asked', async () => {
    const { service, stops } = setup({ booted: true });
    await service.open(paneA, { platform: 'ios' });
    expect(await service.status('pane-a')).toEqual({ held: true, booted: true });
    expect(await service.close(paneA, undefined, { shutdownBy: 'person' })).toMatchObject({ closed: ['D1'], shutDown: ['D1'] });
    expect(stops()).toEqual(['released closed by person', 'shutdown by person']);
    expect(await service.status('pane-a')).toEqual({ held: false, booted: false, stoppedBy: 'person' });
  }, 20_000);

  it('tells a linked computer its device idled out here', async () => {
    const { service, clock } = setup({ booted: false });
    await service.open(paneA, { platform: 'ios' });
    clock.now = 11 * 60_000;
    await service.sweep();
    expect(await service.status('pane-a')).toEqual({ held: false, booted: false, stoppedBy: 'idle' });
  }, 20_000);
});
