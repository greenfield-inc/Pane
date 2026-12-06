import { useEffect, useRef, useState, type RefObject } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { versionLabel, type PluginKeptVersion, type PluginUpdate, type PluginUpdatesState } from '../../../../shared/types/pluginUpdates';
import { isProfilesEnabled, useConfigStore } from '../../stores/configStore';
import { useOrchestrationSessionStore } from '../../stores/orchestrationSessionStore';
import { useProfilesStore } from '../../stores/profilesStore';
import { cn } from '../../utils/cn';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { bannerText, checkedText, keepsText, progressText, runText, sessionsKeepingOld, sessionsUsing, sheetSessionsText, type UpdateSession } from './profileUpdatesText';

/**
 * Profile plugin updates in the renderer (T-164 simplified concept C, states 2–4): the quiet
 * "Checked N min ago" on the Installed heading line, one banner directly under Installed, a 7px dot on each affected row, a quiet dot on the sidebar's Profiles entry, the
 * Update section of an opened profile, and the Update sheet (R4) before anything installs. All of it
 * renders only with the Profiles switch on. Each piece is a view taking props (tested on its own) and
 * a connected wrapper reading the stores.
 */

const QUIET_LINK = 'rounded text-[12px] text-text-tertiary hover:text-text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive';
const TEXT_ACTION = 'rounded text-[12.5px] text-interactive hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive disabled:opacity-50';

type Run = <T>(work: () => Promise<T>) => void;

function useProfilesOn(): boolean {
  return useConfigStore(state => isProfilesEnabled(state.config));
}

/** Follows the updates state while mounted (one listener for every follower). */
function useFollowUpdates(on: boolean): void {
  const followUpdates = useProfilesStore(state => state.followUpdates);
  useEffect(() => (on ? followUpdates() : undefined), [followUpdates, on]);
}

/** A ticking "now" for the quiet Checked line. */
function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** Runs a store call and keeps its error's words for an alert line. */
function useRun(): [string | null, Run] {
  const [error, setError] = useState<string | null>(null);
  const run: Run = work => {
    setError(null);
    work().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)));
  };
  return [error, run];
}

/**
 * A 7px dot in a box that is always there, empty when there is nothing to show, so nothing shifts
 * when it comes or goes (AGENTS.md: swapping indicators share a fixed-size box).
 */
export function DotBox({ shown, label, title, testId }: { shown: boolean; label: string; title?: string; testId: string }) {
  return (
    <span className="flex h-3 w-3 shrink-0 items-center justify-center" data-testid={testId} data-pending={shown ? 'true' : 'false'}>
      {shown && <span className="h-[7px] w-[7px] rounded-full bg-interactive" title={title} />}
      {shown && label && <span className="sr-only">{label}</span>}
    </span>
  );
}

/** The dot on a profile row whose plugin has an update. */
export function UpdateDot({ plugin }: { plugin: string }) {
  const on = useProfilesOn();
  const pending = useProfilesStore(state => state.updates?.pending.includes(plugin) === true);
  const failed = useProfilesStore(state => state.updates?.updates.some(update => update.plugin === plugin && !!update.failed) === true);
  if (!on) return null;
  return <DotBox shown={pending} label="Update available" title={failed ? 'An update is available, but it didn’t pass its checks' : 'Update available'} testId={`profile-update-dot-${plugin}`} />;
}

/** The sidebar's quiet dot on Profiles (no count). It follows the updates state while shown. */
export function ProfilesUpdatesDot() {
  const on = useProfilesOn();
  useFollowUpdates(on);
  const pending = useProfilesStore(state => (state.updates?.pending.length ?? 0) > 0);
  return <DotBox shown={on && pending} label="Updates available" testId="profiles-updates-dot" />;
}

