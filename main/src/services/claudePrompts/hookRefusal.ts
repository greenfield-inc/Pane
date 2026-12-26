import type http from 'http';
import type { TabRequestError, TabTokenAuthorization, TabTokenKind } from '../tabListener';

type FailedTabTokenAuthorization = Exclude<TabTokenAuthorization, { panelId: string }>;

/** What a refused hook is told: what happened and the next step, never the token. */
export type TabHookRefusal = TabRequestError & { reason: string; actualKind?: string };

interface HookRefusalDiagnostic {
  route: string;
  reason: string;
  actualKind?: string;
  headerPresent: boolean;
  headerLength: number;
  hasActiveHookTokens: boolean;
  remoteAddress: string | undefined;
  suppressed: number;
}

/** One refusal of each route/reason pair is logged per minute, however noisy the tab is. */
const REFUSAL_LOG_INTERVAL_MS = 60_000;

/** Safe 403 diagnostics for Pane's loopback hook routes. */
export class TabHookRefusals {
  private readonly logs = new Map<string, { at: number; suppressed: number }>();

  constructor(private readonly label: string) {}

  /** A safe reason for both Claude and Pane's logs; the token itself never appears in either. */
  refuse(request: http.IncomingMessage, route: string, tokenHeader: string | string[] | undefined, authorization: FailedTabTokenAuthorization, kind: TabTokenKind): TabHookRefusal {
    const header = tokenHeader === undefined ? undefined : String(tokenHeader);
    const headerPresent = header !== undefined && header.trim().length > 0;
    const message = authorization.reason === 'missing-token'
      ? 'The request has no X-Pane-Hook-Token header.'
      : authorization.reason === 'wrong-token-kind'
        ? `The request used a ${authorization.actualKind ?? 'different-purpose'} token instead of a ${kind} token.`
        : "The request's token is unknown or no longer active on this Pane listener.";
    const next = authorization.reason === 'missing-token'
      ? "Check Claude Code's HTTP hook settings and proxy; the configured X-Pane-Hook-Token header must reach Pane."
      : authorization.reason === 'wrong-token-kind'
        ? "Check whether Claude Code or its proxy sent another hook's headers to this route; Pane keeps token purposes separate."
        : 'Restart this Claude tab in Pane so its hook settings and in-memory token are renewed.';
    const key = `${route}:${authorization.reason}`;
    const previous = this.logs.get(key);
    const now = Date.now();
    if (previous && now - previous.at < REFUSAL_LOG_INTERVAL_MS) previous.suppressed += 1;
    else {
      const diagnostic: HookRefusalDiagnostic = {
        route,
        reason: authorization.reason,
        headerPresent,
        headerLength: header?.length ?? 0,
        hasActiveHookTokens: authorization.hasActiveTokens,
        remoteAddress: request.socket.remoteAddress,
        suppressed: previous?.suppressed ?? 0,
      };
      if (authorization.actualKind) diagnostic.actualKind = authorization.actualKind;
      console.warn(`${this.label} Refused a hook request: ${JSON.stringify(diagnostic)}. ${message} Next: ${next}`);
      this.logs.set(key, { at: now, suppressed: 0 });
    }
    const refusal: TabHookRefusal = { code: 'CLAUDE_HOOK_TOKEN_REFUSED', reason: authorization.reason, message, next };
    if (authorization.actualKind) refusal.actualKind = authorization.actualKind;
    return refusal;
  }
}
