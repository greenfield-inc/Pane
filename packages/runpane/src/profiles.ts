import { boundary, type BoundarySchema } from './boundaryDecoder';
import type { ParsedArgs } from './commands';
import { invokeDaemon } from './daemonClient';
import { RunpaneError } from './errors';

// `runpane profiles updates|update` (T-164 P-5): profile plugin updates. Pane checks, packs,
// validates and installs; this file shapes requests and output. Refused by Pane while Profiles is off.

interface VersionRef { version?: string; commit?: string }

interface PluginUpdate {
  plugin: string;
  from: VersionRef;
  to: VersionRef & { commit: string };
  changes: Array<{ commit: string; message: string; date?: string }>;
  profiles: string[];
  bundled: boolean;
  source?: string;
  files?: string[];
  skipped: boolean;
  failed?: { commit: string; reason: string; file?: string; at: number };
}

interface UpdateOutcome {
  plugin: string;
  ok: boolean;
  from: VersionRef;
  to: VersionRef;
  profiles: string[];
  reason?: string;
  file?: string;
}

const refSchema: BoundarySchema<VersionRef> = boundary.object({ version: boundary.optional(boundary.string), commit: boundary.optional(boundary.string) });
const outcomeSchema: BoundarySchema<UpdateOutcome> = boundary.object({
  plugin: boundary.string,
  ok: boundary.boolean,
  from: refSchema,
  to: refSchema,
  profiles: boundary.array(boundary.string),
  reason: boundary.optional(boundary.string),
  file: boundary.optional(boundary.string),
});
const updateSchema: BoundarySchema<PluginUpdate> = boundary.object({
  plugin: boundary.string,
  from: refSchema,
  to: boundary.object({ version: boundary.optional(boundary.string), commit: boundary.string }),
  changes: boundary.array(boundary.object({ commit: boundary.string, message: boundary.string, date: boundary.optional(boundary.string) })),
  profiles: boundary.array(boundary.string),
  bundled: boundary.boolean,
  source: boundary.optional(boundary.string),
  files: boundary.optional(boundary.array(boundary.string)),
  skipped: boundary.boolean,
  failed: boundary.optional(boundary.object({ commit: boundary.string, reason: boundary.string, file: boundary.optional(boundary.string), at: boundary.number })),
});
const updatesResultSchema = boundary.object({
  ok: boundary.literal(true),
  checkedAt: boundary.optional(boundary.number),
  checking: boundary.boolean,
  updates: boundary.array(updateSchema),
  pending: boundary.array(boundary.string),
  profiles: boundary.number,
  versions: boundary.jsonObject,
  upstream: boundary.jsonObject,
  running: boundary.optional(boundary.jsonObject),
  lastRun: boundary.optional(boundary.jsonObject),
  notice: boundary.optional(boundary.jsonObject),
});
const updateResultSchema = boundary.object({
  ok: boundary.literal(true),
  kind: boundary.enumeration('update', 'rollback'),
  results: boundary.array(outcomeSchema),
  at: boundary.number,
});

