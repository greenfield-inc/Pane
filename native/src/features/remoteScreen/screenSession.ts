import { isRelayProfile } from '@shared/remoteClient';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';
import {
  REMOTE_SCREEN_PATH,
  type RemoteScreenEndReason,
  type RemoteScreenOpenResult,
  type RemoteScreenPermissions,
  type RemoteScreenSharpness,
} from '@shared/types/remoteScreen';
import { boundary, decodeOptionalBoundary } from '@shared/validation/boundaryDecoder';

/**
 * The phone's side of showing a computer's screen (docs/REMOTE_SCREEN.md), with no React Native
 * in it: which route the stream takes, and what a card says when the screen can't open.
 */

export type ScreenRouteName = 'same Wi-Fi' | 'direct' | 'relay' | 'connection code';

/**
 * Where the screen's WebSocket goes: the route the computer's other requests take now. The same
 * Wi-Fi first, then the direct connection, then the relay; never the browser tab's page proxy.
 */
export function screenRoute(
  profile: RemotePaneConnectionProfile,
  routes: { sameNetwork(computerId: string): string | null; direct(computerId: string): string | null },
): { base: string; route: ScreenRouteName } {
  const base = profile.baseUrl.replace(/\/+$/u, '');
  if (!isRelayProfile(profile)) return { base, route: 'connection code' };
  const { computerId } = profile.relay;
  const same = routes.sameNetwork(computerId);
  if (same) return { base: same, route: 'same Wi-Fi' };
  const direct = routes.direct(computerId);
  if (direct) return { base: direct, route: 'direct' };
  return { base, route: 'relay' };
}

export function screenUrl(base: string, ticket: string): string {
  return `${base.replace(/^http/u, 'ws')}${REMOTE_SCREEN_PATH}?ticket=${encodeURIComponent(ticket)}`;
}

/** Full sharpness at home; lower away from it, where the link is often mobile data. Full is one tap away. */
export function autoSharpness(route: ScreenRouteName): RemoteScreenSharpness {
  return route === 'same Wi-Fi' ? 'full' : 'half';
}

const permissionsSchema = boundary.object({ screenRecording: boundary.boolean, accessibility: boundary.boolean });
const openSchema = boundary.union(
  boundary.object({ ok: boundary.literal(true), ticket: boundary.nonEmptyString, permissions: permissionsSchema }),
  boundary.object({ ok: boundary.literal(false), reason: boundary.literal('unsupported'), message: boundary.string }),
);

export function decodeOpen(value: unknown): RemoteScreenOpenResult | null {
  return decodeOptionalBoundary(value, openSchema) ?? null;
}

/** What the computer said on the stream, as the page passes it on. */
export type ScreenLine =
  | { t: 'hello'; width: number; height: number }
  | { t: 'status'; permissions: RemoteScreenPermissions; away: boolean }
  | { t: 'ended'; reason: RemoteScreenEndReason; message?: string };

const lineSchema = boundary.union(
  boundary.object({ t: boundary.literal('hello'), width: boundary.number, height: boundary.number }),
  boundary.object({ t: boundary.literal('status'), permissions: permissionsSchema, away: boundary.boolean }),
  boundary.object({
    t: boundary.literal('ended'),
    reason: boundary.enumeration('stopped', 'replaced', 'sleep', 'lid', 'failed'),
    message: boundary.optional(boundary.string),
  }),
);

export function decodeLine(value: unknown): ScreenLine | null {
  return decodeOptionalBoundary(value, lineSchema) ?? null;
}

/** The card under the screen button when the screen can't open, or waits on the Mac. */
export type ScreenCard =
  | { kind: 'setup'; permissions: RemoteScreenPermissions }
  | { kind: 'away'; permissions: RemoteScreenPermissions }
  | { kind: 'asleep'; since: string | null }
  | { kind: 'lid' }
  | { kind: 'offline'; since: string | null }
  | { kind: 'readOnly' }
  | { kind: 'problem'; title: string; message: string };

