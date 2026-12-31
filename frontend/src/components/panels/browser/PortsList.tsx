import React from 'react';
import { Check } from 'lucide-react';
import {
  LISTENING_PORT_GROUP_ORDER,
  type ListeningPort,
  type ListeningPortGroup,
  type ListeningPortsSnapshot,
} from '../../../../../shared/types/listeningPorts';
import { cn } from '../../../utils/cn';
import { Bone, Skeleton, SkeletonSwap, LoadingStatus } from '../../ui/Skeleton';

const GROUP_LABELS = {
  'pane-terminal': 'From Panes',
  other: 'Other apps',
  system: 'System',
  pane: 'Pane',
} satisfies Record<ListeningPortGroup, string>;

interface PortsListProps {
  snapshot: ListeningPortsSnapshot | null;
  /** The port the tab shows now, marked instead of offered. */
  currentPort?: number | null;
  /** False on a remote desktop: only ports tunnelled to this computer (with a `localPort`) open. */
  canOpen: boolean;
  /** Shown on tcp rows when this client cannot open them at all (a phone: "desktop only"). */
  tcpLabel?: string;
  onOpen(port: number): void;
}

/** Whether this computer can show the port in the tab: a web port here, or one tunnelled here from its host. */
export function portOpens(port: ListeningPort, canOpen: boolean): boolean {
  return port.kind === 'web' && (canOpen || port.localPort !== undefined);
}

/** The host's listening ports, grouped by who opened them. Web ports open in the tab. */
export const PortsList: React.FC<PortsListProps> = ({ snapshot, currentPort, canOpen, tcpLabel, onOpen }) => {
  return <SkeletonSwap loading={!snapshot} skeleton={<>
      <LoadingStatus label="Reading ports" />
      <Skeleton className="py-1">
        <div className="flex h-[25px] items-center justify-between px-3 pt-2 pb-1"><Bone className="h-2.5 w-16" /><Bone className="h-2.5 w-2" /></div>
        {['w-14', 'w-10', 'w-16'].map(process => <div key={process} className="flex h-6 w-full items-center gap-2 px-3 py-1">
          <span className="w-12 flex-shrink-0"><Bone className="h-3 w-9" /></span>
          <Bone className={`h-3 ${process}`} />
          <Bone className="h-4 w-7" />
          <span className="min-w-0 flex-1"><Bone className="h-3 w-20" /></span>
          <span className="flex w-10 flex-shrink-0 justify-end"><Bone className="h-3 w-8" /></span>
        </div>)}
      </Skeleton>
    </>}>
    {!snapshot ? null : snapshot.ports.length === 0 ? <p className="px-3 py-2 text-xs text-text-tertiary">No listening ports on {snapshot.host}</p> : (
    <div className="py-1">
      {LISTENING_PORT_GROUP_ORDER.map(group => {
        const ports = snapshot.ports.filter(port => port.group === group);
        if (ports.length === 0) return null;
        return (
          <section key={group} aria-label={GROUP_LABELS[group]} className="mt-1 first:mt-0">
            <h3 className="flex items-center justify-between px-3 pt-2 pb-1 text-[10px] font-medium uppercase tracking-wide text-text-tertiary">
              <span>{GROUP_LABELS[group]}</span>
              <span>{ports.length}</span>
            </h3>
            {ports.map(port => (
              <PortRow key={port.port} port={port} isCurrent={port.port === currentPort} canOpen={canOpen} tcpLabel={tcpLabel} onOpen={onOpen} />
            ))}
          </section>
        );
      })}
    </div>
    )}
  </SkeletonSwap>;
};

const PortRow: React.FC<{ port: ListeningPort; isCurrent: boolean; canOpen: boolean; tcpLabel?: string; onOpen(port: number): void }> = ({ port, isCurrent, canOpen, tcpLabel, onOpen }) => {
  const isWeb = port.kind === 'web';
  const opens = portOpens(port, canOpen);
  const content = (
    <>
      <span className="w-12 flex-shrink-0 font-mono text-xs font-semibold text-text-primary">{port.port}</span>
      <span className="min-w-0 truncate text-xs text-text-secondary">{port.process || 'unknown'}</span>
      <span
        className={cn(
          'flex-shrink-0 rounded border px-1 font-mono text-[10px] leading-4',
          isWeb ? 'border-current text-status-success' : 'border-border-primary text-text-tertiary',
        )}
      >
        {port.kind}
      </span>
      <span className="min-w-0 flex-1 truncate text-xs text-text-tertiary">{port.paneName}</span>
      {port.localPort !== undefined && port.localPort !== port.port && (
        <span
          className="flex-shrink-0 font-mono text-[10px] text-status-warning"
          title={`${port.port} was taken on this computer, so it is reached here at localhost:${port.localPort}`}
        >
          here :{port.localPort}
        </span>
      )}
      {/* One fixed slot for the swapping indicator: Open, the current-page check, the tcp label, or nothing. */}
      <span className={cn('flex flex-shrink-0 justify-end text-xs', tcpLabel ? 'w-20' : 'w-10', opens ? 'text-interactive' : 'text-text-tertiary')}>
        {opens ? (isCurrent ? <Check className="h-3.5 w-3.5" aria-label="Open in this tab" /> : 'Open') : !isWeb && tcpLabel}
      </span>
    </>
  );
  const rowClass = 'flex w-full items-center gap-2 px-3 py-1 text-left';
  if (!opens) {
    const title = isWeb ? undefined : port.unprobed
      ? `${port.port} was not checked for HTTP: Settings › General › Ports keeps Pane from connecting to it`
      : port.unasked ? `${port.port} is not checked for HTTP yet` : `${port.port} does not answer HTTP`;
    return <div className={rowClass} title={title}>{content}</div>;
  }
  return (
    <button
      type="button"
      onClick={() => onOpen(port.port)}
      className={cn(rowClass, 'transition-colors hover:bg-surface-hover focus:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring-subtle', isCurrent && 'bg-surface-selected')}
      title={`Open localhost:${port.port}`}
    >
      {content}
    </button>
  );
};
