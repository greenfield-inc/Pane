import { randomBytes } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { pluginMigrationNoticeSchema, type PluginMigrationMove, type PluginMigrationNotice } from '../../../../shared/types/pluginManagement';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';

/**
 * The management pass's own record (T-164 P-15), `<PANE_DIR>/agent-farm/plugin-management.json`:
 * when the first pass ran, so a second pass leaves no new notice, and the "moved to Mine" notice
 * until you dismiss it.
 */
const STATE_FILE = 'plugin-management.json';

/** The first pass's record: when it ran, and its notice until you dismiss it. */
interface MigrationState {
  version: 1;
  migratedAt: number;
  notice?: PluginMigrationNotice;
  dismissed?: boolean;
}

const migrationStateSchema = boundary.object({
  version: boundary.literal(1),
  migratedAt: boundary.number,
  notice: boundary.optional(pluginMigrationNoticeSchema),
  dismissed: boundary.optional(boundary.boolean),
});

async function readMigrationState(configRoot: string): Promise<MigrationState | undefined> {
  try { return decodeOptionalBoundary(JSON.parse(await fs.readFile(path.join(configRoot, STATE_FILE), 'utf8')), migrationStateSchema); }
  catch { return undefined; }
}

async function writeMigrationState(configRoot: string, state: MigrationState): Promise<void> {
  const file = path.join(configRoot, STATE_FILE);
  const temporary = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`);
  await fs.rename(temporary, file);
}

/** Whether the first pass already ran here, so a plugin classified now is news for no notice. */
export async function migrationRan(configRoot: string): Promise<boolean> {
  return (await readMigrationState(configRoot)) !== undefined;
}

/** Records the first pass, with its notice when it moved any plugin to Mine. */
export async function recordMigration(configRoot: string, moved: PluginMigrationMove[], now: number): Promise<void> {
  const state: MigrationState = { version: 1, migratedAt: now };
  if (moved.length) state.notice = { moved };
  await writeMigrationState(configRoot, state);
}

/** The "moved to Mine" notice, until it is dismissed. */
export async function pendingMigrationNotice(configRoot: string): Promise<PluginMigrationNotice | undefined> {
  const state = await readMigrationState(configRoot);
  return state?.notice && !state.dismissed ? state.notice : undefined;
}

export async function dismissMigrationNotice(configRoot: string): Promise<void> {
  const state = await readMigrationState(configRoot);
  if (!state || state.dismissed || !state.notice) return;
  await writeMigrationState(configRoot, { ...state, dismissed: true });
}
