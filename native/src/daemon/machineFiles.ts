import { hostIdHash } from '@/auth/hostIdHash';

/**
 * One file per saved machine. Apart from savedState.ts so the iPhone widget extension's script
 * (features/widgets/extension), which has no React, can use it.
 */

/** Files by name, one per machine; the name carries nothing of the machine's token. */
export interface SavedStateFiles {
  read(name: string): string | null;
  write(name: string, text: string): void;
  remove(name: string): void;
  /** Every saved file's name. */
  list(): string[];
}

/** A machine's file: named by a hash of its id, so nothing of its token is in the name. */
export const machineFileName = (machineId: string) => `${hostIdHash(machineId)}.json`;

/** Deletes every file in `files` that belongs to none of `machineIds`. */
export function keepMachineFiles(files: SavedStateFiles, machineIds: readonly string[]) {
  const kept = new Set(machineIds.map(machineFileName));
  for (const name of files.list()) if (!kept.has(name)) files.remove(name);
}
