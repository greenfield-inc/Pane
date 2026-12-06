import yaml from 'js-yaml';
import { boundary, decodeOptionalBoundary, type JsonObject } from '../../../../../shared/validation/boundaryDecoder';

/**
 * YAML from a source Pane doesn't control (a profile, an agent's front-matter, plugin.yaml), read
 * under a budget (#1916 review): a file over `MAX_SOURCE_YAML_BYTES`, or one with more aliases than
 * `MAX_YAML_ALIASES`, isn't parsed, so a "billion laughs" file can't make main expand it. Agent Farm's
 * own files use no aliases at all.
 */
export const MAX_SOURCE_YAML_BYTES = 256 * 1024;
const MAX_YAML_ALIASES = 16;
/** An alias (`*name`) where a value can start: after `: `, `- `, `[`, `{` or `,`, or at a line's start. */
const ALIAS = /(?:^|[\s[{,:-])\*[^\s,[\]{}]+/gm;

/** Why a source's YAML isn't parsed, or undefined when it may be. */
export function yamlBudgetProblem(text: string): string | undefined {
  if (Buffer.byteLength(text, 'utf8') > MAX_SOURCE_YAML_BYTES) return `it is over ${MAX_SOURCE_YAML_BYTES / 1024} KB`;
  if ((text.match(ALIAS)?.length ?? 0) > MAX_YAML_ALIASES) return `it has more than ${MAX_YAML_ALIASES} YAML aliases`;
  return undefined;
}

/** A source's YAML as an object, or undefined when it is over budget, isn't YAML, or isn't a mapping. */
export function boundedYamlObject(text: string): JsonObject | undefined {
  if (yamlBudgetProblem(text)) return undefined;
  try { return decodeOptionalBoundary(yaml.load(text), boundary.jsonObject); }
  catch { return undefined; }
}
