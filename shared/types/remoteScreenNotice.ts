import type { RemoteScreenPermissions } from './remoteScreen';

/** What the Mac's screen notice window shows (frontend/screen.html). */
export type RemoteScreenNoticeState =
  | { kind: 'setup'; phone: string; permissions: RemoteScreenPermissions }
  | { kind: 'viewing'; phone: string; since: string };

/** A button in it: Stop, or Turn on for one switch. */
export type RemoteScreenNoticeAction = 'stop' | keyof RemoteScreenPermissions;
