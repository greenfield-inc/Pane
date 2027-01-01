import type { NotifyUi } from '@shared/types/notify';

import type { SavedHosts } from '@/auth/hosts';

/** A pane to open, on a host named by its profile ID or base URL. No pane means the host's pane list. */
export interface OpenTarget {
  host: string;
  paneId?: string;
  panelId?: string;
  /** A Notify question to answer: opens its approval's page instead of the pane. */
  notifyId?: string;
  /** An orchestrator Session to open instead of a pane. */
  sessionId?: string;
  /** A Notify alert's Session workspace Pane (or its own Pane): the approval screen shows it while the question can't be read. */
  sessionPaneId?: string;
  /** Which of Approvals' lists the approval screen steps through; absent: Waiting. */
  list?: string;
  /** `pane://machine/<computer>`: Home shows this computer alone, not All. */
  only?: boolean;
}

/** Home's four counts, as a link names them (D-17). */
type HomeTile = 'all' | 'needs' | 'working' | 'pinned';
const HOME_TILES: readonly HomeTile[] = ['all', 'needs', 'working', 'pinned'];

export type IncomingLink =
  | { type: 'open'; target: OpenTarget }
  /**
   * `pane://home`, or `pane://home?tile=needs` for Home on one of its four counts (a widget's
   * header and counts). `tile=ready`, from a widget on a build before Pinned replaced Ready, reads as All panes.
   */
  | { type: 'home'; tile?: HomeTile }
  /** `pane://new?host=<computer>`: New, on Session, with that computer picked (the hold menu's New Session). */
  | { type: 'new'; host?: string }
  /** `pane://recent`: the Recent list (the Recent Panes widget's header). */
  | { type: 'recent' }
  /** `https://<domain>/glasses` (the desktop's Wearables QR code) or `pane://glasses`: Settings › Glasses. */
  | { type: 'glasses' }
  /** An old link to a question's sheet that names no computer: the approval's page, or Approvals when it names no question either. */
  | { type: 'question'; notifyId?: string }
  /** Anything else: let Expo Router match it as a path. */
  | { type: 'route' };

export type ResolvedTarget =
  | { type: 'open'; hostId: string; switchHost: boolean; paneId?: string; panelId?: string; notifyId?: string; sessionId?: string }
  | { type: 'unknown-host' };

/**
 * Reads the routing keys a Pane host puts in its push notifications
 * (main/src/daemon/mobilePushSender.ts). Takes an expo-notifications
 * `NotificationRequest`. On iOS the keys sit beside `aps`, which expo exposes
 * only as `trigger.payload`; Android puts them in `remoteMessage.data`. An
 * Android background task's button press carries the alert's data as JSON in
 * `content.dataString`.
 */
export function parsePushTarget(request: unknown): OpenTarget | null {
  const data = pushData(request);
  const host = stringField(data, 'hostProfileId');
  if (!host) return null;
  const notifyId = stringField(data, 'notifyId');
  const sessionPaneId = notifyId ? stringField(data, 'sessionPaneId') : undefined;
  const base = notifyId ? (sessionPaneId ? { host, notifyId, sessionPaneId } : { host, notifyId }) : { host };
  return withPane(base, stringField(data, 'paneId'), stringField(data, 'panelId'));
}

/**
 * Pane's relay confirms a computer for this phone's alerts by pushing a grant for that computer
 * (relay/PROTOCOL.md, Alerts); the phone hands it to the saved computer `host` names.
 */
export function parseGrantPush(value: unknown): { host: string; grant: string } | null {
  const data = [pushData(value), field(value, 'data')].find(candidate => stringField(candidate, 'paneGrant') !== undefined);
  const host = stringField(data, 'hostProfileId');
  const grant = stringField(data, 'paneGrant');
  return host && grant ? { host, grant } : null;
}

