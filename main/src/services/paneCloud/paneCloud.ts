import { EventEmitter } from 'events';
import { spawn, type ChildProcess } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { PaneError, reasonOf } from '../../../../shared/paneError';
import { organizationName, organizationSchema, ruleOf, SAVED_PROBLEMS, type CloudArrival, type Organization, type PaneCloudAsk, type PaneCloudChange, type PaneCloudMark, type PaneCloudState } from '../../../../shared/types/paneCloud';
import type { SessionGroup } from '../../../../shared/types/sessionGroups';
import { boundary, decodeOptionalBoundary, type JsonValue } from '../../../../shared/validation/boundaryDecoder';
import { agentFarmConfigRoot, type AgentFarmProcess } from '../agentFarm/bundledAgentFarm';
import type { SessionGroupStore } from '../sessionGroups';
import {
  belongs, cloudId, decide, emptyMemory, historyEntry, idsOf, isNever, markOf, memorySchema, neverReason, remember,
  type CloudMemory, type CloudSession, type CloudTab, type Decision, type HistoryEntry, type Sent,
} from './cloudSessions';
import { HistorySender } from './historySender';
import { askService } from './service';
import { Transcripts } from './transcripts';

/** Conversations go out every 5 seconds, so what Pane tells Agent Farm is looked at as often. */
const LOOK_MS = 5_000;
const REMOTE_LOOK_MS = 30_000;
const ACCOUNT_RETRY_MS = 30_000;
/** Agent Farm looks at an ended Session for a minute more, for its last words. */
const AFTER_END_MS = 70_000;
const SIGN_IN_LIMIT_MS = 16 * 60_000;

export interface PaneCloudDeps {
  directory: string;
  /** This computer's Agent Farm knows `history`. */
  available(): boolean;
  serviceAddress(): string;
  agentFarm(args: string[]): AgentFarmProcess | undefined;
  groups: Pick<SessionGroupStore, 'all' | 'list' | 'get' | 'setSaveRule' | 'on' | 'off'>;
  sessions(): CloudSession[];
  tabs(sessions: readonly CloudSession[]): CloudTab[];
  project(id: number): { id: number; path: string; name: string } | undefined;
  /** Whether a Pane on another computer is in a project that is never saved there; undefined while that computer can't be asked. */
  remoteNever(sessionId: string, paneId: string): Promise<boolean | undefined>;
  /** Whether an agent still runs in this tab. */
  running(panelId: string): Promise<boolean>;
  computer: string;
}

const signInFile = boundary.object({ registry: boundary.nonEmptyString, token: boundary.nonEmptyString });
const accountSchema = boundary.object({ id: boundary.nonEmptyString, login: boundary.string, organizations: boundary.array(boundary.object({ key: organizationSchema, name: boundary.string })) });
const listedFile = boundary.object({ sessions: boundary.array(boundary.object({ id: boundary.string, organization: boundary.string })) });

/** Pane says so first: `ask` is what the person has to be told. */
export class PaneCloudAskError extends PaneError {
  constructor(readonly ask: PaneCloudAsk, name: string) {
    super('ERR_PANE_CLOUD_ASK', `This would save ${ask.sessions.length === 1 ? `“${ask.sessions[0].name}”` : `${ask.sessions.length || 'new'} Sessions`} to Pane Cloud, past included, where everyone in ${name} can read it. Nothing was changed.`, 'The person makes this change in Pane on a computer, which asks them first.');
  }
}

/**
 * Pane Cloud on this computer (docs/SESSIONS.md, "Pane Cloud"). It owns `session-history.json`, which
 * tells Agent Farm what to send, and `pane-cloud.json`, what Pane remembers. Emits `changed` with the
 * ids of the Sessions whose mark changed.
 */
export class PaneCloud extends EventEmitter {
  private memory: CloudMemory = emptyMemory();
  /** `pane-cloud.json` can't be read or written: nothing is saved, since a project marked "never" may be in it. */
  private broken: string | undefined;
  /** By id at the service. */
  private readonly sent = new Map<string, Sent>();
  private readonly marks = new Map<string, PaneCloudMark>();
  /** The Sessions in the file, by their id at the service, with the organization each goes to. */
  private listed = new Map<string, string>();
  private written: string | undefined;
  private trouble: string | undefined;
  /** The service didn't answer who is signed in the last time it was asked. */
  private unreachable = false;
  /** The token the service said has ended. */
  private endedToken: string | undefined;
  private signingIn: PaneCloudState['signIn'];
  private signInProcess: ChildProcess | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private accountTimer: ReturnType<typeof setTimeout> | undefined;
  /** When it last started: a Session made after this was seen from its start. */
  private startedAt = 0;
  private remoteLookedAt = 0;
  private looking = false;
  private readonly sender: HistorySender;
  private readonly transcripts = new Transcripts();
  private readonly now = () => { if (this.ruled) this.begin(); this.apply(); };

