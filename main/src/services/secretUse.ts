import { PaneError } from '../../../shared/paneError';
import { paneSecretKey, type PaneSecretReferenceSummary, type PaneSecretSummary } from '../../../shared/types/paneSecrets';
import { getAppDirectory } from '../utils/appDirectory';
import { savedSessions } from './orchestrationSessionStore';
import { paneSecretStore, validatePaneSecretAddress, type PaneSecretStore } from './paneSecrets';
import { sessionGroupStore } from './sessionGroups';

/** The Pane and tab a use comes from, as Pane's own terminals name themselves. */
export interface SecretTab {
  paneId?: string;
  panelId?: string;
}

interface Named { id: string; name: string }

/** The Session a tab works in and that Session's group, each only when Pane can tell. */
interface SecretPlace {
  session?: Named;
  group?: Named;
}

/** What the check needs to know about Sessions and groups, read afresh for each use. */
export interface SecretPlaces {
  placeOf(tab: SecretTab): SecretPlace;
  /** Every live group. */
  groups(): Named[];
}

/** A card that asks the person to let a group use a secret. */
export interface SecretGroupAsk {
  project: string;
  name: string;
  group: Named;
  session: Named;
  /** The groups it works in now; empty when they were all deleted. */
  worksIn: string[];
}

/** Panes being made inside a Session: setup scripts run before a Pane joins it. */
const joining = new Map<string, string>();

/** Notes that `paneId` is about to join `sessionId`; null once it has, or can't. */
export function notePaneJoining(paneId: string, sessionId: string | null): void {
  if (sessionId) joining.set(paneId, sessionId);
  else joining.delete(paneId);
}

type SessionRecord = ReturnType<typeof savedSessions>[number];

/** The Session a tab works in. None when it is in no open Session, or in several whose groups differ. */
export function sessionOf({ paneId, panelId }: SecretTab): SessionRecord | undefined {
  if (!paneId) return undefined;
  const open = savedSessions().filter(session => session.archived !== true);
  const own = open.find(session => session.internalSessionId === paneId
    || (panelId !== undefined && Object.values(session.panelIds).includes(panelId)));
  if (own) return own;
  const joined = open.filter(session => session.id === joining.get(paneId) || session.associations.some(association => !association.machine && association.paneId === paneId
    && (association.panelIds.length === 0 || panelId === undefined || association.panelIds.includes(panelId))));
  return joined.every(session => session.groupId === joined[0].groupId) ? joined[0] : undefined;
}

const savedPlaces: SecretPlaces = {
  placeOf: tab => {
    const session = sessionOf(tab);
    if (!session) return {};
    const group = savedPlaces.groups().find(item => item.id === session.groupId);
    return { session: { id: session.id, name: session.name }, ...(group && { group }) };
  },
  groups: () => sessionGroupStore(getAppDirectory()).list().map(({ id, name }) => ({ id, name })),
};

/** Group ids mean nothing to an agent: what it may use is what it is shown. */
const withoutGroups = <Secret extends { groups?: string[] }>(secret: Secret): Secret => ({ ...secret, groups: undefined });

const listed = (names: readonly string[]) => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/**
 * The Pane secrets one tab may use: the shared ones and its Session's group's. Every way an agent, a command
 * or a terminal reaches a secret goes through here, and `check` is the only place that decides. The person's
 * own Settings and the sync between their computers use the store itself.
 */
export class TabSecrets {
  constructor(
    private readonly tab: SecretTab,
    private readonly store: PaneSecretStore = paneSecretStore(),
    private readonly places: SecretPlaces = savedPlaces,
  ) {}

  private allows(project: string, name: string): boolean {
    const groups = this.store.groupsOf(project, name);
    if (!groups) return true;
    const { group } = this.places.placeOf(this.tab);
    return group !== undefined && groups.includes(group.id);
  }