/** A Notify question's alert, as the host sends it (main/src/daemon/mobilePushSender.ts, observeQuestion). */
export interface NotifyPush {
  host: string;
  notifyId: string;
  paneId?: string;
  sessionPaneId?: string;
  panelId?: string;
  ui?: NotifyUi;
  /** Choice button labels, recommended first; up to three. */
  choices: string[];
  /** Android data-only messages: the alert the app draws, and its tag. */
  title?: string;
  /** Who asked (S-6): Android draws it in the alert's header. Desktops from before the short text send none. */
  subtitle?: string;
  body?: string;
  tag?: string;
  /** A silent update: the question stopped waiting, so its alert should go. */
  clear: boolean;
  /** This alert's own id. An alert raised again for the same question has a new one. */
  eventId?: string;
  /** The question's version when the alert was raised; a button's answer names it. Absent from a computer that sends none. */
  version?: number;
}

/**
 * Reads a Notify alert or silent clear from an expo-notifications request, a
 * notification response or a background task payload. iOS sends
 * `notifyChoices` as an array and `notifyClear` as `true`; Android data
 * messages carry only strings, so a JSON array and `'1'`.
 */
export function parseNotifyPush(value: unknown): NotifyPush | null {
  // A request, a response's request, or a background task's `data`.
  const data = [pushData(value), pushData(field(field(value, 'notification'), 'request')), field(value, 'data')]
    .find(candidate => stringField(candidate, 'hostProfileId') !== undefined && stringField(candidate, 'notifyId') !== undefined);
  const host = stringField(data, 'hostProfileId');
  const notifyId = stringField(data, 'notifyId');
  if (!host || !notifyId) return null;
  const ui = stringField(data, 'notifyUi');
  const clear = field(data, 'notifyClear');
  return {
    host,
    notifyId,
    choices: choiceLabels(field(data, 'notifyChoices')),
    clear: clear === true || clear === '1',
    ...defined({
      paneId: stringField(data, 'paneId'),
      sessionPaneId: stringField(data, 'sessionPaneId'),
      panelId: stringField(data, 'panelId'),
      ui: NOTIFY_UIS.find(candidate => candidate === ui),
      title: stringField(data, 'notifyTitle'),
      subtitle: stringField(data, 'notifySubtitle'),
      body: stringField(data, 'notifyBody'),
      tag: stringField(data, 'notifyTag'),
      eventId: stringField(data, 'eventId'),
      version: pushVersion(data),
    }),
  };
}

/**
 * The version an alert was raised for. The computer puts it at the end of `eventId`
 * (`notify:<id>:ask:<n>:v<version>`), a field the relay already passes; the alert Android draws
 * itself keeps it as `notifyVersion`.
 */
function pushVersion(data: unknown): number | undefined {
  const kept = stringField(data, 'notifyVersion');
  const sent = /:ask:\d+:v(\d+)$/.exec(stringField(data, 'eventId') ?? '')?.[1];
  const version = Number(kept ?? sent);
  return (kept ?? sent) !== undefined && Number.isSafeInteger(version) && version > 0 ? version : undefined;
}

const NOTIFY_UIS: readonly NotifyUi[] = ['options', 'approve', 'ask', 'secret', 'info'];

function choiceLabels(value: unknown): string[] {
  const list = typeof value === 'string' ? parseJson(value) : value;
  return Array.isArray(list) ? list.filter((label): label is string => typeof label === 'string' && label.length > 0) : [];
}

/**
 * Whether a saved computer sent this push: an alert, a silent clear, or the silent update it sends
 * a phone with a widget when its agents change state. Takes what `parseNotifyPush` takes.
 */
export function isComputerPush(value: unknown): boolean {
  return [pushData(value), pushData(field(field(value, 'notification'), 'request')), field(value, 'data')]
    .some(candidate => stringField(candidate, 'hostProfileId') !== undefined);
}

/** Whether a Pane host's alert is about this Pane, or about a worker of the Session this Pane is. */
export function isPushForPane(request: unknown, paneId: string): boolean {
  const data = pushData(request);
  return data !== undefined && (stringField(data, 'paneId') === paneId || stringField(data, 'sessionPaneId') === paneId);
}