  constructor(private readonly deps: PaneCloudDeps) {
    super();
    this.sender = new HistorySender(() => deps.agentFarm(['history', 'send', '--follow']), sent => {
      if (this.listed.get(sent.session) !== sent.organization) return;
      this.sent.set(sent.session, sent);
      this.apply();
    }, reason => { this.trouble = reason; this.updateMarks(); });
    // Sessions archived while they were still being sent are known only by the last file.
    try {
      const last = decodeOptionalBoundary(JSON.parse(fs.readFileSync(this.historyFile, 'utf8')), listedFile);
      this.listed = new Map((last?.sessions ?? []).map(item => [item.id, item.organization]));
    } catch { /* nothing was being saved */ }
    this.readMemory();
  }

  private get account(): CloudMemory['account'] { return this.memory.account; }
  private nameOf(organization: string): string { return organizationName(this.memory.names, organization); }
  private get ruled(): boolean { return this.deps.groups.all().some(group => !group.deleted && group.save?.to); }
  private get historyFile(): string { return path.join(agentFarmConfigRoot(this.deps.directory), 'session-history.json'); }
  private get memoryFile(): string { return path.join(this.deps.directory, 'pane-cloud.json'); }

  /** At launch. Until someone signs in or turns it on for a group, it writes no file and looks at nothing. */
  start(): void {
    if (!this.deps.available()) { fs.rmSync(this.historyFile, { force: true }); return; }
    this.deps.groups.on('changed', this.now);
    if (this.ruled || this.signIn || this.broken || this.kept) this.begin();
  }

  private begin(): void {
    if (this.timer || !this.deps.available()) return;
    this.startedAt = Date.now();
    this.timer = setInterval(() => { void this.look(); }, LOOK_MS);
    this.apply();
    void this.look();
    void this.readAccount();
    this.emit('changed', []);
  }

  stop(): void {
    this.deps.groups.off('changed', this.now);
    clearInterval(this.timer);
    this.timer = undefined;
    clearTimeout(this.accountTimer);
    this.cancelSignIn();
    this.sender.stop();
  }

  markOf(sessionId: string): PaneCloudMark | undefined { return this.marks.get(sessionId); }

  /** For a Session on another computer with a Pane here, also before Pane Cloud was used here. */
  neverSaves(project: { id: number; path: string } | undefined): boolean {
    return this.broken !== undefined || (project !== undefined && isNever(this.memory, project));
  }

  state(): PaneCloudState {
    const available = this.deps.available();
    const signIn = available ? this.signIn : undefined;
    const checking = signIn && !this.account && signIn.token !== this.endedToken;
    return {
      available,
      ...(signIn && this.account && { signedIn: this.account }),
      ...(this.signingIn ? { signIn: this.signingIn } : checking && { signIn: { checking } }),
      names: this.memory.names ?? [],
      neverProjects: this.memory.neverProjects.map(project => project.id),
      ...(signIn && this.unreachable && { unreachable: true as const }),
      agreed: this.deps.groups.list().map(group => group.id).filter(id => this.agreed(id)),
      ...(signIn && this.account && !this.broken && { asks: this.account.organizations.flatMap(organization => this.unasked(organization) ?? []) }),
      ...(available && { stopped: this.deps.sessions().flatMap(({ id, name }) => { const organization = this.memory.sessions[id]?.offer; return organization ? [{ id, name, organization }] : []; }) }),
    };
  }

  /** What the person still has to be asked about one organization; those never asked about first, on their own. */
  private unasked(organization: string): NonNullable<PaneCloudState['asks']>[number] | undefined {
    const waiting = this.deps.sessions().flatMap(session => {
      const decision = this.decision(session);
      return decision.save === null && 'ask' in decision && decision.ask && decision.organization === organization ? [{ id: session.id, name: askedName(session), fresh: decision.ask === 'unanswered' }] : [];
    });
    const first = waiting.find(item => item.fresh) ?? waiting[0];
    if (!first) return undefined;
    const { fresh } = first;
    const out = this.deps.sessions().flatMap(session => leftOut(session, this.decision(session), organization));
    return { organization, sessions: waiting.filter(item => item.fresh === fresh).map(({ id, name }) => ({ id, name })), ...(out.length > 0 && { out }), fresh };
  }

