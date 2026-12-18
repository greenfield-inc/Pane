import type { NotifyItem, NotifyLink } from '@shared/types/notify';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';
import type { SessionFile, SessionFileKind } from '@shared/types/sessionFiles';
import { loopbackPortOf } from '@shared/utils/browserUrl';
import { documentFileName, documentFileType } from '@shared/utils/documentFile';

import { rowTime } from '../home/homeSessions';

/** How the Files tab shows its files. */
export type FilesView = 'grid' | 'list';

/** One row of the Files tab. Rows are flat so Legend List can window them. */
export type FileRow =
  | { key: string; kind: 'label'; title: string; count: number; first: boolean }
  /** One line of the grid: as many files as it has columns, fewer on the last. */
  | { key: string; kind: 'tiles'; files: SessionFile[]; columns: number }
  | { key: string; kind: 'card'; file: SessionFile; first: boolean; last: boolean };

const SECTIONS: readonly { kind: SessionFileKind; title: string }[] = [
  { kind: 'page', title: 'Pages' },
  { kind: 'mockup', title: 'Screenshots and mock-ups' },
  { kind: 'pr', title: 'Pull requests' },
  { kind: 'other', title: 'Other files' },
];

/**
 * The same file across reads of the list: where it is, not its place in the list or its name. It has no "%",
 * since the router decodes it more than once on its way to the viewer.
 */
export function fileKey(file: Pick<SessionFile, 'path' | 'url' | 'machine' | 'elsewhere'>): string {
  return (file.url ?? `${file.elsewhere ? file.machine : ''}:${file.path ?? ''}`).replaceAll('%', '\uff05');
}

/** Each file once: an approval can link one twice. */
export function distinctFiles(files: readonly SessionFile[]): SessionFile[] {
  const seen = new Set<string>();
  return files.filter(file => {
    const key = fileKey(file);
    return !seen.has(key) && seen.add(key);
  });
}

/**
 * A worker's own status file, where Pane has workers keep it: `.agent/status.json`, or `<worker>.json` in a Session's
 * or `.agent`'s `status` folder. It is for other agents, not the person. Any other JSON is listed.
 */
function isStatusFile(file: SessionFile): boolean {
  return file.kind === 'other' && /[\\/](?:\.agent[\\/]status|(?:\.agent|sessions[\\/][^\\/]+)[\\/]status[\\/][^\\/]+)\.json$/iu.test(file.path ?? '');
}

/** The files a person looks through, in the sections' order, so a swipe in the viewer follows the tab. */
export function shownFiles(files: readonly SessionFile[]): SessionFile[] {
  const kept = files.filter(file => !isStatusFile(file));
  return SECTIONS.flatMap(section => kept.filter(file => file.kind === section.kind));
}

export function fileRows(files: readonly SessionFile[], view: FilesView, columns: number): FileRow[] {
  const rows: FileRow[] = [];
  for (const { kind, title } of SECTIONS) {
    const section = files.filter(file => file.kind === kind);
    if (section.length === 0) continue;
    rows.push({ key: `label:${kind}`, kind: 'label', title, count: section.length, first: rows.length === 0 });
    if (view === 'list') {
      section.forEach((file, index) => rows.push({ key: fileKey(file), kind: 'card', file, first: index === 0, last: index === section.length - 1 }));
    } else {
      for (let at = 0; at < section.length; at += columns) rows.push({ key: `tiles:${fileKey(section[at])}`, kind: 'tiles', files: section.slice(at, at + columns), columns });
    }
  }
  return rows;
}

/** Two columns on a phone, more where the tab is wider. */
export function gridColumns(width: number): number {
  return Math.max(2, Math.floor(width / 230));
}

