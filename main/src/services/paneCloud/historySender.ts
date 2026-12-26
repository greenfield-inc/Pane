import { spawn, type ChildProcess } from 'child_process';
import { decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import type { AgentFarmProcess } from '../agentFarm/bundledAgentFarm';
import { sentSchema, type Sent } from './cloudSessions';

const FIRST_RETRY_MS = 2_000;
const LONGEST_RETRY_MS = 60_000;
/** Running this long, it wasn't failing at its start. */
const HEALTHY_MS = 60_000;

/**
 * The one `agent-farm history send --follow` of this Pane. It ends when its input closes, so holding
 * that open ties it to Pane, a crash included. One that ends by itself is started again.
 */
export class HistorySender {
  private child: ChildProcess | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private wait = FIRST_RETRY_MS;
  private wanted = false;

  constructor(
    private readonly command: () => AgentFarmProcess | undefined,
    private readonly tell: (sent: Sent) => void,
    /** It ended by itself; undefined once it runs again. */
    private readonly trouble: (reason: string | undefined) => void,
  ) {}

  start(): void {
    this.wanted = true;
    if (this.child || this.retry) return;
    const command = this.command();
    if (!command) return;
    const started = Date.now();
    const child = spawn(command.executable, command.args, { env: command.env, cwd: command.cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child = child;
    let rest = '';
    let problem = '';
    child.stdout?.setEncoding('utf8').on('data', (text: string) => {
      const lines = (rest + text).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) this.read(child, line);
    });
    child.stderr?.setEncoding('utf8').on('data', (text: string) => { problem = (problem + text).slice(-500); });
    // Writing to a sender that just ended is not Pane's error.
    child.stdin?.on('error', () => undefined);
    const ended = (reason: string) => {
      if (this.child !== child) return;
      this.child = undefined;
      if (!this.wanted) return;
      if (Date.now() - started > HEALTHY_MS) this.wait = FIRST_RETRY_MS;
      console.warn(`[Pane Cloud] Agent Farm's sender ended (${reason}); starting it again in ${this.wait / 1000} s.`);
      this.trouble('Agent Farm’s sender stopped. Pane is starting it again');
      this.retry = setTimeout(() => { this.retry = undefined; if (this.wanted) this.start(); }, this.wait);
      this.wait = Math.min(LONGEST_RETRY_MS, this.wait * 2);
    };
    child.once('error', error => ended(error.message));
    child.once('exit', (code, signal) => ended(problem.trim().split('\n').at(-1) || `exit ${code ?? signal}`));
    child.once('spawn', () => this.trouble(undefined));
  }

  /** At once: what it was sending is cut off. */
  stop(): void {
    this.wanted = false;
    clearTimeout(this.retry);
    this.retry = undefined;
    this.wait = FIRST_RETRY_MS;
    const child = this.child;
    this.child = undefined;
    child?.stdin?.end();
    child?.kill();
  }

  private read(child: ChildProcess, line: string): void {
    if (child !== this.child) return;
    let value: unknown;
    try { value = JSON.parse(line); } catch { return; }
    const sent = decodeOptionalBoundary(value, sentSchema);
    if (sent) this.tell(sent);
  }
}