  /** `yes`: the questions the person said yes to. Returns the ids of the Sessions it stopped saving. */
  change(change: PaneCloudChange, yes: readonly PaneCloudAsk[] = []): string[] {
    if (!this.deps.available()) throw cantSave();
    this.begin();
    if (this.broken) throw new PaneError('ERR_PANE_CLOUD_MEMORY', `${this.broken}. Nothing was changed.`, `Fix or remove ${this.memoryFile}, then restart Pane.`);
    if (change.kind === 'answer' || change.kind === 'keep') {
      if (change.kind === 'keep') this.settle(change.sessions);
      else {
        const now = change.yes ? this.unasked(change.organization) : undefined;
        const same = !change.yes || (now && sameSessions(now.sessions.map(session => session.id), change.sessions));
        if (now && !same) throw new PaneCloudAskError({ organization: now.organization, sessions: now.sessions }, this.nameOf(now.organization));
        if (same) this.answer(change.sessions.map(id => ({ id, to: change.organization })), change.yes);
      }
      this.emit('changed', []);
      return [];
    }
    const before = this.deps.sessions().map(session => session.id).filter(id => this.listed.has(cloudId(id)));
    if (change.kind === 'rule') {
      const { id, save: current } = this.deps.groups.get(change.group);
      if (change.to && !this.account?.organizations.includes(change.to)) throw new PaneError(SAVED_PROBLEMS.notMember, 'Pane Cloud hasn’t said that you are in that organization. Nothing was changed.', 'Settings › Privacy says who is signed in and where they belong.');
      if (change.to && change.to === current?.to && this.agreed(id)) return [];
      const save = { to: change.to, at: Date.now() };
      const next = this.deps.groups.all().map(group => group.id === id ? { ...group, save } : group);
      // A rule also counts for Sessions started later, so one that saves asks even when it starts none now.
      const starting = this.refuseUnasked(yes, { groups: next }, change.to === null ? undefined : { group: id, to: change.to });
      // The same rule said yes to here stays the one other computers said yes to.
      if (change.to !== (current?.to ?? null)) this.deps.groups.setSaveRule(id, change.to);
      const rule = this.deps.groups.all().find(group => group.id === id)?.save;
      this.saveMemory({ ...this.memory, agreed: [...(this.memory.agreed ?? []).filter(item => item.group !== id), ...rule?.to ? [{ group: id, to: rule.to, at: rule.at }] : []] });
      this.answer(starting, true);
    } else {
      const project = this.deps.project(change.projectId);
      if (!project) throw new PaneError('ERR_PROJECT_NOT_FOUND', 'That project is no longer in Pane. Nothing was changed.', 'Open Pane’s projects and pick one.');
      const others = this.memory.neverProjects.filter(item => item.id !== project.id && item.path !== project.path);
      const memory = { ...this.memory, neverProjects: change.never ? [...others, project] : others };
      const starting = this.refuseUnasked(yes, { memory });
      this.saveMemory(memory);
      this.answer(starting, true);
    }
    const stopped = before.filter(id => !this.listed.has(cloudId(id)));
    // Whoever made this change offers to delete it.
    this.settle(stopped);
    this.emit('changed', []);
    return stopped;
  }

  /** The one place that lets a Session be saved: the person's answer for it and an organization. */
  answer(sessions: readonly Starting[], yes: boolean): void {
    for (const { id, to } of sessions) {
      const session = this.deps.sessions().find(item => item.id === id);
      const known = this.memory.sessions[id];
      if (!session || !known || ruleOf(this.deps.groups.all(), session.groupId) !== to) continue;
      this.noteSession(id, { ...known, answer: { organization: to, yes } });
    }
    this.apply();
  }

  /** The person set this group's rule as it is now on this computer, so it counts for Sessions started there. */
  private agreed(groupId: string): boolean {
    const rule = this.deps.groups.all().find(group => group.id === groupId)?.save;
    return this.memory.agreed?.some(item => item.group === groupId && item.to === rule?.to && item.at === rule.at) === true;
  }

  /** Every yes is for one sign-in at one address, as is who that is: another account or service can have other readers. */
  private endOldAnswers(): void {
    const signIn = this.signIn && createHash('sha256').update(JSON.stringify([this.signIn, this.deps.serviceAddress().trim()])).digest('hex');
    if (this.broken || signIn === this.memory.signIn) return;
    this.saveMemory({ ...this.memory, signIn, account: undefined, agreed: [], sessions: Object.fromEntries(Object.entries(this.memory.sessions).map(([id, known]) => [id, { ...known, answer: undefined }])) });
  }

  /** Nothing is left to offer about these Sessions. */
  private settle(sessionIds: readonly string[]): void {
    for (const id of sessionIds) if (this.memory.sessions[id]?.offer) this.noteSession(id, { ...this.memory.sessions[id], offer: undefined });
  }

  /** For a Session about to move to another computer: what Pane there must know, also before Pane Cloud was used here. */
  async arrival(sessionId: string): Promise<CloudArrival> {
    const session = this.deps.sessions().find(item => item.id === sessionId);
    if (!session || this.broken) return { may: 'unknown' };
    const known = this.memory.sessions[sessionId];
    const shared = this.elsewhere(this.decision(session).save, sessionId);
    const held = [...new Set([...session.arrival?.held ?? [], ...(known?.agents ?? []).flatMap(idsOf).filter(id => shared.has(id))])];
    const tell = (may: CloudArrival['may']): CloudArrival => ({ may, ...(held.length > 0 && { held }) });
    if (neverReason(session, this.memory)) return tell('never');
    const far = await Promise.all(session.panes.filter(pane => pane.computer).map(async pane => await this.deps.remoteNever(sessionId, pane.paneId) ?? known?.remote[pane.paneId]));
    if (far.some(never => never === true)) return tell('never');
    return tell(far.some(never => never === undefined) || session.arrival?.may === 'unknown' ? 'unknown' : 'save');
  }