  /** Refuses secrets this tab's group may not use. `all` lists every name a command asked for by its project alone. */
  check(project: string, names: readonly string[], all?: readonly string[]): void {
    const refused = names.filter(name => !this.allows(project, name));
    if (refused.length === 0) return;
    const { session, group } = this.places.placeOf(this.tab);
    const which = refused.map(name => `${paneSecretKey(project, name)} ${this.worksIn(project, name)}`).join('; ');
    const where = group ? `this Session is in ${group.name}` : session ? 'this Session is in no group' : 'this tab is in no Session that Pane knows on this computer';
    const ask = group
      ? `Ask for it with ${refused.map(name => `\`runpane secrets request --project ${project} --name ${name} --title "<text>" --reason "<why>"\``).join(' and ')}.`
      : `Ask the person to ${session ? 'put this Session in a group that may use it' : 'run this from a Session in a group that may use it'}, or to change where it works in Settings → Secrets.`;
    const others = all?.filter(name => !refused.includes(name)) ?? [];
    throw new PaneError(
      'SECRET_NOT_IN_GROUP',
      `${which}, and ${where}. Nothing was run or changed.`,
      others.length > 0 ? `${ask} Or name the ones you may use: \`--only ${others.join(',')}\`.` : ask,
    );
  }

  private worksIn(project: string, name: string): string {
    const names = this.groupNames(project, name);
    return names.length > 0 ? `works only in ${listed(names)}` : 'works in no group now, because its groups were deleted';
  }

  private groupNames(project: string, name: string): string[] {
    const groups = this.store.groupsOf(project, name) ?? [];
    return this.places.groups().filter(group => groups.includes(group.id)).map(group => group.name);
  }

  /** What to ask the person when this tab asks for a secret its group may not use; null when it may, or there is none. */
  askFor(project: string, name: string): SecretGroupAsk | null {
    if (this.allows(project, name)) return null;
    const { session, group } = this.places.placeOf(this.tab);
    if (!session || !group) {
      this.check(project, [name]);
      return null;
    }
    return { project, name, group, session, worksIn: this.groupNames(project, name) };
  }

  list(project?: string): PaneSecretSummary[] {
    return this.usable(this.store.list(project));
  }

  listReferences(project?: string): PaneSecretReferenceSummary[] {
    return this.usable(this.store.listReferences(project));
  }

  private usable<Secret extends PaneSecretSummary | PaneSecretReferenceSummary>(secrets: Secret[]): Secret[] {
    return secrets.filter(secret => this.allows(secret.project, secret.name)).map(withoutGroups);
  }

  /** The names of a lease this tab may use. */
  usableNames(project: string, names: readonly string[]): string[] {
    return names.filter(name => this.allows(project, name));
  }

  fillSites(project: string, name: string) {
    this.check(project, [name]);
    return this.store.fillSites(project, name);
  }

  read(project: string, name: string): Promise<string> {
    return this.checked(project, name, () => this.store.read(project, name));
  }

  readLogin(project: string, name: string) {
    return this.checked(project, name, () => this.store.readLogin(project, name));
  }

  /** Checks again once the value is read: the person can limit the secret, or move the Session, meanwhile. */
  private async checked<Value>(project: string, name: string, read: () => Promise<Value>): Promise<Value> {
    this.check(project, [name]);
    const value = await read();
    this.check(project, [name]);
    return value;
  }

  async set(project: string, name: string, value: string, sites?: readonly string[]) {
    this.check(project, [name]);
    const { replaced, secret } = await this.store.set(project, name, value, sites);
    return { replaced, secret: withoutGroups(secret) };
  }

  async setStartSites(project: string, name: string, sites: readonly string[]): Promise<PaneSecretSummary> {
    this.check(project, [name]);
    return withoutGroups(await this.store.setStartSites(project, name, sites));
  }

  async delete(project: string, name: string): Promise<void> {
    this.check(project, [name]);
    await this.store.delete(project, name, 'agent');
  }
}

/** The secrets the tab `tab` may use on this computer. */
export function secretsFor(tab: SecretTab | undefined): TabSecrets {
  return new TabSecrets(tab ?? {});
}

/** The person's yes on a card. Refused when the group is gone: its id would never match a Session. */
export async function allowSecretInGroup(project: string, name: string, groupId: string, store: PaneSecretStore = paneSecretStore(), places: SecretPlaces = savedPlaces): Promise<void> {
  validatePaneSecretAddress(project, name);
  if (!places.groups().some(group => group.id === groupId)) {
    throw new PaneError('ERR_GROUP_NOT_FOUND', 'That Session Group was deleted after this was asked. Nothing was changed.', 'Close this, or change where the secret works in Settings → Secrets.');
  }
  await store.allowGroup(project, name, groupId);
}
