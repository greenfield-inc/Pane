import { versionLabel, type PluginUpdateRun, type PluginUpdatesState, type PluginUpdateStep } from '../../../../shared/types/pluginUpdates';

/**
 * The words of profile plugin updates (T-164 simplified concept C, states 2–4): the banner, the
 * quiet "Checked N min ago" line, the progress and result lines, and the Reload label (R18).
 */

/** A Session as these lines need it. */
export interface UpdateSession {
  id: string;
  name: string;
  archived?: boolean;
  agentProfileChanged?: true;
  agentProfile?: { ref: string };
}

function plural(count: number, one: string, many: string = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** "Updates for 3 profiles". */
export function bannerText(profiles: number): string {
  return `Updates for ${plural(profiles, 'profile')}`;
}

/** The quiet line under Installed: when Pane last reached the sources, or that it is checking. */
export function checkedText(state: Pick<PluginUpdatesState, 'checkedAt' | 'checking'> | null, now: number): string {
  if (state?.checking) return 'Checking…';
  if (state?.checkedAt === undefined) return 'Not checked yet';
  const minutes = Math.max(0, Math.floor((now - state.checkedAt) / 60_000));
  if (minutes < 1) return 'Checked just now';
  if (minutes < 60) return `Checked ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Checked ${hours} h ago`;
  return `Checked ${plural(Math.floor(hours / 24), 'day')} ago`;
}

const STEP_WORDS = { fetch: 'fetching', pack: 'packing', validate: 'checking', install: 'installing' } satisfies Record<PluginUpdateStep, string>;

/** "Updating orchestra… (2 of 3) · checking". */
export function progressText(running: NonNullable<PluginUpdatesState['running']>): string {
  const place = running.total > 1 ? ` (${running.index} of ${running.total})` : '';
  return `Updating ${running.plugin}…${place} · ${STEP_WORDS[running.step]}`;
}

function names(list: string[]): string {
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** The result line after an Update, Update all or Roll back (state 3). */
export function runText(run: PluginUpdateRun): string {
  const ok = run.results.filter(result => result.ok);
  const failed = run.results.filter(result => !result.ok);
  if (run.kind === 'rollback') {
    const [result] = run.results;
    if (!result) return '';
    return result.ok
      ? `Rolled back ${result.plugin} to ${versionLabel(result.to)}. ${versionLabel(result.from)} is skipped until a newer version comes out.`
      : `${result.plugin} wasn't rolled back: ${result.reason ?? 'it didn\'t install'}.`;
  }
  if (!failed.length) {
    const profiles = ok.reduce((sum, result) => sum + result.profiles.length, 0);
    return `Updated ${plural(profiles, 'profile')}.`;
  }
  if (run.results.length === 1) {
    const [result] = failed;
    return `${result.plugin} ${versionLabel(result.to)} didn't pass its checks, so it wasn't installed: you're still on ${versionLabel(result.from)}, which works.`;
  }
  return `Updated ${ok.length} of ${run.results.length} · ${names(failed.map(result => result.plugin))} didn't pass ${failed.length === 1 ? 'its' : 'their'} checks.`;
}

/** The plugin a profile ref belongs to. */
function pluginOfRef(ref: string): string {
  return ref.split(':')[0].split('/')[0];
}

/** Sessions still on an old version of one of `plugins` (their profile changed since they took it). */
export function sessionsKeepingOld(sessions: readonly UpdateSession[], plugins: readonly string[]): UpdateSession[] {
  const chosen = new Set(plugins);
  return sessions.filter(session => !session.archived && session.agentProfileChanged && session.agentProfile && chosen.has(pluginOfRef(session.agentProfile.ref)));
}

/** Running Sessions that use one of `plugins`' profiles, which keep their version through an update. */
export function sessionsUsing(sessions: readonly UpdateSession[], plugins: readonly string[]): UpdateSession[] {
  const chosen = new Set(plugins);
  return sessions.filter(session => !session.archived && session.agentProfile && chosen.has(pluginOfRef(session.agentProfile.ref)));
}

/**
 * The Update sheet's line about running Sessions (R4): they keep the version they started with,
 * named when it is one version ("1 running Session (Nightly overseer) keeps 0.1.10 until you reload it.").
 */
export function sheetSessionsText(sessions: readonly UpdateSession[], fromOf: (plugin: string) => string | undefined): string {
  if (!sessions.length) return '';
  const versions = new Set(sessions.map(session => (session.agentProfile ? fromOf(pluginOfRef(session.agentProfile.ref)) : undefined)));
  const [only] = versions;
  const one = versions.size === 1 && only !== undefined ? only : undefined;
  if (sessions.length === 1) return `1 running Session (${sessions[0].name}) keeps ${one ?? 'its version'} until you reload it.`;
  return `${sessions.length} running Sessions (${sessions.map(session => session.name).join(', ')}) keep ${one ?? 'their versions'} until you reload them.`;
}

/** "Nightly overseer keeps its old version until you reload it." */
export function keepsText(sessions: readonly UpdateSession[]): string {
  if (!sessions.length) return '';
  if (sessions.length === 1) return `${sessions[0].name} keeps its old version until you reload it.`;
  if (sessions.length <= 3) return `${names(sessions.map(session => session.name))} keep their old version until you reload them.`;
  return `${sessions.length} Sessions keep their old version until you reload them.`;
}

/**
 * Reload profile's label (R18): names the version the reload takes, "Reload profile orchestra
 * 0.1.12", when the Session's profile changed and Pane knows the plugin's version in use.
 */
export function reloadLabel(session: Pick<UpdateSession, 'agentProfileChanged' | 'agentProfile'> | undefined, updates: Pick<PluginUpdatesState, 'versions'> | null, profilesOn: boolean): string {
  if (!profilesOn || !session?.agentProfileChanged || !session.agentProfile || !updates) return 'Reload profile';
  const plugin = pluginOfRef(session.agentProfile.ref);
  const inUse = updates.versions[plugin]?.find(version => version.inUse);
  return inUse && inUse.version !== 'unknown' ? `Reload profile ${plugin} ${inUse.version}` : 'Reload profile';
}