  /** Refuses to put these Sessions in another group when that starts saving any and nobody was asked. Returns those to `answer` for once they are there. */
  refuseUnaskedMove(sessionIds: readonly string[], groupId: string | null, yes?: readonly PaneCloudAsk[]): Starting[] {
    if (!this.timer) return [];
    return this.refuseUnasked(yes, { sessions: this.deps.sessions().map(session => sessionIds.includes(session.id) ? { ...session, groupId: groupId ?? undefined } : session) });
  }

  /**
   * "Pane says so first": refuses a change that starts saving Sessions, archived ones included, until
   * the person said yes to exactly that list, once per organization. `rule`: the group's rule that is
   * set, asked about in any case. Whatever gets past it is still not sent without an `answer`.
   */
  private refuseUnasked(yes: readonly PaneCloudAsk[] = [], after: { groups?: ReadonlyArray<Pick<SessionGroup, 'id' | 'deleted' | 'save'>>; memory?: CloudMemory; sessions?: CloudSession[] }, rule?: { group: string; to: string }): Starting[] {
    const before = new Map(this.deps.sessions().map(session => [session.id, session]));
    const sessions = after.sessions ?? [...before.values()];
    const decided = (session: CloudSession) => decide(session, after.groups ?? this.deps.groups.all(), after.memory ?? this.memory);
    const starting = sessions.flatMap(session => {
      const to = willSave(decided(session));
      const was = before.get(session.id);
      return to && to !== (was && willSave(decide(was, this.deps.groups.all(), this.memory))) ? [{ id: session.id, name: askedName(session), to }] : [];
    });
    const out = sessions.filter(session => rule && session.groupId === rule.group && !starting.some(({ id }) => id === session.id)).flatMap(session => leftOut(session, decided(session), rule?.to));
    for (const organization of new Set([...rule ? [rule.to] : [], ...starting.map(session => session.to)])) {
      const asked = starting.filter(session => session.to === organization).map(({ id, name }) => ({ id, name }));
      const said = yes.some(item => item.organization === organization && sameSessions(item.sessions.map(session => session.id), asked.map(session => session.id)));
      if (!said) throw new PaneCloudAskError({ organization, sessions: asked, ...(out.length > 0 && { out }) }, this.nameOf(organization));
    }
    return starting;
  }

  /** Decides again and tells Agent Farm at once. Runs on every change that can start or stop saving. */
  apply(): void {
    if (!this.timer) return;
    try {
      const sessions = this.deps.sessions();
      this.endOldAnswers();
      this.rememberTabs(sessions);
      const entries = this.entries(sessions);
      this.noteStopped(sessions, entries);
      this.writeHistory(entries);
      if (entries.length > 0) this.sender.start(); else this.sender.stop();
      void this.askAgain(entries);
      if (this.transcripts.waiting()) void this.look();
    } catch (error) {
      // Agent Farm would go on with the last file, which may hold a Session that was just moved out.
      console.error('[Pane Cloud] Saving stopped:', reasonOf(error));
      this.sender.stop();
      this.trouble = `Pane couldn’t decide what to save (${reasonOf(error)})`;
    }
    this.updateMarks();
  }

  private rememberTabs(sessions: readonly CloudSession[]): void {
    if (this.broken) return;
    const tabs = this.deps.tabs(sessions);
    // A Session that is gone keeps its memory too: its conversations stay out of the others.
    const next: CloudMemory['sessions'] = { ...this.memory.sessions };
    const groups = this.deps.groups.all();
    const rules = Object.fromEntries(groups.flatMap(({ id, save, deleted }) => save && !deleted ? [[id, save.at]] : []));
    for (const session of sessions) {
      const before = this.memory.sessions[session.id];
      const known = remember(before, session, tabs);
      if (!session.archived) delete known.endedAt;
      const seenFromStart = Date.parse(session.startedAt) >= this.startedAt && !session.arrival && !session.moved && !session.promoted;
      if (session.moved || (!before && !seenFromStart)) known.earlier = true;
      const to = ruleOf(groups, session.groupId);
      // Turned off and on again, here or on another computer: every yes from before ends.
      if (session.groupId && this.memory.rules?.[session.groupId] !== rules[session.groupId]) delete known.answer;
      if (!before && seenFromStart && session.groupId && to && this.agreed(session.groupId)) known.answer = { organization: to, yes: true };
      // An answer is for this rule and this computer: once either ends, so does it.
      if (known.answer && (session.moved || known.answer.organization !== to || neverReason(session, this.memory))) delete known.answer;
      next[session.id] = known;
    }
    this.openTabs = tabs;
    // A saved conversation that also went on in a tab of no Session: what was said there isn't the Session's.
    const tabOf = new Map(Object.values(next).flatMap(known => known.agents.flatMap(agent => idsOf(agent).map(id => [id, agent.panelId] as const))));
    const outside = tabs.filter(tab => !sessions.some(session => belongs(session, tab)))
      .flatMap(tab => [tab.launch, tab.conversation].filter(id => id !== undefined && tabOf.has(id) && tabOf.get(id) !== tab.panelId)).filter(id => id !== undefined);
    // A yes to a group's rule ends with the group, which another computer can bring back, and when `rules`
    // doesn't hold that rule: an earlier version kept none.
    const agreed = this.memory.agreed?.filter(item => rules[item.group] !== undefined && this.memory.rules?.[item.group] === rules[item.group]);
    const memory = { ...this.memory, sessions: next, rules, ...(agreed && { agreed }), ...(outside.length > 0 && { outside: [...new Set([...this.memory.outside ?? [], ...outside])] }) };
    // Written even when empty: a missing file means Pane has forgotten.
    if (!this.kept || JSON.stringify(memory) !== JSON.stringify(this.memory)) this.saveMemory(memory);
  }
  private openTabs: CloudTab[] = [];
  private kept = false;

