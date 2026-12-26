import { EventEmitter } from 'events';
import type http from 'http';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { readBody, tabListener, type TabListener } from '../tabListener';
import { parseClaudeHookEvent } from './claudeHookEvent';
import { TabHookRefusals, type TabHookRefusal } from './hookRefusal';
import type { ClaudeSettings } from './claudeLaunchSettings';

/** Claude check-backs post here. */
export const ROUTE = '/check-back';
const TOKEN_HEADER = 'X-Pane-Hook-Token';
const MAX_BODY_BYTES = 256 * 1024;
const HOOK_TIMEOUT_SECONDS = 5;
/** Claude Code's own check-back tool (/loop's dynamic mode): `delaySeconds`, or `stop: true` to cancel. */
const CHECK_BACK_TOOL = 'ScheduleWakeup';

const wakeupInputSchema = boundary.object({
  delaySeconds: boundary.optional(boundary.number),
  reason: boundary.optional(boundary.string),
  stop: boundary.optional(boundary.boolean),
});

type CheckBackResponse = Record<string, never> | TabHookRefusal;

export interface ClaudeCheckBack {
  /** Epoch ms of the next check-back. */
  at: number;
  /** What Claude said it is waiting for, when it said. */
  reason?: string;
}

/**
 * Claude check-backs (docs/SESSIONS.md, "The clock"): when a Claude agent schedules its own
 * check-back (ScheduleWakeup), Pane records when, so the Session's row shows a clock until then. A
 * PostToolUse hook on that one tool, aimed at Pane's loopback listener, reports it; it is cleared when
 * the time passes, when Claude cancels it, or when the agent stops (SessionEnd, or its tab closes).
 * Always on: it reads, and never holds or answers, anything.
 */
export class ClaudeCheckBacks extends EventEmitter {
  private readonly byPanel = new Map<string, ClaudeCheckBack>();
  private readonly refusals = new TabHookRefusals('[Claude check-backs]');
  private detach: Array<() => void> = [];

  constructor(private readonly listener: TabListener = tabListener, private readonly now: () => number = Date.now) {
    super();
  }

  async start(): Promise<void> {
    await this.listener.start();
    this.detach = [
      this.listener.mount(ROUTE, (request, response) => this.serve(request, response)),
      this.listener.onForget(panelId => this.clear(panelId)),
    ];
  }

  stop(): void {
    for (const undo of this.detach) undo();
    this.detach = [];
  }

  /** The hooks for one Claude launch in `panelId`; undefined while the listener isn't up. */
  hookSettings(panelId: string): ClaudeSettings | undefined {
    const url = this.listener.origin;
    if (!url || this.detach.length === 0) return undefined;
    const token = this.listener.mint(panelId, 'claude-check-back');
    if (!token) return undefined;
    const hook = { type: 'http', url: `${url}${ROUTE}`, timeout: HOOK_TIMEOUT_SECONDS, headers: { [TOKEN_HEADER]: token } };
    return { hooks: { PostToolUse: [{ matcher: CHECK_BACK_TOOL, hooks: [hook] }], SessionEnd: [{ hooks: [hook] }] } };
  }

  /** Whether this panel still has a live check-back token. */
  hasToken(panelId: string): boolean {
    return this.listener.hasToken(panelId, 'claude-check-back');
  }

  /** Ends the tab's check-back token and forgets what it scheduled. */
  forgetPanel(panelId: string): void {
    this.listener.revoke(panelId, 'claude-check-back');
    this.clear(panelId);
  }

  /** The tab's next check-back, while it is still ahead. */
  of(panelId: string): ClaudeCheckBack | undefined {
    const checkBack = this.byPanel.get(panelId);
    if (!checkBack) return undefined;
    if (checkBack.at > this.now()) return checkBack;
    // It ran: Claude woke on its own.
    this.byPanel.delete(panelId);
    return undefined;
  }

  /** Records what one hook event says; exposed for tests. */
  record(panelId: string, event: { hook_event_name: string; tool_name?: string; tool_input?: unknown }): void {
    if (event.hook_event_name === 'SessionEnd') return this.clear(panelId);
    if (event.hook_event_name !== 'PostToolUse' || event.tool_name !== CHECK_BACK_TOOL) return;
    const input = decodeOptionalBoundary(event.tool_input, wakeupInputSchema);
    if (!input) return;
    if (input.stop === true || input.delaySeconds === undefined || !(input.delaySeconds > 0)) return this.clear(panelId);
    const reason = input.reason?.trim();
    this.byPanel.set(panelId, { at: this.now() + Math.round(input.delaySeconds * 1000), ...(reason && { reason }) });
    this.emit('changed', panelId);
  }

  private clear(panelId: string): void {
    if (this.byPanel.delete(panelId)) this.emit('changed', panelId);
  }

  private async serve(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const reply = (status: number, body: CheckBackResponse = {}) => {
      if (response.writableEnded || response.destroyed) return;
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (request.method !== 'POST') return reply(404);
    const tokenHeader = request.headers[TOKEN_HEADER.toLowerCase()];
    const authorization = this.listener.authenticate(tokenHeader === undefined ? undefined : String(tokenHeader), 'claude-check-back');
    if (!('panelId' in authorization)) return reply(403, this.refusals.refuse(request, ROUTE, tokenHeader, authorization, 'claude-check-back'));
    const event = parseClaudeHookEvent(await readBody(request, MAX_BODY_BYTES).then(body => body.toString('utf8'), () => ''));
    if (event) this.record(authorization.panelId, event);
    reply(200);
  }
}

export const claudeCheckBacks = new ClaudeCheckBacks();
