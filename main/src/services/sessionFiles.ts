import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isTabLink, type NotifyItem } from '../../../shared/types/notify';
import type { SessionStatusFile } from '../../../shared/types/orchestrationSession';
import type { SessionFile, SessionFileKind } from '../../../shared/types/sessionFiles';
import type { TodoAttachment, TodoAttachmentKind } from '../../../shared/types/todos';
import { targetKey } from './todos/reviewLinks';

/** What Pane already records for one Session, and what opening a file here needs. */
export interface SessionFileSources {
  /** The Session, and the to-dos' own Sessions it requested. */
  sessionIds: ReadonlySet<string>;
  /** This machine's name. */
  machine: string;
  /** Every approval whose links `autopilot:read-doc` serves, and other machines' (`NotifyQueue.keptItems`). */
  approvals: readonly NotifyItem[];
  /** The machine of a worker Pane on another computer: its card is kept here, but its files are there. */
  machineOfPane(paneId: string): string | undefined;
  /** Its to-dos' and sub-to-dos' attachments. */
  attachments: readonly TodoAttachment[];
  pages: SessionStatusFile['pages'];
  /** Whether `autopilot:read-doc` serves this path. */
  isServed(file: string): boolean;
  /** The Session's Pane that can open this file as a tab. */
  paneForFile(file: string): Promise<string | undefined>;
  /** The Session's Pane web pages open in. */
  paneForUrl?: string;
}

const WEB = /^https?:/iu;

function kindOf(target: string, label: string, attached?: TodoAttachmentKind): SessionFileKind {
  if (attached === 'pr' || (WEB.test(target) && /\/(?:pull|merge_requests)\/\d+/u.test(target))) return 'pr';
  if (attached === 'mockup' || attached === 'design' || attached === 'image' || /\.(?:png|jpe?g|gif|webp|svg)$/iu.test(target)) return 'mockup';
  if (!WEB.test(target) && !/\.html?$/iu.test(target)) return 'other';
  return /mock-?\s?up/iu.test(`${label} ${path.basename(target)}`) ? 'mockup' : 'page';
}

function located(target: string): Pick<SessionFile, 'path' | 'url'> {
  return WEB.test(target) ? { url: target } : { path: target };
}

function approvalFiles(item: NotifyItem, sources: SessionFileSources): SessionFile[] {
  // A to-do's review card only repeats what is attached to it already, under Pane's name.
  if (item.todo?.kind === 'review') return [];
  const elsewhere = (item.machineId ?? 'local') === 'local'
    ? item.source.paneId && sources.machineOfPane(item.source.paneId)
    : item.machine ?? 'another machine';
  const { session, name } = item.source;
  const versions = [...item.versions ?? [], { links: item.links, at: item.revision?.at ?? item.createdAt }];
  return (item.links ?? []).flatMap((link): SessionFile[] => {
    if (isTabLink(link) || 'approval' in link) return [];
    const target = 'path' in link ? link.path : link.url;
    // An updated approval keeps its earlier links: each was added with the first version that has it.
    const addedAt = versions.find(version => version.links?.some(other => ('path' in other ? other.path : 'url' in other && other.url) === target))?.at ?? item.createdAt;
    const file: SessionFile = {
      label: link.label, kind: kindOf(target, link.label), ...located(target),
      addedBy: session?.orchestrator ? `${session.name} orchestrator` : name, addedAt, machine: elsewhere || sources.machine,
    };
    if (file.path && !elsewhere) file.approval = item.id;
    if (file.path && elsewhere) file.elsewhere = true;
    return [file];
  });
}

/** A status file says neither who added a page nor when. Its local pages count only when Pane already serves them: naming a path there must not open it to a phone. */
function pageFile(page: SessionStatusFile['pages'][number], sources: SessionFileSources): SessionFile[] {
  let target = page.link;
  if (target.startsWith('file:')) {
    try { target = fileURLToPath(target); } catch { return []; }
    if (!sources.isServed(target)) return [];
  } else if (!WEB.test(target)) return [];
  return [{ label: page.label, kind: kindOf(target, page.label), ...located(target), machine: sources.machine }];
}

/**
 * One entry per file or page, the newest kept. Pane copies an approval's links onto its to-do; whoever linked it
 * is still who added it. A kind someone gave it (a mock-up, say) outlives a newer link that only has its name to go by.
 */
function distinct(files: readonly SessionFile[]): SessionFile[] {
  const newest = new Map<string, SessionFile>();
  for (const file of files) {
    const key = file.url ? targetKey(file.url) : `${file.elsewhere ? file.machine : ''}\n${file.path}`;
    const known = newest.get(key);
    if (!known) {
      newest.set(key, file);
      continue;
    }
    const [kept, other] = (file.addedAt ?? 0) > (known.addedAt ?? 0) ? [file, known] : [known, file];
    const merged = { ...kept };
    if (kept.addedBy === 'Pane' && other.addedBy) merged.addedBy = other.addedBy;
    if ((kept.kind === 'page' || kept.kind === 'other') && other.kind !== 'other') merged.kind = other.kind;
    if (!kept.approval && other.approval) merged.approval = other.approval;
    newest.set(key, merged);
  }
  return [...newest.values()];
}

/** Adds the Pane that opens it; a file gone from this machine is left out. */
async function checked(file: SessionFile, sources: SessionFileSources): Promise<SessionFile[]> {
  if (file.elsewhere) return [file];
  if (file.path && !(await fs.stat(file.path).catch(() => undefined))?.isFile()) return [];
  const paneId = file.path ? await sources.paneForFile(file.path) : sources.paneForUrl;
  return [paneId ? { ...file, paneId } : file];
}

/** `orchestration-sessions:files`: the files Pane already records for a Session. It scans no folder and records nothing. */
export async function listSessionFiles(sources: SessionFileSources): Promise<SessionFile[]> {
  const { sessionIds, machine } = sources;
  const files = distinct([
    ...sources.approvals
      .filter(item => sessionIds.has(item.source.session?.id ?? '') || (item.connected?.kind === 'session' && sessionIds.has(item.connected.id)))
      .flatMap(item => approvalFiles(item, sources)),
    ...sources.attachments.map((attachment): SessionFile => ({
      label: attachment.label, kind: kindOf(attachment.target, attachment.label, attachment.kind), ...located(attachment.target),
      addedBy: attachment.addedBy, addedAt: attachment.addedAt, machine,
    })),
    ...sources.pages.flatMap(page => pageFile(page, sources)),
  ]);
  const present = (await Promise.all(files.map(file => checked(file, sources)))).flat();
  return present.sort((left, right) => (right.addedAt ?? 0) - (left.addedAt ?? 0));
}