  /** Offers to delete what was sent of a Session that a never-saved project just took out. */
  private noteStopped(sessions: readonly CloudSession[], entries: readonly HistoryEntry[]): void {
    const saved = new Set(entries.map(entry => entry.id));
    for (const session of sessions) {
      const known = this.memory.sessions[session.id];
      const was = this.listed.get(cloudId(session.id));
      if (!known) continue;
      if (saved.has(cloudId(session.id))) this.settle([session.id]);
      else if (was && neverReason(session, this.memory)) this.noteSession(session.id, { ...known, offer: was });
    }
  }

  /**
   * Conversations and launches of every Session not saved to `organization`, and those of tabs that
   * were open before their Pane joined its Session: none of them goes there.
   */
  private elsewhere(organization: string | null, except?: string): Set<string> {
    const sessions = new Map(this.deps.sessions().map(session => [session.id, session]));
    const ids = Object.entries(this.memory.sessions).flatMap(([id, known]) => {
      const session = sessions.get(id);
      return id === except || (organization && session && this.decision(session).save === organization) ? known.agents.filter(agent => agent.before).flatMap(idsOf) : [...known.agents.flatMap(idsOf), ...known.left ?? []];
    });
    return new Set([...ids, ...this.memory.outside ?? []]);
  }

  private decision(session: CloudSession): Decision { return decide(session, this.deps.groups.all(), this.memory); }

  private entries(sessions: readonly CloudSession[]): HistoryEntry[] {
    this.heldBack.clear();
    if (this.broken) return [];
    const elsewhere = new Map<string, Set<string>>();
    return sessions.flatMap(session => {
      const { save } = this.decision(session);
      if (!save) return [];
      const known = this.memory.sessions[session.id];
      // An archived Session is sent to its end only if it was being sent.
      if (session.archived && (this.listed.get(cloudId(session.id)) !== save || this.finished(session.id))) return [];
      const own = new Set(known?.agents.map(agent => agent.panelId));
      if (!elsewhere.has(save)) elsewhere.set(save, this.elsewhere(save));
      const held = new Set([...elsewhere.get(save) ?? [], ...session.arrival?.held ?? [], ...this.openTabs.filter(tab => !own.has(tab.panelId)).flatMap(tab => [tab.launch, tab.conversation].filter(id => id !== undefined))]);
      const kept = (known?.agents ?? []).filter(agent => idsOf(agent).some(id => held.has(id))).map(agent => `${agent.name} (${agent.before ? 'its tab was open before its Pane joined this Session' : 'its conversation was also in a Session that isn’t saved, or in no Session'})`);
      if (kept.length > 0) this.heldBack.set(session.id, kept);
      const entry = historyEntry(session, save, known, { computer: this.deps.computer, elsewhere: held, transcriptOf: id => this.transcripts.find(id) });
      // Listed once its conversations were looked for, so the first "saved" is about all of them.
      if (this.listed.get(entry.id) !== save && this.transcripts.unfound(known?.agents.flatMap(agent => agent.conversations) ?? []) === 'soon') return [];
      return [entry];
    }).sort((first, second) => Number(first.ended_at !== null) - Number(second.ended_at !== null) || second.started_at.localeCompare(first.started_at));
  }

  /** Agents whose conversation is held back, for the mark. */
  private readonly heldBack = new Map<string, string[]>();

  private finished(sessionId: string): boolean {
    const ended = this.memory.sessions[sessionId]?.endedAt;
    return ended !== undefined && this.sent.get(cloudId(sessionId))?.state === 'saved' && Date.now() - Date.parse(ended) > AFTER_END_MS;
  }

  private writeHistory(entries: HistoryEntry[]): void {
    this.listed = new Map(entries.map(entry => [entry.id, entry.organization]));
    for (const [id, sent] of this.sent) if (this.listed.get(id) !== sent.organization) this.sent.delete(id);
    const text = `${JSON.stringify({ sessions: entries }, null, 2)}\n`;
    if (text === this.written) return;
    this.written = undefined;
    writeWhole(this.historyFile, text);
    this.written = text;
  }

