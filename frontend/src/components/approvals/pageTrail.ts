import { createContext } from 'react';
import { LINKED_PAGE_CHANNEL, type LinkedPageRead, type PageImageSource } from '../../../../shared/types/approvalPage';
import type { NotifyItem } from '../../../../shared/types/notify';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { notifyApi } from '../../stores/notifyStore';
import { ipcErrorCode } from '../../utils/ipcErrorMessage';
import { hostItemId } from './summaryPage';

/**
 * The pages a person reached from an approval's page by clicking links, for Back and Forward. The
 * approval's own page is place 0; `steps[n - 1]` is place n.
 *
 * Every link opens a step, one Pane won't open included: the page clicked in goes behind it either
 * way, so its script can't tell a file that opened from one that was refused or isn't there. Pages
 * left stay loaded behind the one shown, which is what keeps their scroll and state for Back.
 */
export type PageStep =
  /** Another local page. `source` is the approval's own page it all started from, `from` the linked page the link is in. */
  | { kind: 'page'; href: string; source: PageImageSource; from?: string }
  /** A web page, in the in-app browser's session. Always the last step: its own links stay in it. */
  | { kind: 'web'; url: string }
  | { kind: 'refused'; message: string };

export interface PageTrail {
  steps: ReadonlyArray<PageStep & { id: number }>;
  at: number;
}

type PageTrailAction = { type: 'open'; from: number; step: PageStep } | { type: 'back' } | { type: 'forward' };

export const EMPTY_TRAIL: PageTrail = { steps: [], at: 0 };

export function pageTrailReducer(trail: PageTrail, action: PageTrailAction): PageTrail {
  switch (action.type) {
    case 'open': {
      // The second click of a double-click comes from the page the first one left.
      if (action.from !== trail.at) return trail;
      const id = Math.max(0, ...trail.steps.map((step) => step.id)) + 1;
      return { steps: [...trail.steps.slice(0, trail.at), { ...action.step, id }], at: trail.at + 1 };
    }
    case 'back': return { ...trail, at: Math.max(0, trail.at - 1) };
    case 'forward': return { ...trail, at: Math.min(trail.steps.length, trail.at + 1) };
  }
}

/** What a page in the area can do with its links: open one as the next step. */
export interface PageTrailLayer { open: (step: PageStep) => void }

export const PageTrailContext = createContext<PageTrailLayer>({ open: () => undefined });

/** The file name a link ends in, for the bar while its page is read. */
export function linkName(href: string): string {
  try {
    return decodeURIComponent(new URL(href, 'file:///').pathname.split('/').pop() ?? '') || 'Linked page';
  } catch {
    return 'Linked page';
  }
}

/** A read that has not answered by then has failed: no spinner stays up. */
const READ_TIMEOUT_MS = 10_000;

const readSchema = boundary.union(
  boundary.object({ kind: boundary.literal('page'), path: boundary.string, html: boundary.string }),
  boundary.object({ kind: boundary.literal('refused'), message: boundary.string }),
);

/** Reads a linked page from the machine that holds the approval, which alone decides whether it may open. Never rejects. */
export async function readLinkedPage(item: Pick<NotifyItem, 'id' | 'machineId'>, step: Extract<PageStep, { kind: 'page' }>, machine: string): Promise<LinkedPageRead> {
  const unreachable: LinkedPageRead = { kind: 'refused', message: `Couldn't reach ${machine} to open ${linkName(step.href)}. Go back and click the link again once it's online.` };
  const read = notifyApi()?.read;
  if (!read) return unreachable;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<LinkedPageRead>((resolve) => { timer = setTimeout(() => resolve(unreachable), READ_TIMEOUT_MS); });
  const link = step.from === undefined ? { href: step.href } : { href: step.href, from: step.from };
  try {
    const reading = read(item.machineId ?? 'local', LINKED_PAGE_CHANNEL, [hostItemId(item), step.source, link])
      .then(({ data }): LinkedPageRead => decodeOptionalBoundary(data, readSchema) ?? unreachable);
    return await Promise.race([reading, timeout]);
  } catch (error) {
    const code = ipcErrorCode(error);
    if (code === 'ERR_HOST_OUTDATED' || code === 'ERR_UNKNOWN_CHANNEL') return { kind: 'refused', message: `${machine} runs an older Pane that can't open a page from a link. Update Pane there, then click the link again.` };
    return unreachable;
  } finally {
    clearTimeout(timer);
  }
}
