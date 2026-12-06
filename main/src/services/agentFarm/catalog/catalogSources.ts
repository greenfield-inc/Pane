import fs from 'fs/promises';
import path from 'path';
import { profileSourcesRecordSchema, sourceKey, type ProfileSourceKind, type ProfileSourceSpec, type ProfileSourcesRecord } from '../../../../../shared/types/profileCatalog';
import { decodeOptionalBoundary } from '../../../../../shared/validation/boundaryDecoder';
import { writeAtomic } from '../profileEditor';
import knownSources from './knownProfileSources.json';

/**
 * Which sources Browse lists (T-164 P-11): (1) Pane's bundle source, greenfield-inc/agent-farm; (2) the
 * known sources Pane ships (knownProfileSources.json, changed by Pane releases); (3) the sources of
 * plugins you installed; (4) sources you added (P-13), kept in `<PANE_DIR>/agent-farm/catalog/sources.json`
 * and synced to your other computers (newest save wins).
 */

export interface KnownSource extends ProfileSourceSpec {
  kind: Extract<ProfileSourceKind, 'pane' | 'known'>;
  /** Profiles Pane recommends from it, `plugin/profile`. */
  recommended?: string[];
}

/** Pane's own list of sources, first the one its bundle comes from. */
export function shippedSources(): KnownSource[] {
  return knownSources.sources.map((source): KnownSource => {
    const known: KnownSource = { repository: source.repository, kind: source.kind === 'pane' ? 'pane' : 'known' };
    if (source.recommended?.length) known.recommended = source.recommended;
    return known;
  });
}

export function sourcesFile(configRoot: string): string {
  return path.join(configRoot, 'catalog', 'sources.json');
}

/** The sources you added, with when and where they were last changed; undefined before the first. */
export async function readSourcesRecord(configRoot: string): Promise<ProfileSourcesRecord | undefined> {
  try { return decodeOptionalBoundary(JSON.parse(await fs.readFile(sourcesFile(configRoot), 'utf8')), profileSourcesRecordSchema); }
  catch { return undefined; }
}

export async function writeSourcesRecord(configRoot: string, record: ProfileSourcesRecord): Promise<void> {
  await fs.mkdir(path.dirname(sourcesFile(configRoot)), { recursive: true });
  await writeAtomic(sourcesFile(configRoot), `${JSON.stringify(record, null, 2)}\n`);
}

/** `sources` without repeats (by key), in order. */
export function uniqueSources<T extends ProfileSourceSpec>(sources: T[]): T[] {
  const seen = new Set<string>();
  return sources.filter(source => {
    const key = sourceKey(source);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
