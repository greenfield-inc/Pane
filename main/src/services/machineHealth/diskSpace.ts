import { stat, statfs } from 'fs/promises';
import type { DiskVolume, VolumeRole } from '../../../../shared/types/machineHealth';
import { readUnlessHung } from '../../utils/hungPath';

/** A volume as read, before the thresholds give it a level. */
export type VolumeReading = Omit<DiskVolume, 'level'>;

export interface VolumePath {
  path: string;
  role: VolumeRole;
}

/**
 * Free space on each distinct volume behind `paths`. Paths on one device share
 * one entry carrying every role. Free space counts only blocks available to
 * this user (bavail), and on macOS leaves purgeable space out, so it errs low.
 */
export async function readDiskVolumes(paths: readonly VolumePath[]): Promise<VolumeReading[]> {
  const byDevice = new Map<number, VolumeReading>();
  for (const { path, role } of paths) {
    // Missing folders (a project on an unplugged drive) and hung mounts are skipped.
    const device = (await readUnlessHung(path, p => stat(p)))?.dev;
    if (device === undefined) continue;
    const existing = byDevice.get(device);
    if (existing) {
      if (!existing.roles.includes(role)) existing.roles.push(role);
      continue;
    }
    // Null when statfs is unsupported on this path: nothing to report.
    const fsStats = await readUnlessHung(path, p => statfs(p));
    if (!fsStats) continue;
    const freeBytes = Number(fsStats.bavail) * Number(fsStats.bsize);
    const totalBytes = Number(fsStats.blocks) * Number(fsStats.bsize);
    byDevice.set(device, { path, roles: [role], totalBytes, freeBytes });
  }
  return [...byDevice.values()];
}
