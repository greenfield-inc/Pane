import { PaneError } from '../../../../shared/paneError';
import { RETIRED_AGENT_FARM_PLUGINS } from './bundledAgentFarm';

/**
 * The profile names Agent Farm 0.3.0 retired (D-510), the one list Pane keeps of them: every
 * dcouple and bigbrain profile (RETIRED_AGENT_FARM_PLUGINS), and greenfield 0.0.46's profiles other
 * than the three greenfield 0.1.0 keeps. Some of these are greenfield agents now, which 0.3.0 still
 * runs; Pane only explains the name when Agent Farm says it can't find it.
 */
const RETIRED_GREENFIELD_PROFILES = [
  'audits', 'bug-reporter', 'code-smell-fixes', 'customer-insights-loop', 'free-range', 'implementer',
  'planner', 'product-researcher', 'qa-and-fix', 'reviewer', 'simplify-and-refactor', 'ui-polish',
] as const;

/** greenfield 0.1.0's profiles, which replace the retired ones. */
const CURRENT_GREENFIELD_PROFILES = ['orchestrator', 'business', 'seo'] as const;

/** Whether `ref` (`plugin/name`, with or without `:variant`) is a name Agent Farm 0.3.0 retired. */
export function isRetiredProfile(ref: string): boolean {
  const [plugin, name] = (ref.split(':')[0] ?? '').split('/');
  if (!plugin || !name) return false;
  const retiredPlugins: readonly string[] = RETIRED_AGENT_FARM_PLUGINS;
  const retiredNames: readonly string[] = RETIRED_GREENFIELD_PROFILES;
  return retiredPlugins.includes(plugin) || (plugin === 'greenfield' && retiredNames.includes(name));
}

/** Agent Farm's "not found" for a profile: an unknown name in a plugin, or a plugin that isn't installed. */
const NOT_FOUND = /has no profile or agent named|Missing plugin \S+ required by/i;

/**
 * The clear error for a retired name (D-510) that Agent Farm can't find; undefined for a name that
 * isn't retired. Only for a name already known to be missing: a dcouple plugin made here still runs.
 */
export function retiredProfileError(ref: string): PaneError | undefined {
  if (!isRetiredProfile(ref)) return undefined;
  const current = CURRENT_GREENFIELD_PROFILES.map(name => `greenfield/${name}`);
  return new PaneError(
    'AGENT_FARM_PROFILE_RETIRED',
    `${ref.split(':')[0]} was retired in Agent Farm 0.3.0, so it can't start. The profiles now are ${current.slice(0, -1).join(', ')} and ${current.at(-1)}.`,
    'Pick one of those in Create New, or edit the saved command to use one.',
  );
}

/** The retired-name error when Agent Farm's own failure for `ref` is its "not found"; undefined otherwise. */
export function retiredProfileFailure(ref: string, failure: string): PaneError | undefined {
  return NOT_FOUND.test(failure) ? retiredProfileError(ref) : undefined;
}