  private updateMarks(): void {
    const changed: string[] = [];
    const next = new Map<string, PaneCloudMark>();
    if (this.timer) {
      const problem = this.broken ?? (this.signIn ? this.trouble : 'this computer isn’t signed in to Pane Cloud. Sign in under Settings › Privacy');
      for (const session of this.deps.sessions()) {
        if (session.archived && !this.listed.has(cloudId(session.id))) continue;
        const known = this.memory.sessions[session.id];
        const unfound = (known?.agents ?? []).filter(agent => agent.readable).map(agent => ({ name: agent.name, state: this.transcripts.unfound(agent.conversations) }));
        const sent = unfound.some(agent => agent.state === 'soon') ? undefined : this.sent.get(cloudId(session.id));
        // The service names an organization by its key.
        const told = sent?.reason ? { ...sent, reason: sent.reason.replaceAll(sent.organization, () => this.nameOf(sent.organization)) } : sent;
        const mark = markOf(this.decision(session), known, told, problem, [
          ...unfound.flatMap(agent => agent.state === 'missing' ? [`${agent.name} (no conversation found yet)`] : []), ...this.heldBack.get(session.id) ?? [],
        ]);
        if (mark) next.set(session.id, mark);
      }
    }
    for (const id of new Set([...this.marks.keys(), ...next.keys()])) if (JSON.stringify(this.marks.get(id)) !== JSON.stringify(next.get(id))) changed.push(id);
    this.marks.clear();
    for (const [id, mark] of next) this.marks.set(id, mark);
    if (changed.length > 0) this.emit('changed', changed);
  }

  /** What takes time: transcripts not found yet, Panes on other computers, agents of an archived Session. */
  private async look(): Promise<void> {
    if (this.looking) return;
    this.looking = true;
    try {
      this.apply();
      await this.transcripts.look();
      const sessions = this.deps.sessions();
      if (Date.now() - this.remoteLookedAt >= REMOTE_LOOK_MS || sessions.some(session => { const decision = this.decision(session); return decision.save === null && 'held' in decision; })) {
        this.remoteLookedAt = Date.now();
        await Promise.all(sessions.filter(session => !session.archived).flatMap(session => session.panes.filter(pane => pane.computer).map(async pane => {
          const never = await this.deps.remoteNever(session.id, pane.paneId);
          const known = this.memory.sessions[session.id];
          if (never !== undefined && known && known.remote[pane.paneId] !== never) this.noteSession(session.id, { ...known, remote: { ...known.remote, [pane.paneId]: never } });
        })));
      }
      for (const session of sessions) {
        const known = this.memory.sessions[session.id];
        if (!session.archived || !known || known.endedAt || !this.listed.has(cloudId(session.id))) continue;
        const running = await Promise.all(known.agents.map(agent => this.deps.running(agent.panelId)));
        if (!running.includes(true)) this.noteSession(session.id, { ...known, endedAt: new Date().toISOString() });
      }
      this.apply();
    } catch (error) {
      console.warn('[Pane Cloud] Pane could not look at its Sessions:', reasonOf(error));
    } finally {
      this.looking = false;
    }
  }

  private noteSession(id: string, known: CloudMemory['sessions'][string]): void {
    this.saveMemory({ ...this.memory, sessions: { ...this.memory.sessions, [id]: known } });
  }

  /** Agent Farm's launch of a chat tab, which only its start names. */
  noteLaunch(panelId: string, launch: string): void { this.transcripts.noteLaunch(panelId, launch); }
  lookAgain(conversation: string): void { this.transcripts.lookAgain(conversation); }
  launchOf(panelId: string): string | undefined { return this.transcripts.launchOf(panelId); }

  private readMemory(): void {
    let text: string;
    try { text = fs.readFileSync(this.memoryFile, 'utf8'); }
    catch (error) {
      if (decodeOptionalBoundary(error, boundary.object({ code: boundary.string }))?.code !== 'ENOENT') this.broken = `Pane can’t read ${this.memoryFile}`;
      // It is written before anyone can sign in or save, so without it Pane has forgotten what is never saved.
      else if (this.signIn || this.listed.size > 0) this.broken = `${this.memoryFile} is missing, which says what is never saved. Put it back, or sign out, restart Pane and mark those projects again`;
      return;
    }
    let value: unknown;
    try { value = JSON.parse(text); } catch { /* broken below */ }
    const memory = decodeOptionalBoundary(value, memorySchema);
    if (memory) { this.memory = memory; this.kept = true; } else this.broken = `Pane can’t read ${this.memoryFile}`;
  }

  private saveMemory(memory: CloudMemory): void {
    // What can't be read may still say what is never saved, so it is never written over.
    if (this.broken) { this.memory = memory; return; }
    writeWhole(this.memoryFile, `${JSON.stringify(memory, null, 2)}\n`);
    this.kept = true;
    this.memory = memory;
  }

