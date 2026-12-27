import { PaneError } from '../../../shared/paneError';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { loginSitesProblem, paneSecretKey, paneSecretReferenceProblem } from '../../../shared/types/paneSecrets';

/** The value of a secret kept to some groups, as it is stored; `sites` when it is also kept to its website. */
interface LimitedValue {
  value: string;
  sites?: string[];
}

type LimitedContent = LimitedValue | { reference: string; sites?: string[] };

const storedSchema = boundary.object({ value: boundary.nonEmptyString, sites: boundary.optional(boundary.array(boundary.string)) });
const syncedSchema = boundary.object({
  groups: boundary.array(boundary.nonEmptyString),
  value: boundary.optional(boundary.nonEmptyString),
  reference: boundary.optional(boundary.nonEmptyString),
  sites: boundary.optional(boundary.array(boundary.string)),
});

/** `text` as `schema` reads it, or null when it isn't text Pane wrote. Never throws, so no error carries the text. */
function decoded<T extends { sites?: string[] }>(text: string, schema: Parameters<typeof decodeBoundary<T>>[1]): T | null {
  try {
    const read = decodeBoundary(JSON.parse(text), schema);
    return read.sites && loginSitesProblem(read.sites) ? null : read;
  } catch {
    return null;
  }
}

export function encodeLimited({ value, sites }: LimitedValue): string {
  return JSON.stringify({ value, sites });
}

export function decodeLimited(text: string): LimitedValue | null {
  return decoded(text, storedSchema);
}

/** How a limited secret syncs: the groups and the value travel together, so neither arrives without the other. */
export function encodeLimitedForSync(content: LimitedContent, groups: readonly string[]): string {
  return JSON.stringify({ groups, ...content });
}

export function decodeLimitedFromSync(text: string): { groups: string[]; content: LimitedContent } | null {
  const read = decoded(text, syncedSchema);
  if (!read) return null;
  const { groups, value, reference, sites } = read;
  const kept = sites && { sites };
  if (reference !== undefined) return value === undefined && !paneSecretReferenceProblem(reference) ? { groups, content: { reference, ...kept } } : null;
  return value === undefined ? null : { groups, content: { value, ...kept } };
}

export function secretIsLimited(project: string, name: string): PaneError {
  return new PaneError(
    'SECRET_IS_LIMITED',
    `${paneSecretKey(project, name)} works only in some Session Groups, so only the person deletes it. Nothing was changed.`,
    'Ask the person to delete it in Settings → Secrets.',
  );
}
