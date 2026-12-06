import yaml from 'js-yaml';
import { reasonOf } from '../../../../../shared/paneError';
import { boundary, decodeOptionalBoundary, type JsonObject } from '../../../../../shared/validation/boundaryDecoder';

/**
 * YAML from a source Pane doesn't control (a profile, an agent's front-matter, plugin.yaml), read
 * under a budget (#1916 review): a file over `MAX_SOURCE_YAML_BYTES`, or one with more aliases than
 * `MAX_YAML_ALIASES`, isn't parsed, and a parsed file is walked (every alias counted again where it is
 * used) before anything copies it: one that expands past `MAX_YAML_NODES` values is refused, so a
 * "billion laughs" file can't make main expand it. Agent Farm's own files use no aliases at all.
 */
export const MAX_SOURCE_YAML_BYTES = 256 * 1024;
const MAX_YAML_ALIASES = 16;
/** The most values a parsed file may expand to; a large profile or plugin.yaml has a few hundred. */
const MAX_YAML_NODES = 20_000;
/** An alias (`*name`) where a value can start: after `: `, `- `, `[`, `{` or `,`, or at a line's start. */
const ALIAS = /(?:^|[\s[{,:-])\*[^\s,[\]{}]+/gm;

/** Why a source's YAML isn't parsed, or undefined when its text may be. */
function textProblem(text: string): string | undefined {
  if (Buffer.byteLength(text, 'utf8') > MAX_SOURCE_YAML_BYTES) return `it is over ${MAX_SOURCE_YAML_BYTES / 1024} KB`;
  if ((text.match(ALIAS)?.length ?? 0) > MAX_YAML_ALIASES) return `it has more than ${MAX_YAML_ALIASES} YAML aliases`;
  return undefined;
}

/** A source's YAML as a mapping, or why it isn't one Pane reads: over a budget, not YAML, or not a mapping. */
export function parseSourceYaml(text: string): { data: JsonObject } | { problem: string } {
  const before = textProblem(text);
  if (before) return { problem: before };
  let parsed: ReturnType<typeof yaml.load>;
  try { parsed = yaml.load(text); }
  catch (error) { return { problem: `it isn't YAML (${reasonOf(error)})` }; }
  // js-yaml shares one value for every use of an alias; copying it would visit each use. Count them all
  // first, charging each value before it is queued (never a whole collection at once), so the walk itself
  // stops at the budget however wide a list or mapping is (#1916 review).
  const overBudget = { problem: `it expands to more than ${MAX_YAML_NODES} values` };
  const pending: ReturnType<typeof yaml.load>[] = [parsed];
  let nodes = 1;
  while (pending.length) {
    const value = pending.pop();
    const children = Array.isArray(value) ? value : value instanceof Object ? Object.values(value) : [];
    for (const child of children) {
      nodes += 1;
      if (nodes > MAX_YAML_NODES) return overBudget;
      pending.push(child);
    }
  }
  const data = decodeOptionalBoundary(parsed, boundary.jsonObject);
  return data ? { data } : { problem: 'it isn\'t a mapping of fields' };
}

/** A source's YAML as an object, or undefined when it is over budget, isn't YAML, or isn't a mapping. */
export function boundedYamlObject(text: string): JsonObject | undefined {
  const parsed = parseSourceYaml(text);
  return 'data' in parsed ? parsed.data : undefined;
}