  get signIn(): { registry: string; token: string } | undefined {
    try { return decodeOptionalBoundary(JSON.parse(fs.readFileSync(path.join(agentFarmConfigRoot(this.deps.directory), 'history-sign-in.json'), 'utf8')), signInFile); }
    catch { return undefined; }
  }

  private async ask(method: string, route: string, wait = true): Promise<{ status: number; value: JsonValue | undefined; later?: number }> {
    const signIn = this.signIn;
    if (!signIn) throw new PaneError('ERR_PANE_CLOUD_SIGNED_OUT', 'This computer isn’t signed in to Pane Cloud. Nothing was changed.', 'Sign in under Settings › Privacy.');
    const { status, bytes, later } = await askService(signIn, route, { method, limitMs: 20_000, wait });
    let value: JsonValue | undefined;
    try { value = decodeOptionalBoundary(JSON.parse(String(bytes)), boundary.json); } catch { /* no body */ }
    return { status, value, later };
  }

  /** Who is signed in and their organizations, from the service. False when it didn't say: what was known stands, and Pane asks again. */
  async readAccount(): Promise<boolean> {
    if (!this.timer) return false;
    this.endOldAnswers();
    const signIn = this.signIn;
    if (!signIn) { this.setAccount(undefined); return true; }
    clearTimeout(this.accountTimer);
    let retryMs = ACCOUNT_RETRY_MS;
    try {
      const { status, value, later } = await this.ask('GET', 'me', false);
      // Signed out, or in again, meanwhile.
      if (this.signIn?.token !== signIn.token) return false;
      const account = decodeOptionalBoundary(value, accountSchema);
      if (status === 200 && account) {
        this.setReachable(true);
        this.setAccount({ id: account.id, login: account.login, organizations: account.organizations.map(({ key }) => key) }, account.organizations.map(({ key, name }) => ({ key, name })));
        return true;
      }
      if (status === 401) {
        this.endedToken = signIn.token;
        this.unreachable = false;
        this.setAccount(undefined);
        this.emit('changed', []);
        return true;
      }
      retryMs = later ?? retryMs;
    } catch (error) {
      console.warn('[Pane Cloud] The service did not answer:', reasonOf(error));
    }
    this.setReachable(false);
    clearTimeout(this.accountTimer);
    if (this.timer) this.accountTimer = setTimeout(() => { void this.readAccount(); }, retryMs);
    return false;
  }

  private setReachable(reachable: boolean): void {
    if (this.unreachable !== reachable) return;
    this.unreachable = !reachable;
    this.emit('changed', []);
  }

  private setAccount(account: CloudMemory['account'], heard: Organization[] = []): void {
    const known = this.memory.names ?? [];
    const names = [...heard, ...known.filter(({ key }) => !heard.some(organization => organization.key === key))];
    if (JSON.stringify([account, names]) === JSON.stringify([this.account, known])) return;
    const memory = { ...this.memory, account, names };
    this.saveMemory(memory);
    this.apply();
    this.emit('changed', []);
  }

