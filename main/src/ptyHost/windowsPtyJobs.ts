import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createWindowsJob } from '../utils/windowsJobObject';
import { platformPackageEntry } from './bundledConpty';

interface Agent {
  readonly innerPid: number;
  readonly outSocket: import('node:net').Socket;
  readonly _conoutSocketWorker: { dispose(): void };
  _completePtyConnection(): void;
  _$onProcessExit(code: number): void;
}

interface Terminal {
  readonly _agent: Agent;
  kill(signal?: string): void;
}

let installed = false;

/**
 * node-pty creates the shell asynchronously, inside _completePtyConnection.
 * Attach as soon as native connect returns, before queued writes can start
 * an agent. Its public kill waits for the first output, and its public exit
 * waits for output to drain, which a descendant can hold open indefinitely.
 */
export function installWindowsPtyJobs(): void {
  if (installed || process.platform !== 'win32') return;
  const load = createRequire(__filename);
  const lib = dirname(platformPackageEntry());
  // SAFETY: These are the Windows classes in the pinned @lydell/node-pty build.
  const agent = load(join(lib, 'windowsPtyAgent.js')).WindowsPtyAgent.prototype as Agent;
  // SAFETY: WindowsTerminal holds the agent for the lifetime of a single PTY.
  const terminal = load(join(lib, 'windowsTerminal.js')).WindowsTerminal.prototype as Terminal;
  const connect = agent._completePtyConnection;
  const exit = agent._$onProcessExit;
  const kill = terminal.kill;
  if (!connect || !exit || !kill) {
    console.warn('[Windows] Could not attach jobs to this version of node-pty');
    return;
  }
  installed = true;
  const jobs = new WeakMap<Agent, NonNullable<ReturnType<typeof createWindowsJob>>>();
  const stopping = new WeakSet<Agent>();

  agent._completePtyConnection = function () {
    const job = createWindowsJob();
    connect.call(this);
    if (!job) return;
    if (!job.assign(this.innerPid)) {
      job.close();
      return;
    }
    jobs.set(this, job);
    // The job takes the place of node-pty's console PID sweep. Its dedicated
    // output thread still needs disposal once the last bytes have drained.
    this.outSocket.once('close', () => this._conoutSocketWorker.dispose());
    if (stopping.has(this)) job.close();
  };
  agent._$onProcessExit = function (code) {
    const job = jobs.get(this);
    if (code === 0) job?.release();
    else job?.close();
    exit.call(this, code);
  };
  terminal.kill = function (signal) {
    const job = jobs.get(this._agent);
    if (job) job.close();
    else {
      if (!this._agent.innerPid) stopping.add(this._agent);
      kill.call(this, signal);
    }
  };
}
