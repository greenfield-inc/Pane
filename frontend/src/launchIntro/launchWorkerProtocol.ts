import type { LaunchMode } from './launchPlayer';
import type { SurfaceSize } from './launchSurface';

export type LaunchWorkerInput =
  | { type: 'start'; canvas: OffscreenCanvas; size: SurfaceSize; mode: LaunchMode; reducedMotion: boolean }
  | { type: 'resize'; size: SurfaceSize }
  | { type: 'skip' }
  | { type: 'seek'; elapsed: number };

export type LaunchWorkerOutput =
  | { type: 'first-frame' }
  | { type: 'leaving' }
  | { type: 'done' }
  | { type: 'sought'; elapsed: number }
  | { type: 'error'; message: string };