/** One commit line of "what's new". */
function ChangeLine({ change }: { change: PluginUpdate['changes'][number] }) {
  const date = change.date ? new Date(change.date) : undefined;
  return (
    <li className="flex min-w-0 gap-2 text-[12.5px]">
      <span className="min-w-0 flex-1 truncate text-text-primary">{change.message}</span>
      <span className="shrink-0 font-mono text-[11.5px] text-text-tertiary">{change.commit.slice(0, 7)}</span>
      {date && !Number.isNaN(date.getTime()) && <span className="shrink-0 text-text-tertiary">{date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>}
    </li>
  );
}

export interface UpdatesBannerViewProps {
  updates: PluginUpdatesState | null;
  sessions: readonly UpdateSession[];
  error?: string | null;
  onUpdateAll: (plugins: string[]) => void;
  onDismissResult: () => void;
  onDismissNotice: () => void;
  onReload: (sessions: UpdateSession[]) => void;
}

/** The quiet "Checked N min ago" at the right of the Installed heading (states 2 and 3); a click checks now. */
export function UpdatesCheckedView({ updates, now, onCheck }: { updates: PluginUpdatesState | null; now: number; onCheck: () => void }) {
  return (
    <button type="button" className={cn(QUIET_LINK, 'font-normal')} data-testid="profiles-updates-checked" disabled={updates?.checking === true} onClick={onCheck} title="Check every source for updates now. Nothing installs until you press Update.">
      {checkedText(updates, now)}
    </button>
  );
}

/** The Checked line, connected. */
export function UpdatesChecked() {
  const on = useProfilesOn();
  useFollowUpdates(on);
  const updates = useProfilesStore(state => state.updates);
  const checkUpdates = useProfilesStore(state => state.checkUpdates);
  const now = useNow();
  const [error, run] = useRun();
  if (!on) return null;
  return (
    <span className="ml-auto flex items-center gap-2">
      {error && <span role="alert" className="text-[12px] font-normal text-status-error">{error}</span>}
      <UpdatesCheckedView updates={updates} now={now} onCheck={() => run(checkUpdates)} />
    </span>
  );
}

/**
 * Directly under Installed: the greenfield reinstall notice, the progress line while an update runs,
 * else the last run's result line, and the one banner "Updates for N profiles · Update all".
 */
export function UpdatesBannerView({ updates, sessions, error, onUpdateAll, onDismissResult, onDismissNotice, onReload }: UpdatesBannerViewProps) {
  const [details, setDetails] = useState(false);
  const run = updates?.lastRun;
  const failed = run?.results.filter(result => !result.ok) ?? [];
  const keeping = run ? sessionsKeepingOld(sessions, run.results.flatMap(result => (result.ok ? [result.plugin] : []))) : [];
  const pending = new Set(updates?.pending ?? []);
  const due = updates?.updates.filter(update => pending.has(update.plugin) && !update.failed) ?? [];
  const notice = updates?.notice;
  return (
    <div className="px-2 pt-1 empty:hidden" data-testid="profiles-updates">
      {notice && (
        <div role="status" data-testid="profiles-reinstall-notice" className="mb-3 flex items-start gap-3 rounded-md border border-status-warning/40 bg-status-warning/10 px-4 py-3 text-[13px] text-text-primary">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-status-warning" aria-hidden="true" />
          <p className="min-w-0 flex-1">
            Pane reinstalled {notice.plugin}{notice.to ? ` ${notice.to}` : ''}, which ships with it, because {notice.from ? `${notice.from} ` : 'the copy here '}no longer passed this Agent Farm’s checks: {notice.reason}.
          </p>
          <button type="button" aria-label={`Dismiss the notice about ${notice.plugin}`} title="Dismiss" data-testid="profiles-reinstall-dismiss" onClick={onDismissNotice}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-tertiary hover:bg-surface-tertiary focus:outline-none focus-visible:ring-2 focus-visible:ring-interactive">
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
      {updates?.running && <div role="status" className="mb-3 rounded-md bg-surface-secondary px-4 py-2.5 text-[13px] text-text-secondary" data-testid="profiles-updates-progress">{progressText(updates.running)}</div>}
      {!updates?.running && run && (
        <div role="status" data-testid="profiles-update-result" className={cn('mb-3 rounded-md px-4 py-2.5 text-[13px] text-text-primary', failed.length ? 'bg-status-warning/10' : 'bg-surface-secondary')}>
          <div className="flex items-center gap-3">
            <p className="min-w-0 flex-1">
              <span data-testid="profiles-update-result-text">{runText(run)}</span>
              {/* Two sentences (QA F-4): runText ends with its own period. */}
              {keeping.length > 0 && <span data-testid="profiles-update-result-keeps"> {keepsText(keeping)}</span>}
            </p>
            {failed.length > 0 && <button type="button" className={TEXT_ACTION} data-testid="profiles-update-result-details" aria-expanded={details} onClick={() => setDetails(!details)}>Details</button>}
            {keeping.length > 0 && <Button size="sm" variant="secondary" data-testid="profiles-update-result-reload" onClick={() => onReload(keeping)}>Reload</Button>}
            <button type="button" className={QUIET_LINK} data-testid="profiles-update-result-dismiss" onClick={onDismissResult}>Dismiss</button>
          </div>
          {details && (
            <ul className="mt-2 space-y-1 text-[12.5px] text-text-secondary" data-testid="profiles-update-result-reasons">
              {failed.map(result => (
                <li key={result.plugin}>
                  <span className="font-medium text-text-primary">{result.plugin} {versionLabel(result.to)}</span>
                  {result.file && <span className="font-mono text-[12px]"> · {result.file}</span>}
                  {result.reason && <span>: {result.reason}</span>}
                </li>
              ))}
              <li className="text-text-tertiary">Pane tries again only when the source changes. Nothing else changed.</li>
            </ul>
          )}
        </div>
      )}
      {!updates?.running && updates && updates.profiles > 0 && (
        <div className="mb-3 flex items-center gap-3 rounded-md bg-surface-secondary px-4 py-2.5 text-[13px]" data-testid="profiles-updates-banner">
          <DotBox shown label="" testId="profiles-updates-banner-dot" />
          <span className="min-w-0 flex-1 text-text-primary" data-testid="profiles-updates-banner-text">{bannerText(updates.profiles)}</span>
          <button type="button" className={TEXT_ACTION} data-testid="profiles-update-all" disabled={!due.length} title={due.length ? undefined : 'Every update left failed its checks; Pane tries again when the source changes'} onClick={() => onUpdateAll(due.map(update => update.plugin))}>Update all</button>
        </div>
      )}
      {error && <p role="alert" className="mb-2 px-2 text-[12.5px] text-status-error">{error}</p>}
    </div>
  );
}

/** The banner, connected: reads the updates and Sessions, opens the Update sheet before Update all. */
export function UpdatesBanner() {
  const on = useProfilesOn();
  useFollowUpdates(on);
  const updates = useProfilesStore(state => state.updates);
  const dismissResult = useProfilesStore(state => state.dismissUpdateResult);
  const dismissNotice = useProfilesStore(state => state.dismissUpdateNotice);
  const sessions = useOrchestrationSessionStore(state => state.sessions);
  const reloadProfile = useOrchestrationSessionStore(state => state.reloadProfile);
  const [sheet, setSheet] = useState<string[] | null>(null);
  const [error, run] = useRun();
  if (!on) return null;
  return (
    <>
      <UpdatesBannerView
        updates={updates}
        sessions={sessions}
        error={error}
        onUpdateAll={setSheet}
        onDismissResult={() => run(dismissResult)}
        onDismissNotice={() => run(dismissNotice)}
        onReload={keeping => run(() => Promise.all(keeping.map(session => reloadProfile(session.id))))}
      />
      {sheet && <UpdateSheet plugins={sheet} all onClose={() => setSheet(null)} />}
    </>
  );
}

export interface ProfileUpdateSectionViewProps {
  profile: string;
  update?: PluginUpdate;
  versions?: PluginKeptVersion[];
  busy: boolean;
  error?: string | null;
  onUpdate: () => void;
  onRollback: () => void;
}

function keptLabel(version: PluginKeptVersion): string {
  return version.version === 'unknown' ? version.commit.slice(0, 7) : version.version;
}

/**
 * The opened profile's Update section (state 4): Update to the new version, what's new, the profiles
 * that update with it, a failed check's warning, "Update anyway" for a skipped version, and the
 * versions kept here with Roll back.
 */
export function ProfileUpdateSectionView({ profile, update, versions, busy, error, onUpdate, onRollback }: ProfileUpdateSectionViewProps) {
  if (!update && !(versions && versions.length > 1)) return null;
  const inUse = versions?.find(version => version.inUse);
  // As main picks it: the newest kept version installed before the one in use.
  const previous = versions?.find(version => !version.inUse && !version.skipped && (!inUse || version.installedAt < inUse.installedAt));
  const others = update?.profiles.filter(name => name !== profile) ?? [];
  return (
    <section className="shrink-0 border-b border-border-primary px-5 py-3 text-[13px]" data-testid="profile-update-section">
      {update && (
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className="font-medium text-text-primary" data-testid="profile-update-title">
              {update.skipped ? `${versionLabel(update.to)} is skipped` : `Update to ${versionLabel(update.to)}`}
              <span className="ml-2 font-normal text-text-tertiary">from {versionLabel(update.from)}{update.bundled ? ' · comes with this Pane' : ''}</span>
            </p>
            {update.failed && (
              <p className="mt-1 flex items-start gap-1.5 text-status-warning" data-testid="profile-update-failed">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{versionLabel(update.to)} didn’t pass its checks{update.failed.file ? ` (${update.failed.file})` : ''}: {update.failed.reason}</span>
              </p>
            )}
            {update.changes.length > 0 && (
              <ul className="mt-2 space-y-0.5" aria-label="What’s new" data-testid="profile-update-changes">
                {update.changes.map(change => <ChangeLine key={change.commit} change={change} />)}
              </ul>
            )}
            {others.length > 0 && <p className="mt-2 text-[12.5px] text-text-secondary" data-testid="profile-update-with">Updates with it: {others.join(', ')}</p>}
          </div>
          {update.skipped
            ? <button type="button" className={TEXT_ACTION} data-testid="profile-update-anyway" disabled={busy || !!update.failed} onClick={onUpdate}>Update to {versionLabel(update.to)} anyway</button>
            : <Button size="sm" variant="primary" data-testid="profile-update" disabled={busy || !!update.failed} title={update.failed ? 'This version didn’t pass its checks; Pane tries again when its source changes' : undefined} onClick={onUpdate}>Update</Button>}
        </div>
      )}
      {versions && versions.length > 1 && (
        <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-text-tertiary', update && 'mt-2')} data-testid="profile-update-versions">
          <span>On this computer:</span>
          {versions.map(version => <span key={version.commit}>{keptLabel(version)}{version.inUse ? ' · in use' : version.skipped ? ' · skipped' : ''}</span>)}
          {previous && <button type="button" className={TEXT_ACTION} data-testid="profile-rollback" disabled={busy} onClick={onRollback}>Roll back to {keptLabel(previous)}</button>}
        </div>
      )}
      {error && <p role="alert" className="mt-1 text-[12.5px] text-status-error">{error}</p>}
    </section>
  );
}

/** The Update section, connected. */
export function ProfileUpdateSection({ plugin, profile }: { plugin: string; profile: string }) {
  const on = useProfilesOn();
  useFollowUpdates(on);
  const update = useProfilesStore(state => state.updates?.updates.find(entry => entry.plugin === plugin));
  const versions = useProfilesStore(state => state.updates?.versions[plugin]);
  const busy = useProfilesStore(state => !!state.updates?.running);
  const rollback = useProfilesStore(state => state.rollback);
  const [sheet, setSheet] = useState(false);
  const [error, run] = useRun();
  if (!on) return null;
  return (
    <>
      <ProfileUpdateSectionView profile={profile} update={update} versions={versions} busy={busy} error={error} onUpdate={() => setSheet(true)} onRollback={() => run(() => rollback(plugin))} />
      {sheet && update && <UpdateSheet plugins={[plugin]} onClose={() => setSheet(false)} />}
    </>
  );
}

export interface UpdateSheetContentProps {
  updates: PluginUpdate[];
  sessions: readonly UpdateSession[];
  all: boolean;
  working: boolean;
  error: string | null;
  confirmRef?: RefObject<HTMLButtonElement | null>;
  onCancel: () => void;
  onConfirm: () => void;
}

function updateSheetTitle(updates: PluginUpdate[], all: boolean): string {
  if (!all && updates.length === 1) return `Update ${updates[0].plugin} to ${versionLabel(updates[0].to)}?`;
  return `Update ${updates.length} plugin${updates.length === 1 ? '' : 's'}?`;
}

/** The files an update changes, behind Show files (R4). */
function ChangedFiles({ plugin, files }: { plugin: string; files: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1.5">
      <button type="button" className={TEXT_ACTION} aria-expanded={open} data-testid={`profiles-update-sheet-files-${plugin}`} onClick={() => setOpen(!open)}>
        {open ? 'Hide files' : `Show files (${files.length})`}
      </button>
      {open && (
        <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto font-mono text-[11.5px] text-text-secondary" aria-label={`Files ${plugin}'s update changes`}>
          {files.map(file => <li key={file} className="truncate">{file}</li>)}
        </ul>
      )}
    </div>
  );
}

/** The sheet's words (R4): where it comes from, from → to, the commits and files, the running Sessions that keep their version, and Roll back. */
export function UpdateSheetContent({ updates, sessions, all, working, error, confirmRef, onCancel, onConfirm }: UpdateSheetContentProps) {
  const using = sessionsUsing(sessions, updates.map(update => update.plugin));
  const single = !all && updates.length === 1 ? updates[0] : undefined;
  const fromOf = new Map(updates.map(update => [update.plugin, versionLabel(update.from)]));
  return (
    <div className="p-6 pt-2" data-testid="profiles-update-sheet">
      <h3 className="mb-3 text-lg font-medium text-text-primary">{updateSheetTitle(updates, all)}</h3>
      {updates.map(entry => (
        <div key={entry.plugin} className="mb-3" data-testid={`profiles-update-sheet-${entry.plugin}`}>
          <p className="text-[13px] text-text-secondary">
            {!single && <span className="font-medium text-text-primary">{entry.plugin} </span>}
            {versionLabel(entry.from)}{entry.from.commit && !entry.bundled ? ` (${entry.from.commit.slice(0, 7)})` : ''} → {versionLabel(entry.to)}{entry.bundled ? '' : ` (${entry.to.commit.slice(0, 7)})`}
            {entry.bundled ? ' · comes with this Pane' : ` · ${entry.changes.length} change${entry.changes.length === 1 ? '' : 's'}`}
            {entry.profiles.length > 0 && ` · ${entry.profiles.length} profile${entry.profiles.length === 1 ? '' : 's'}`}
          </p>
          {entry.source && <p className="mt-0.5 truncate text-[12px] text-text-tertiary" data-testid={`profiles-update-sheet-source-${entry.plugin}`} title={entry.source}>From {entry.source}</p>}
          {entry.changes.length > 0 && <ul className="mt-1.5 space-y-0.5">{entry.changes.slice(0, single ? 20 : 5).map(change => <ChangeLine key={change.commit} change={change} />)}</ul>}
          {entry.files && entry.files.length > 0 && <ChangedFiles plugin={entry.plugin} files={entry.files} />}
        </div>
      ))}
      <p className="mb-2 text-[13px] text-text-secondary">Pane checks the new version before installing it. If a check fails, nothing changes.</p>
      {using.length > 0 && (
        <p className="mb-2 text-[13px] text-text-secondary" data-testid="profiles-update-sheet-sessions">
          {sheetSessionsText(using, plugin => fromOf.get(plugin))}
        </p>
      )}
      <p className="mb-4 text-[13px] text-text-secondary">
        {single ? `You can roll back to ${versionLabel(single.from)} afterwards.` : 'They install one at a time; one that fails doesn’t stop the rest. You can roll back each afterwards.'}
      </p>
      {error && <p role="alert" className="mb-3 text-[13px] text-status-error">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button ref={confirmRef} variant="primary" data-testid="profiles-update-sheet-confirm" disabled={working || !updates.length} onClick={onConfirm}>{working ? 'Updating…' : 'Update'}</Button>
      </div>
    </div>
  );
}

/** The Update sheet (R4), before anything installs. Update all lists each plugin. */
function UpdateSheet({ plugins, all = false, onClose }: { plugins: string[]; all?: boolean; onClose: () => void }) {
  const known = useProfilesStore(state => state.updates?.updates);
  const update = useProfilesStore(state => state.update);
  const updateAll = useProfilesStore(state => state.updateAll);
  const sessions = useOrchestrationSessionStore(state => state.sessions);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const chosen = new Set(plugins);
  const updates = (known ?? []).filter(entry => chosen.has(entry.plugin));
  const confirm = () => {
    setError(null);
    setWorking(true);
    // Exactly what the sheet shows: each plugin at the commit it lists (review).
    (!all && updates.length === 1 ? update(updates[0].plugin, updates[0].to.commit) : updateAll(updates.map(entry => ({ plugin: entry.plugin, commit: entry.to.commit }))))
      .then(() => onClose())
      .catch((cause: unknown) => { setError(cause instanceof Error ? cause.message : String(cause)); setWorking(false); });
  };
  return (
    <Modal isOpen onClose={onClose} size="md" ariaLabel={updateSheetTitle(updates, all)} initialFocusRef={confirmRef}>
      <UpdateSheetContent updates={updates} sessions={sessions} all={all} working={working} error={error} confirmRef={confirmRef} onCancel={onClose} onConfirm={confirm} />
    </Modal>
  );
}