function hostOf(url: string): string | undefined {
  return /^https?:\/\/(?:www\.)?([^/?#]+)/iu.exec(url)?.[1];
}

/** What a file is, in a word or two. */
export function fileWords(file: Pick<SessionFile, 'kind' | 'path' | 'url' | 'label'>): string {
  if (file.kind === 'pr') return 'Pull request';
  if (file.kind === 'mockup') return /\.(?:png|jpe?g|gif|webp)$/iu.test(file.path ?? file.url ?? '') && !/mock/iu.test(file.label) ? 'Screenshot' : 'Mock-up';
  if (file.url) return hostOf(file.url) ?? 'Page';
  if (file.kind === 'page') return 'Page';
  if (/\.(?:md|markdown)$/iu.test(file.path ?? '')) return 'Markdown';
  return documentFileType(file.path ?? '').words;
}

/** A file's second line. The time is apart so that it stays when the rest is too long. */
export interface FileFacts {
  lead: string;
  time?: string;
}

/** What it is (unless `words` is off), who added it and when, as far as they are known. */
export function fileFacts(file: SessionFile, now: number, words = true): FileFacts {
  // "Spring sale orchestrator": the Session's name is on the screen already.
  const by = file.addedBy && / orchestrator$/iu.test(file.addedBy) ? 'orchestrator' : file.addedBy;
  return {
    // Nobody is recorded for a page only the status file names: what it is stands in.
    lead: [words || !by ? fileWords(file) : undefined, by].filter(Boolean).join(' · '),
    ...(file.addedAt === undefined ? {} : { time: rowTime(file.addedAt, now) }),
  };
}

/** "Page · reviewer · 9:25", in one piece. */
export function factsLine({ lead, time }: FileFacts): string {
  return time ? `${lead} · ${time}` : lead;
}

export function fileIcon(file: Pick<SessionFile, 'kind' | 'url'>) {
  if (file.kind === 'pr') return { ios: 'arrow.triangle.pull', android: 'merge' } as const;
  if (file.kind === 'mockup') return { ios: 'photo', android: 'image' } as const;
  if (file.url) return { ios: 'globe', android: 'language' } as const;
  return { ios: 'doc.text', android: 'description' } as const;
}

/** The words Ask about it puts in the Session's message box: enough for an agent to find the file. */
export function askAbout(file: SessionFile): string {
  const where = file.url ?? `${file.path}${file.elsewhere ? ` on ${file.machine}` : ''}`;
  return file.label === where ? `About ${where}:` : `About ${file.label} (${where}):`;
}

const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/gu, '');

/** The saved computer a file is on: the one the phone is on, unless it is marked elsewhere. Null when this phone has none by that name. */
export function fileMachine(file: Pick<SessionFile, 'machine' | 'elsewhere'>, current: RemotePaneConnectionProfile, saved: readonly RemotePaneConnectionProfile[]): RemotePaneConnectionProfile | null {
  if (!file.elsewhere) return current;
  const name = plain(file.machine);
  return saved.find(profile => profile.id !== current.id && name !== '' && (plain(profile.tailnetMachine ?? '') === name || plain(profile.label) === name)) ?? null;
}

/** A GitHub owner or repository name: never `.` or `..`, nothing a browser would decode or fold into another path. */
const GITHUB_NAME = /^(?!\.{1,2}$)[A-Za-z0-9_.-]+$/u;
const PR_TABS = new Set(['files', 'commits', 'checks']);

/**
 * Whether the address is a GitHub pull request or issue page and nothing else: exactly `https://github.com`, then
 * `/<owner>/<repo>/pull/<n>` (optionally `/files`, `/commits` or `/checks`) or `/<owner>/<repo>/issues/<n>`, with
 * any query or anchor. Read part by part, so no `..`, `%2F`, `\`, port or login can make it another page.
 */
export function isGitHubPageRoute(url: string): boolean {
  const match = /^https:\/\/github\.com(\/[^?#]*)(?:[?#].*)?$/u.exec(url);
  if (!match) return false;
  const parts = match[1].split('/').slice(1);
  if (parts.at(-1) === '') parts.pop();
  const [owner, repo, kind, number, tab, ...rest] = parts;
  if (owner === undefined || repo === undefined || !GITHUB_NAME.test(owner) || !GITHUB_NAME.test(repo)) return false;
  if (!/^[1-9]\d*$/u.test(number ?? '') || rest.length > 0) return false;
  if (kind === 'pull') return tab === undefined || PR_TABS.has(tab);
  return kind === 'issues' && tab === undefined;
}

/**
 * Whether a link's tile may load the page by itself. Android's web view saves anything that answers as a download
 * to the phone's Downloads, with the person's cookies, so there only GitHub pull request and issue pages, which are
 * always web pages, load before a tap. Every other link keeps its icon until it is opened.
 */
export function previewsLive(url: string, os: string): boolean {
  return os !== 'android' || isGitHubPageRoute(url);
}

/** An address that only means something on the computer it was written on, when that isn't the one the phone is on. */
export function isFarLocalPage(file: SessionFile): boolean {
  return file.elsewhere === true && file.url !== undefined && loopbackPortOf(file.url) !== null;
}

/**
 * An approval's attachment as a file the viewer shows, or null for a Pane tab or another approval,
 * which open in their own place. `here` is the computer the phone is on.
 */
export function approvalFile(item: NotifyItem, link: NotifyLink, here: string): SessionFile | null {
  if ('panel' in link || 'approval' in link || !('path' in link || 'url' in link)) return null;
  const target = 'path' in link ? link.path : link.url;
  const mine = !item.machineId || item.machineId === 'local';
  const machine = ('path' in link ? link.machine : undefined) ?? (mine ? here : item.machine ?? 'another machine');
  return {
    label: link.label,
    kind: linkKindOf(target, link.label, 'url' in link),
    ...('path' in link ? { path: link.path } : { url: link.url }),
    addedBy: link.addedBy ?? (item.source.session?.orchestrator ? `${item.source.session.name} orchestrator` : item.source.name),
    addedAt: link.addedAt ?? item.createdAt,
    machine,
    ...(machine === here ? {} : { elsewhere: true }),
    // The card's own computer knows its id and its Pane; another one doesn't.
    ...(mine && machine === here ? { ...('path' in link ? { approval: item.id } : {}), ...(item.source.paneId ? { paneId: item.source.paneId } : {}) } : {}),
  };
}

/** As the computer sorts a Session's files (main/src/services/sessionFiles.ts). */
function linkKindOf(target: string, label: string, web: boolean): SessionFileKind {
  if (web && /\/(?:pull|merge_requests)\/\d+/u.test(target)) return 'pr';
  if (/\.(?:png|jpe?g|gif|webp|svg)$/iu.test(target)) return 'mockup';
  if (!web && !/\.html?$/iu.test(target)) return 'other';
  return /mock-?\s?up/iu.test(`${label} ${documentFileName(target)}`) ? 'mockup' : 'page';
}