/** The card for a computer the phone can't reach, from what the relay says and how the last screen ended. */
export function unreachableCard(status: { state: 'online' | 'asleep' | 'offline'; since: string | null } | null, lastEnd: RemoteScreenEndReason | null): ScreenCard {
  if (status?.state === 'asleep') return lastEnd === 'lid' ? { kind: 'lid' } : { kind: 'asleep', since: status.since };
  return { kind: 'offline', since: status?.since ?? null };
}

/** The card for a refused `remote-screen:open`. */
export function refusedCard(error: unknown, name: string): ScreenCard {
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : '';
  const text = error instanceof Error ? error.message : String(error);
  if (code === 'ERR_READ_ONLY_ACCESS' || /ERR_READ_ONLY_ACCESS/u.test(text)) return { kind: 'readOnly' };
  if (code === 'ERR_REMOTE_SCREEN_OFF' || /ERR_REMOTE_SCREEN_OFF/u.test(text)) {
    return { kind: 'problem', title: `${name}’s screen is turned off`, message: `On ${name}, turn on Settings › Advanced › Use this Mac from your phone.` };
  }
  if (code === 'ERR_UNKNOWN_CHANNEL' || /ERR_UNKNOWN_CHANNEL|No Pane daemon command registered/u.test(text)) {
    return { kind: 'problem', title: `${name} can’t show its screen yet`, message: `Update Pane on ${name}, then try again.` };
  }
  return { kind: 'problem', title: `Couldn’t open ${name}’s screen`, message: text };
}

/** Where a screen goes when the computer ends it: a card, or back to the chat with a line. */
export function endedOutcome(line: Extract<ScreenLine, { t: 'ended' }>, name: string, now: Date): { card: ScreenCard } | { toast: string } {
  switch (line.reason) {
    case 'lid': return { card: { kind: 'lid' } };
    case 'sleep': return { card: { kind: 'asleep', since: now.toISOString() } };
    case 'failed': return { card: { kind: 'problem', title: `${name}’s screen stopped`, message: line.message ?? 'Try again.' } };
    case 'stopped': return { toast: `Stopped on ${name}.` };
    case 'replaced': return { toast: line.message ?? `Another phone opened ${name}’s screen.` };
  }
}

export interface CardText {
  title: string;
  body: string;
  action: 'Try again' | 'OK' | null;
}

function time(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** A card's words, as drawn (way in, section 6). */
export function cardText(card: ScreenCard, name: string): CardText {
  switch (card.kind) {
    case 'setup': return { title: `Turn on two things on ${name}`, body: `macOS asks once before an app can show or control the screen. ${name} is showing you where.`, action: null };
    case 'away': return { title: `${name} needs you there once`, body: 'macOS only lets these be turned on at the Mac. Pane asks there the next time someone uses it, and the screen opens here once both are on.', action: 'OK' };
    case 'asleep': {
      const at = time(card.since);
      return { title: `${name} is asleep`, body: `${at ? `It went to sleep at ${at}. ` : ''}Wake it at the Mac, then try again.`, action: 'Try again' };
    }
    case 'lid': return { title: `${name}’s lid is closed`, body: 'A closed MacBook goes to sleep. Open the lid, then try again.', action: 'Try again' };
    case 'offline': {
      const at = time(card.since);
      return { title: `${name} is offline`, body: `${at ? `Last seen at ${at}. ` : ''}It may be off, without internet, or waiting for someone to sign in after a restart.`, action: 'Try again' };
    }
    case 'readOnly': return { title: 'This phone is Read only', body: `It can see Sessions on ${name} but not its screen. To change that, link it again with Full access in Pane on the Mac.`, action: 'OK' };
    case 'problem': return { title: card.title, body: card.message, action: 'Try again' };
  }
}

/** How long the screen keeps trying after the connection drops, before it gives up. */
export const RECONNECT_FOR_MS = 60_000;
export const RECONNECT_EVERY_MS = 2_000;