function pushData(request: unknown): unknown {
  const trigger = field(request, 'trigger');
  const content = field(request, 'content');
  const candidates = [field(trigger, 'payload'), field(field(trigger, 'remoteMessage'), 'data'), field(content, 'data'), parseJson(field(content, 'dataString'))];
  return candidates.find(data => stringField(data, 'hostProfileId') !== undefined);
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

/** The sheet questions had before the approval's page: `pane://notify/<id>` and `pane://pane/<paneId>/notify?notifyId=<id>`. */
const QUESTION_LINK = /^pane:\/\/(?:notify(?:\/([^/?#]*))?|pane\/[^/?#]+\/notify)\/?(?:\?([^#]*))?(?:#.*)?$/u;

const GLASSES_LINK = /^(?:https:\/\/[^/?#\s]+|pane:\/)\/glasses\/?(?:[?#].*)?$/u;

/**
 * Recognises `pane://glasses` and `https://<domain>/glasses`, and the links to a place in the app:
 *
 * - `pane://pane/<paneId>?host=<profile id or base URL>&panel=<panelId>`: a pane on a given host
 * - `pane://approval/<notifyId>?host=<computer>`: an approval on its own screen
 *   (an old `pane://notify/<notifyId>` or `pane://pane/<paneId>/notify?notifyId=<notifyId>` opens the same)
 * - `pane://machine/<computer>`: Home on that computer
 * - `pane://home` and `pane://home?tile=all|needs|working|pinned`: Home, on one of its counts
 *   (`tile=ready`, from older widgets: All panes)
 * - `pane://recent`: the Recent list
 * - `pane://new?host=<computer>`: New Session, on that computer when it can take one
 *
 * `pane-remote://` pairing links are handled in features/pairing.
 */
export function parseIncomingLink(url: string): IncomingLink {
  const trimmed = url.trim();
  if (GLASSES_LINK.test(trimmed)) return { type: 'glasses' };
  const question = QUESTION_LINK.exec(trimmed);
  if (question) return questionLink(question[1], new URLSearchParams(question[2]));
  const match = /^pane:\/\/(pane|approval|machine|home|recent|new)(?:\/([^/?#]*))?\/?(?:\?([^#]*))?(?:#.*)?$/.exec(trimmed);
  if (!match) return { type: 'route' };
  const [, kind, rawId = '', query = ''] = match;
  const params = new URLSearchParams(query);
  if (kind === 'recent') return rawId ? { type: 'route' } : { type: 'recent' };
  if (kind === 'home') {
    if (rawId) return { type: 'route' };
    const wanted = params.get('tile');
    const tile = wanted === 'ready' ? 'all' : HOME_TILES.find(candidate => candidate === wanted);
    return tile ? { type: 'home', tile } : { type: 'home' };
  }
  if (kind === 'new') {
    if (rawId) return { type: 'route' };
    const host = params.get('host');
    return host ? { type: 'new', host } : { type: 'new' };
  }
  const id = decoded(rawId);
  if (!id) return { type: 'route' };
  if (kind === 'machine') return { type: 'open', target: { host: id, only: true } };
  const host = params.get('host');
  if (!host) return { type: 'route' };
  if (kind === 'approval') return { type: 'open', target: { host, notifyId: id } };
  return { type: 'open', target: withPane({ host }, id, params.get('panel') ?? undefined) };
}

function questionLink(rawId: string | undefined, params: URLSearchParams): IncomingLink {
  const notifyId = (rawId ? decoded(rawId) : params.get('notifyId')) || undefined;
  if (!notifyId) return { type: 'question' };
  const host = params.get('host');
  return host ? { type: 'open', target: { host, notifyId } } : { type: 'question', notifyId };
}

/** A link's part as text, or undefined when its escapes are broken. */
function decoded(part: string): string | undefined {
  try {
    return decodeURIComponent(part);
  } catch {
    return undefined;
  }
}

/** Finds the saved host a target names. It never resolves to a host this phone has not paired with. */
export function resolveOpenTarget(target: OpenTarget, hosts: SavedHosts): ResolvedTarget {
  const wanted = stripSlash(target.host);
  const profile = hosts.profiles.find(p => p.id === target.host || stripSlash(p.baseUrl) === wanted);
  if (!profile) return { type: 'unknown-host' };
  const notify = target.notifyId ? { notifyId: target.notifyId } : {};
  const session = target.sessionId ? { sessionId: target.sessionId } : {};
  return { type: 'open', hostId: profile.id, switchHost: profile.id !== hosts.activeId, ...notify, ...session, ...withPane({}, target.paneId, target.panelId) };
}

function withPane<T extends object>(base: T, paneId: string | undefined, panelId: string | undefined): T & { paneId?: string; panelId?: string } {
  if (!paneId) return base;
  return panelId ? { ...base, paneId, panelId } : { ...base, paneId };
}

function defined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as Partial<T>;
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}

function stringField(value: unknown, key: string): string | undefined {
  const found = field(value, key);
  return typeof found === 'string' && found.length > 0 ? found : undefined;
}

function stripSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/** The `/open` route for a target, used by links and notification taps. */
export function openHref(target: OpenTarget): string {
  const params = Object.entries({
    host: target.host, paneId: target.paneId, panelId: target.panelId, notifyId: target.notifyId, sessionId: target.sessionId, sessionPaneId: target.sessionPaneId,
  })
    .flatMap(([key, value]) => value ? [`${key}=${encodeURIComponent(value)}`] : []);
  if (target.only) params.push('only=1');
  return `/open?${params.join('&')}`;
}

/**
 * The route a link to Home, Recent or New opens. Home takes the count to select as `tile`. Recent
 * and New are sheets over Home, so their links go to Home too, which opens the sheet
 * (`sheet=recent`, `sheet=new` with the computer as `host`): opened as the first route a sheet
 * would have nothing under it.
 */
export function placeHref(link: Extract<IncomingLink, { type: 'home' | 'recent' | 'new' }>): string {
  if (link.type === 'recent') return '/?sheet=recent';
  if (link.type === 'new') return link.host ? `/?sheet=new&host=${encodeURIComponent(link.host)}` : '/?sheet=new';
  return link.tile ? `/?tile=${link.tile}` : '/';
}

/**
 * The route a recognised link opens (what `+native-intent` rewrites it to, and where an iPhone
 * hold-menu tap goes), or null for one Expo Router should match itself.
 */
export function linkHref(link: IncomingLink): string | null {
  if (link.type === 'glasses') return '/settings/glasses';
  if (link.type === 'question') return link.notifyId ? `/approval/${encodeURIComponent(link.notifyId)}` : '/approvals';
  if (link.type === 'home' || link.type === 'recent' || link.type === 'new') return placeHref(link);
  return link.type === 'open' ? openHref(link.target) : null;
}

/** Where `/open` goes once it is on the target's host. */
export type OpenRoute =
  | { pathname: '/approval/[notifyId]'; params: { notifyId: string; paneId?: string } }
  | { pathname: '/session/[sessionId]'; params: { sessionId: string; panelId?: string } }
  | { pathname: '/pane/[paneId]'; params: { paneId: string; panelId?: string } };

/**
 * A Notify alert opens its approval screen, with the Pane the alert names (its Session's
 * workspace for a worker, else its own) as the fallback under the card; then a Session, then a Pane,
 * each on the tab the target names.
 */
export function openRoute(target: Omit<OpenTarget, 'host'>): OpenRoute | null {
  if (target.notifyId) {
    const paneId = target.sessionPaneId ?? target.paneId;
    return { pathname: '/approval/[notifyId]', params: { notifyId: target.notifyId, ...(paneId ? { paneId } : {}), ...(target.list ? { list: target.list } : {}) } };
  }
  if (target.sessionId) return { pathname: '/session/[sessionId]', params: target.panelId ? { sessionId: target.sessionId, panelId: target.panelId } : { sessionId: target.sessionId } };
  if (target.paneId) return { pathname: '/pane/[paneId]', params: target.panelId ? { paneId: target.paneId, panelId: target.panelId } : { paneId: target.paneId } };
  return null;
}

/**
 * A github.com (or www., gist.) page: the phone opens it, so the GitHub app takes it through its
 * universal or app link when installed, and the browser otherwise.
 */
export function opensInGitHubApp(url: string): boolean {
  // The host ends at an optional numeric port and then the path, so a `github.com:x@` login in front of another host doesn't count.
  return /^https?:\/\/(?:www\.|gist\.)?github\.com(?::\d*)?(?:[/?#]|$)/iu.test(url);
}
