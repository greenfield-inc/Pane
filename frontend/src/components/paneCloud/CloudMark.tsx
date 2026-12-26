import type { ReactNode } from 'react';
import { Cloud, CloudAlert, CloudOff } from 'lucide-react';
import { organizationLabel, type PaneCloudMark } from '../../../../shared/types/paneCloud';
import { Tooltip } from '../ui/Tooltip';

const ICONS = { saved: Cloud, sending: Cloud, waiting: CloudAlert, off: CloudOff } as const;

function title({ organization, state }: PaneCloudMark): string {
  const name = organizationLabel(organization);
  switch (state) {
    case 'saved': return `Saved to ${name}`;
    case 'sending': return `Saving to ${name}`;
    case 'waiting': return `Waiting to save to ${name}`;
    case 'off': return `Not saved to ${name}`;
  }
}

function cloudWords(mark: PaneCloudMark): string {
  const parts = [title(mark) + (mark.reason ? `: ${mark.reason}` : '')];
  if (mark.state === 'saved' || mark.state === 'sending') parts.push('Everyone there can read it');
  if (mark.missing?.length) parts.push(`Not included: ${mark.missing.join(', ')}`);
  return parts.map(part => `${part.replace(/\.$/, '')}.`).join(' ');
}

/** A Session's name with, after it, the small gray cloud that says it is saved to an organization. */
export function WithCloudMark({ cloud, children }: { cloud: PaneCloudMark | undefined; children: ReactNode }) {
  if (!cloud) return children;
  const Icon = ICONS[cloud.state];
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5 [&>:first-child]:flex-initial">
      {children}
      <Tooltip content={<span className="block max-w-64 whitespace-normal">{cloudWords(cloud)}</span>} side="right">
        <span role="img" aria-label={cloudWords(cloud)} data-testid="session-cloud" data-state={cloud.state} className="relative z-10 flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center text-text-tertiary">
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
      </Tooltip>
    </span>
  );
}

/** The same beside the Session's title, in words. */
export function CloudTitle({ cloud }: { cloud: PaneCloudMark }) {
  return <span title={cloudWords(cloud)} data-testid="session-cloud-title" className="flex-shrink-0 whitespace-nowrap text-xs text-text-tertiary">{title(cloud)}{cloud.missing?.length ? ', in part' : ''}</span>;
}