/** A version as people read it: `0.1.12`, else the commit's first 7 characters. */
function versionText(ref: VersionRef): string {
  if (ref.version) return ref.version;
  if (ref.commit) return ref.commit.startsWith('bundle-') ? 'the bundled version' : ref.commit.slice(0, 7);
  return 'unknown';
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** How long ago `at` was, in words. */
function ago(at: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

/** The lines `runpane profiles updates` prints. */
function updatesLines(result: { checkedAt?: number; updates: PluginUpdate[]; profiles: number }, now: number = Date.now()): string[] {
  const lines: string[] = [];
  const checked = result.checkedAt === undefined ? 'Not checked for updates yet.' : `Checked ${ago(result.checkedAt, now)}.`;
  const counted = result.updates.filter(update => !update.skipped);
  lines.push(counted.length ? `Updates for ${plural(result.profiles, 'profile')}. ${checked}` : `Every profile is up to date. ${checked}`);
  for (const update of result.updates) {
    const notes = [
      update.bundled ? 'comes with this Pane' : update.changes.length ? plural(update.changes.length, 'change') : undefined,
      update.profiles.length ? `updates ${update.profiles.join(', ')}` : undefined,
      update.skipped ? 'skipped after a roll back' : undefined,
    ].filter(Boolean).join(' · ');
    lines.push(`  ${update.plugin}  ${versionText(update.from)} → ${versionText(update.to)}${notes ? `  (${notes})` : ''}`);
    if (update.failed) lines.push(`    didn't pass its checks: ${update.failed.reason}${update.failed.file && !update.failed.reason.includes(update.failed.file) ? ` (${update.failed.file})` : ''}`);
  }
  if (counted.length) lines.push('Install one when the person asks: runpane profiles update <plugin> --yes, or --all --yes.');
  return lines;
}

/** The lines `runpane profiles update` prints: "Updated 2 of 3", then why each other one didn't install. */
function updateResultLines(results: UpdateOutcome[]): string[] {
  const updated = results.filter(result => result.ok);
  const lines: string[] = [];
  if (results.length === 1) {
    const [only] = results;
    lines.push(only.ok
      ? `Updated ${only.plugin} to ${versionText(only.to)}. Running Sessions keep ${versionText(only.from)} until they reload their profile.`
      : `${only.plugin} ${versionText(only.to)} wasn't installed: ${only.reason ?? 'it didn\'t pass its checks'}. ${only.plugin} stays on ${versionText(only.from)}.`);
    return lines;
  }
  lines.push(`Updated ${updated.length} of ${results.length}.${updated.length ? ' Running Sessions keep their version until they reload their profile.' : ''}`);
  for (const result of results) {
    lines.push(result.ok
      ? `  ${result.plugin}  ${versionText(result.from)} → ${versionText(result.to)}`
      : `  ${result.plugin}  didn't install ${versionText(result.to)}: ${result.reason ?? 'it didn\'t pass its checks'}`);
  }
  return lines;
}

export async function runProfilesUpdates(parsed: ParsedArgs): Promise<number> {
  const request = parsed.profilesCheck ? { check: true } : {};
  const result = await invokeDaemon('runpane:profiles:updates', [request], updatesResultSchema, { paneDir: parsed.paneDir });
  if (parsed.json) console.log(JSON.stringify(result, null, 2));
  else for (const line of updatesLines(result)) console.log(line);
  return 0;
}

export async function runProfilesUpdate(parsed: ParsedArgs): Promise<number> {
  const plugin = parsed.profilePlugin;
  if (parsed.all && plugin) throw new RunpaneError('PROFILES_UPDATE_INVALID', 'Pass a plugin or --all, not both. Nothing was changed.', 'Run runpane profiles update <plugin> --yes, or runpane profiles update --all --yes.');
  if (!parsed.all && !plugin) throw new RunpaneError('PROFILES_UPDATE_INVALID', 'runpane profiles update needs a plugin name or --all. Nothing was changed.', 'Run runpane profiles updates to see which plugins have updates.');
  // --yes always, a terminal's y/N included: an update installs only when the person asked for it (review).
  if (!parsed.yes) throw new RunpaneError('ERR_RUNPANE_CONFIRMATION_REQUIRED', 'runpane profiles update installs a new version of a plugin, so it needs --yes, given when the person asked for the update. Nothing was changed.', 'Rerun with --yes once the person has asked for it.');
  const request = parsed.all ? { all: true, yes: true } : { plugin, yes: true };
  const result = await invokeDaemon('runpane:profiles:update', [request], updateResultSchema, { paneDir: parsed.paneDir });
  if (parsed.json) console.log(JSON.stringify(result, null, 2));
  else for (const line of updateResultLines(result.results)) console.log(line);
  return result.results.every(outcome => outcome.ok) ? 0 : 1;
}
