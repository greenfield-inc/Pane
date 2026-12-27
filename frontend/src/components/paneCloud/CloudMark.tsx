import type { ReactNode } from 'react';
import { Cloud, CloudAlert, CloudOff } from 'lucide-react';
import type { PaneCloudMark } from '../../../../shared/types/paneCloud';
import { useOrganizationName } from '../../stores/paneCloudStore';
import { Tooltip } from '../ui/Tooltip';

const ICONS = { saved: Cloud, sending: Cloud, waiting: CloudAlert, off: CloudOff } as const;

function title({ state }: PaneCloudMark, name: string): string {
  switch (state) {
    case 'saved': return `Saved to ${name}`;
    case 'sending': return `Saving to ${name}`;
    case 'waiting': return `Waiting to save to ${name}`;
    case 'off': return `Not saved to ${name}`;
  }
}

function cloudWords(mark: PaneCloudMark, name: string): string {
  const parts = [title(mark, name) + (mark.reason ? `: ${mark.reason}` : '')];
  if (mark.state === 'saved' || mark.state === 'sending') parts.push('Everyone there can read it');
  if (mark.missing?.length) parts.push(`Not included: ${mark.missing.join(', ')}`);
  return parts.map(part => `${part.replace(/\.$/, '')}.`).join(' ');
}

/** A Session's name with, after it, the small gray cloud that says it is saved to an organization. */
export function WithCloudMark({ cloud, children }: { cloud: PaneCloudMark | undefined; children: ReactNode }) {
  const nameOf = useOrganizationName();
  if (!cloud) return children;
  const Icon = ICONS[cloud.state];
  const words = cloudWords(cloud, nameOf(cloud.organization));
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5 [&>:first-child]:flex-initial">
      {children}
      <Tooltip content={<span className="block max-w-64 whitespace-normal">{words}</span>} side="right">
        <span role="img" aria-label={words} data-testid="session-cloud" data-state={cloud.state} className="relative z-10 flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center text-text-tertiary">
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
      </Tooltip>
    </span>
  );
}

/** The same beside the Session's title, in words. */
export function CloudTitle({ cloud }: { cloud: PaneCloudMark }) {
  const name = useOrganizationName()(cloud.organization);
  return <span title={cloudWords(cloud, name)} data-testid="session-cloud-title" className="flex-shrink-0 whitespace-nowrap text-xs text-text-tertiary">{title(cloud, name)}{cloud.missing?.length ? ', in part' : ''}</span>;
}