  startSignIn(): PaneCloudState {
    if (!this.deps.available()) throw cantSave();
    this.begin();
    const address = this.deps.serviceAddress().trim();
    if (!address) throw new PaneError('ERR_PANE_CLOUD_ADDRESS', 'Pane Cloud has no service address yet.', 'Enter the address your organization gave you, then sign in.');
    this.cancelSignIn();
    const command = this.deps.agentFarm(['history', 'sign-in', '--service', address]);
    if (!command) throw new PaneError('AGENT_FARM_MISSING', 'This Pane build does not include Agent Farm.', 'Reinstall Pane from runpane.com.');
    const child = spawn(command.executable, command.args, { env: command.env, cwd: command.cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    this.signInProcess = child;
    this.signingIn = { starting: true };
    let output = '';
    const limit = setTimeout(() => child.kill(), SIGN_IN_LIMIT_MS);
    const show = (signIn: PaneCloudState['signIn']) => { this.signingIn = signIn; this.emit('changed', []); };
    child.stdout?.resume();
    child.stderr?.setEncoding('utf8').on('data', (text: string) => {
      output = (output + text).slice(-4_000);
      const code = /open (https?:\/\/\S+) and enter ([A-Z0-9-]{4,20})(?=\s)/.exec(output);
      if (this.signInProcess === child && code && !(this.signingIn && 'code' in this.signingIn)) show({ url: code[1], code: code[2] });
    });
    const ended = (error: string | undefined) => {
      clearTimeout(limit);
      if (this.signInProcess !== child) return;
      this.signInProcess = undefined;
      show(error === undefined ? undefined : { error });
      if (error === undefined) void this.readAccount().then(() => this.apply());
    };
    child.once('error', error => ended(error.message));
    child.once('exit', code => ended(code === 0 ? undefined : output.trim().split('\n').at(-1)?.replace(/^error:\s*/i, '') || 'The sign-in ended before it was finished'));
    this.emit('changed', []);
    return this.state();
  }

  private cancelSignIn(): void {
    const child = this.signInProcess;
    this.signInProcess = undefined;
    this.signingIn = undefined;
    child?.kill();
  }

  /** Signs out, or gives up a sign-in that is waiting. */
  async signOut(): Promise<PaneCloudState> {
    this.cancelSignIn();
    const command = this.signIn && this.deps.agentFarm(['history', 'sign-out']);
    if (command) {
      await new Promise<void>((resolve, reject) => {
        spawn(command.executable, command.args, { env: command.env, cwd: command.cwd, stdio: 'ignore', windowsHide: true }).once('error', reject).once('exit', () => resolve());
      });
      this.setAccount(undefined);
      this.sent.clear();
    }
    this.apply();
    this.emit('changed', []);
    return this.state();
  }

  /**
   * Deletes what `organization` has of Sessions (by either id) that aren't saved to it any more, and
   * ends the yes for each. Resolves to the ids the service didn't delete: others can still read those.
   */
  async deleteSaved(sessionIds: readonly string[], organization: string): Promise<string[]> {
    if (sessionIds.some(id => this.listed.get(cloudId(id)) === organization)) throw new PaneError('ERR_PANE_CLOUD_STILL_SAVED', `A Session is still being saved to ${this.nameOf(organization)}. Nothing was deleted.`, 'Move it out first.');
    // Agent Farm cuts off a request on its way within a quarter of a second of the change.
    await new Promise(resolve => { setTimeout(resolve, 1_000); });
    const failed: string[] = [];
    let later = false;
    const ask = async (method: string, route: string): Promise<number> => {
      const { status } = await this.ask(method, `organizations/${organization}/sessions${route}`).catch(() => ({ status: 0 }));
      later ||= status === 503;
      return status;
    };
    for (const id of sessionIds) {
      const status = await ask('DELETE', `/${cloudId(id)}`);
      const deleted = status === 410 || (status >= 200 && status < 300);
      // The service answers 404 too when the person is no longer in the organization.
      if (!deleted && !(status === 404 && await ask('GET', '') === 200)) { failed.push(id); continue; }
      if (deleted) this.saveMemory({ ...this.memory, deleted: [...new Set([...this.memory.deleted, `${organization}/${cloudId(id)}`])] });
      for (const [own, known] of Object.entries(this.memory.sessions)) if (cloudId(own) === cloudId(id)) {
        // A yes to another organization stands.
        const other = known.answer && known.answer.organization !== organization;
        this.noteSession(own, { ...known, offer: undefined, answer: other ? known.answer : { organization, yes: false } });
      }
    }
    this.apply();
    this.emit('changed', []);
    if (later) throw new PaneError(SAVED_PROBLEMS.later, 'Pane Cloud can’t answer right now.', 'Try again in a moment.');
    return failed;
  }

  private asking = false;
  /** A Session deleted at the service from here and saved again since: Agent Farm has to be asked, or the service refuses it. */
  private async askAgain(entries: readonly HistoryEntry[]): Promise<void> {
    const again = entries.find(entry => this.memory.deleted.includes(`${entry.organization}/${entry.id}`));
    if (!again || this.asking || !this.signIn) return;
    const command = this.deps.agentFarm(['history', 'again', again.id]);
    if (!command) return;
    this.asking = true;
    try {
      const code = await new Promise<number | null>((resolve, reject) => {
        spawn(command.executable, command.args, { env: command.env, cwd: command.cwd, stdio: 'ignore', windowsHide: true }).once('error', reject).once('exit', resolve);
      });
      if (code === 0) this.saveMemory({ ...this.memory, deleted: this.memory.deleted.filter(item => item !== `${again.organization}/${again.id}`) });
    } catch (error) {
      console.warn('[Pane Cloud] Agent Farm could not be asked to save a Session again:', reasonOf(error));
    } finally {
      this.asking = false;
    }
  }
}

const cantSave = () => new PaneError('ERR_PANE_CLOUD_OFF', 'This Pane’s Agent Farm can’t save Sessions. Nothing was changed.', 'Update Pane, then try again.');

/** A Session a change would start saving, and where. */
export interface Starting { id: string; to: string }

const sameSessions = (first: readonly string[], second: readonly string[]): boolean => [...first].sort().join() === [...second].sort().join();

const askedName = (session: CloudSession): string => session.archived ? `${session.name} (archived)` : session.name;

/** For the question: a Session the rule saves to `organization` that stays out whatever the person answers. */
function leftOut(session: CloudSession, decision: Decision, organization: string | undefined): NonNullable<PaneCloudAsk['out']> {
  return 'reason' in decision && decision.organization === organization && !decision.held && !decision.ask ? [{ name: askedName(session), reason: decision.reason }] : [];
}

/** Where a Session goes once the person says yes and other computers answered. */
function willSave(decision: Decision): string | undefined {
  return decision.save ?? ('held' in decision && decision.held !== 'member' && (decision.held || decision.ask) ? decision.organization : undefined);
}

/** Written beside it, then renamed, so nobody reads half a file. */
function writeWhole(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, text, { mode: 0o600 });
  fs.renameSync(temporary, file);
}
