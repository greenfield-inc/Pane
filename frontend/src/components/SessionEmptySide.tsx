import { useState, type ReactNode } from 'react';
import { agentLabel } from '../../../shared/agents';
import { openSessionApproval } from '../stores/approvalColumnStore';
import { cn } from '../utils/cn';
import { firstToOpen } from './approvals/approvalCard';
import { useSessionApprovals } from './approvals/useSessionApprovals';
import { useSessionTools, type SessionToolSpec } from './SessionAddToolMenu';
import { Button } from './ui/Button';

// Narrow, each tile is a row with its picture at the left; from 440 px they are two by two.
const TILE = 'relative flex min-w-0 overflow-hidden rounded-lg border bg-surface-primary text-left [@container(min-width:440px)]:flex-col';
const OPENS = 'needs-full-access cursor-pointer hover:border-border-hover hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus';

function Tile({ picture, title, waiting = false, children }: { picture: ReactNode; title: ReactNode; waiting?: boolean; children: ReactNode }) {
  return (
    <>
      <span aria-hidden="true" className={cn(
        'flex w-[104px] flex-shrink-0 items-center justify-center p-2 [@container(min-width:440px)]:h-28 [@container(min-width:440px)]:w-full',
        waiting ? 'bg-status-warning/15' : 'bg-bg-secondary',
      )}>
        <svg viewBox="0 0 148 88" className="max-h-full w-full max-w-[148px]">{picture}</svg>
      </span>
      <span className="flex min-w-0 flex-1 flex-col justify-center gap-1 px-3.5 py-3 [@container(min-width:440px)]:justify-start">
        <span className="flex items-center gap-2 text-sm font-medium text-text-primary">{title}</span>
        {children}
      </span>
    </>
  );
}

const Hint = ({ children }: { children: ReactNode }) => <span className="text-[13px] leading-snug text-text-secondary">{children}</span>;

const CARD = <rect x="0.5" y="0.5" width="147" height="87" rx="5" className="fill-surface-primary stroke-border-primary" />;

const BROWSER_PICTURE = (
  <>
    {CARD}
    {[9, 15, 21].map(x => <circle key={x} cx={x} cy="10" r="2" className="fill-surface-tertiary" />)}
    <rect x="32" y="6.5" width="106" height="7" rx="3.5" className="fill-surface-tertiary" />
    <rect x="9" y="23" width="60" height="41" rx="3" className="fill-interactive-surface" />
    <circle cx="24" cy="35" r="5" className="fill-interactive" opacity="0.6" />
    <path d="M9 61 L28 46 L38 54 L52 40 L69 56 V61 a3 3 0 0 1 -3 3 H12 a3 3 0 0 1 -3 -3 Z" className="fill-interactive" opacity="0.6" />
    <rect x="79" y="27" width="54" height="4" rx="2" className="fill-text-muted" />
    <rect x="79" y="37" width="46" height="3" rx="1.5" className="fill-surface-tertiary" />
    <rect x="79" y="45" width="50" height="3" rx="1.5" className="fill-surface-tertiary" />
    <rect x="79" y="57" width="25" height="7" rx="3.5" className="fill-interactive" />
    <rect x="9" y="74" width="116" height="3" rx="1.5" className="fill-surface-tertiary" />
  </>
);

const TERMINAL_PICTURE = (
  <>
    <rect x="0.5" y="0.5" width="147" height="87" rx="5" className="fill-[var(--color-terminal-bg)] stroke-border-primary" />
    <g className="fill-[var(--color-terminal-fg)] font-mono" fontSize="8.5">
      <text x="10" y="20"><tspan className="fill-[var(--color-terminal-green)]">$</tspan> pnpm dev</text>
      <text x="10" y="35" className="fill-[var(--color-terminal-bright-black)]">ready on <tspan className="fill-[var(--color-terminal-blue)]">localhost:3000</tspan></text>
      <text x="10" y="50" className="fill-[var(--color-terminal-bright-black)]">compiled in 212 ms</text>
      <text x="10" y="70" className="fill-[var(--color-terminal-green)]">$</text>
    </g>
    <rect x="20" y="62" width="5" height="10" className="fill-[var(--color-terminal-fg)]" />
  </>
);

const AGENT_PICTURE = (
  <>
    {CARD}
    <rect x="61" y="11" width="77" height="18" rx="7" className="fill-surface-tertiary" />
    <rect x="69" y="18" width="60" height="4" rx="2" className="fill-text-muted" />
    <rect x="12" y="40" width="100" height="3" rx="1.5" className="fill-surface-tertiary" />
    <rect x="12" y="48" width="86" height="3" rx="1.5" className="fill-surface-tertiary" />
    <rect x="12" y="56" width="68" height="3" rx="1.5" className="fill-surface-tertiary" />
    <rect x="10.5" y="67.5" width="127" height="13" rx="6.5" className="fill-surface-primary stroke-border-hover" />
    <circle cx="129" cy="74" r="4" className="fill-interactive" />
  </>
);

const APPROVAL_PICTURE = (
  <>
    {CARD}
    <circle cx="13" cy="13" r="3.5" className="fill-status-warning" />
    <rect x="22" y="11" width="90" height="4" rx="2" className="fill-text-muted" />
    <rect x="9.5" y="23.5" width="129" height="16" rx="4" className="fill-interactive-surface stroke-interactive" />
    <circle cx="19" cy="31.5" r="3" className="fill-interactive" />
    <rect x="28" y="30" width="62" height="3" rx="1.5" className="fill-text-muted" opacity="0.4" />
    <rect x="9.5" y="45.5" width="129" height="16" rx="4" className="fill-surface-primary stroke-border-primary" />
    <circle cx="19" cy="53.5" r="3" className="fill-none stroke-text-muted" />
    <rect x="28" y="52" width="48" height="3" rx="1.5" className="fill-surface-tertiary" />
    <rect x="106" y="68" width="32" height="13" rx="4" className="fill-interactive" />
  </>
);

/** What a Session's empty right side offers: things from its "+" menu that open here, and its approvals. */
export function SessionEmptySide({ sessionId, agent, onAdd }: {
  sessionId: string;
  agent: string;
  onAdd: (tool: SessionToolSpec) => Promise<void>;
}) {
  const tools = useSessionTools();
  const waiting = useSessionApprovals(sessionId);
  const first = firstToOpen(waiting);
  const agentName = agentLabel(agent);
  // The tiles stay until the tab arrives; a double click opens one, not two.
  const [opening, setOpening] = useState(false);
  const open = (spec: SessionToolSpec) => {
    setOpening(true);
    void onAdd(spec).finally(() => setOpening(false));
  };
  const toolTile = (id: string, title: string, hint: string, picture: ReactNode) => {
    const tool = tools.find(candidate => candidate.id === id);
    return tool && (
      <button type="button" disabled={opening} onClick={() => open(tool.spec)} className={cn(TILE, OPENS, 'border-border-primary')}>
        <Tile picture={picture} title={title}><Hint>{hint}</Hint></Tile>
      </button>
    );
  };
  return (
    <div data-testid="held-split-placeholder" className="h-full overflow-y-auto [container-type:inline-size]">
      <div className="mx-auto flex min-h-full max-w-[680px] flex-col justify-center px-3.5 py-6 [@container(min-width:440px)]:px-7">
        <h2 className="text-base font-semibold text-text-primary">Room for one more thing</h2>
        <p className="mt-1 text-[13px] text-text-secondary">Open something here and keep the chat in view.</p>
        <div className="mt-4 grid gap-3 [@container(min-width:440px)]:grid-cols-2">
          {toolTile('browser', 'Open a browser', 'A web page, or the app you’re building', BROWSER_PICTURE)}
          {toolTile('terminal', 'Open a terminal', 'A shell in this Session’s folder', TERMINAL_PICTURE)}
          <div role="group" aria-label="Start another agent" className={cn(TILE, 'needs-full-access border-border-primary')}>
            <Tile picture={AGENT_PICTURE} title="Start another agent">
              <span className="mt-0.5 flex flex-wrap gap-1.5">
                {tools.filter(tool => tool.isAgent).map(tool => (
                  <button key={tool.id} type="button" disabled={opening} aria-label={`Start ${tool.name}`} title={tool.name} onClick={() => open(tool.spec)}
                    className="inline-flex h-7 w-7 items-center justify-center rounded border border-border-primary text-text-primary hover:border-border-hover hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-focus">
                    {tool.icon}
                  </button>
                ))}
              </span>
            </Tile>
          </div>
          <div data-testid="empty-side-approvals" className={cn(TILE, first ? 'border-status-warning' : 'border-border-primary')}>
            {first ? (
              <Tile waiting picture={APPROVAL_PICTURE} title={<>
                <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-status-warning px-[5px] text-[11px] font-semibold tabular-nums text-text-on-status-warning">{waiting.length}</span>
                {waiting.length === 1 ? 'Approval waiting' : 'Approvals waiting'}
              </>}>
                {/* The whole tile is its target. */}
                <Button size="sm" className="mt-0.5 self-start after:absolute after:inset-0" onClick={() => openSessionApproval(sessionId, first.id)}>Open</Button>
              </Tile>
            ) : (
              <Tile picture={APPROVAL_PICTURE} title="Your approvals show up here"><Hint>When {agentName} needs your answer</Hint></Tile>
            )}
          </div>
        </div>
        <p className="mt-4 text-[13px] text-text-secondary">Pages and plans {agentName} shows you open here too.</p>
      </div>
    </div>
  );
}
