import { NativeModule, requireOptionalNativeModule } from 'expo';

declare class PaneWidgetsNativeModule extends NativeModule<{ onWatchAnswer: () => void; onMenuLink: () => void; onLiveBoardToken: () => void }> {
  /** Saves the snapshot where the widgets read it, then asks the system to redraw them. */
  setSnapshot(json: string): Promise<void>;
  /** Whether any Pane widget is placed, or (iPhone) Pane is on a paired Apple Watch. */
  hasWidgets(): Promise<boolean>;
  /** iPhone only: whether a Pane widget is placed on the phone itself, leaving the watch out. */
  hasPhoneWidgets?(): Promise<boolean>;
  /** iPhone only: the answers tapped on the Apple Watch that are still waiting for a result. */
  takeWatchAnswers?(): Promise<WatchAnswerTap[]>;
  /** iPhone only: tells the watch what became of one tap. */
  finishWatchAnswer?(token: string, status: string, message: string): Promise<void>;
  /** Runtime 1.15 and later: the link of the hold-menu item last tapped and not yet taken (iPhone; Android always has null). */
  takeMenuLink?(): Promise<string | null>;
  /**
   * Whether this build and phone can show the Live Activity (iPhone) or Live Update (Android).
   * Builds before the board's native package have no such method.
   */
  liveBoardSupported?(): Promise<boolean>;
  /** Puts the board up (`start`), redraws it (`update`), or replaces it with a fresh one (`renew`). `alert`: the loud needs-you moment. */
  showLiveBoard?(json: string, kind: LiveBoardShowKind, alert: boolean): Promise<void>;
  /** Takes the board down; the iPhone leaves its last card up for `lingerMs`. */
  endLiveBoard?(lingerMs: number): Promise<void>;
  /** How the board on screen went since last asked, once: swiped away, or ended by the system. */
  takeLiveBoardEnd?(): Promise<LiveBoardEnd | null>;
  /** Why the system will not show a board, or null when it will. */
  liveBoardBlockedBy?(): Promise<LiveBoardBlock | null>;
  /** iPhone, runtime 1.20 and later: the board's push tokens as hex, each absent until iOS hands it over. */
  liveBoardTokens?(): Promise<LiveBoardTokens>;
}

/**
 * The Live Activity's push tokens (iPhone). `activity` lets a computer update the board that is up
 * (live-activity plan L4); `start` lets one start a board with Pane closed (L5, iOS 17.2 and
 * later). Whoever holds one, with Pane's push key, can draw on this phone's board: never log them.
 */
export interface LiveBoardTokens {
  activity?: string;
  start?: string;
}

export type LiveBoardShowKind = 'start' | 'update' | 'renew';
/** `dismissed`: the person swiped it away (S-12). `system`: the system ended it (iOS's 8-hour limit, the board turned off in the system's settings). */
export type LiveBoardEnd = 'dismissed' | 'system';
/** `notifications`: Pane's notifications are off (Android). `channel`: its "Live progress" channel is off (Android). `system`: Live Activities are off in iOS Settings. */
export type LiveBoardBlock = 'notifications' | 'channel' | 'system';

/** One answer tapped on the Apple Watch (src/features/watch/watchAnswers.ts). */
export interface WatchAnswerTap {
  token: string;
  question: string;
  value: string;
  revision?: string;
}

const native = requireOptionalNativeModule<PaneWidgetsNativeModule>('PaneWidgets');

/** False in builds without the module (runtime 1.7 and older, Expo Go). */
export const widgetsAvailable = native !== null;

/**
 * Hands the home-screen widgets a new snapshot (src/features/widgets/widgetSnapshot.ts, as JSON).
 * Android keeps it in the app's files and redraws its Glance widgets; iPhone keeps it in the app
 * group its widget extension shares, reloads their timelines, and sends it to Pane on a paired
 * Apple Watch.
 */
/**
 * Whether the person has placed any Pane widget, or has Pane on a paired Apple Watch. The app
 * reads its computers for the snapshot only while this is true, so a phone with neither pays
 * nothing for them.
 */
export async function widgetsPlaced(): Promise<boolean> {
  return (await native?.hasWidgets()) ?? false;
}

/**
 * iPhone: whether a Pane widget is placed on the phone itself. Pane on a paired Apple Watch does
 * not count here: the watch is fed by the app, so the widget extension needs no computers to read.
 */
export async function phoneWidgetsPlaced(): Promise<boolean> {
  return (await native?.hasPhoneWidgets?.()) ?? false;
}

/** iPhone: calls `listener` when the Apple Watch sends an answer. Builds before runtime 1.13 never do. */
export function onWatchAnswer(listener: () => void): { remove(): void } {
  if (!native?.takeWatchAnswers) return { remove: () => undefined };
  return native.addListener('onWatchAnswer', listener);
}

/** iPhone: the watch's answers still waiting for a result. A tap stays listed until it is finished. */
export async function takeWatchAnswers(): Promise<WatchAnswerTap[]> {
  return (await native?.takeWatchAnswers?.()) ?? [];
}

/** iPhone: sends one tap's result back to the watch, which shows it. */
export async function finishWatchAnswer(token: string, result: { status: string; message: string }): Promise<void> {
  await native?.finishWatchAnswer?.(token, result.status, result.message);
}

/**
 * Runtime 1.15 and later: `setSnapshot` also hands the snapshot's `menu` to the system as the hold
 * menu on Pane's icon (iPhone quick actions, Android shortcuts). The app writes the snapshot for it
 * while open even with no widget placed (widgetSync.ts).
 */
export const holdMenuAvailable = typeof native?.takeMenuLink === 'function';

/**
 * Calls `listener` when a hold-menu item is tapped on the iPhone. Android's items open their link
 * as an intent, which Expo Router reads, so there it never calls.
 */
export function onMenuLink(listener: () => void): { remove(): void } {
  if (!native?.takeMenuLink) return { remove: () => undefined };
  return native.addListener('onMenuLink', listener);
}

/** iPhone: the link of the hold-menu item tapped last, once; the tap that launched Pane included. */
export async function takeMenuLink(): Promise<string | null> {
  return (await native?.takeMenuLink?.()) ?? null;
}

/**
 * Whether this build and phone can show the Live Activity or Live Update board
 * (src/features/liveBoard). False on every build before its native package: Pane's switch for it
 * stays hidden there.
 */
export async function liveBoardSupported(): Promise<boolean> {
  try {
    return (await native?.liveBoardSupported?.()) ?? false;
  } catch {
    return false;
  }
}

/**
 * Puts the board up or redraws it (src/features/liveBoard/liveBoardSync.ts hands it the board as
 * JSON): Android's Live Update notification, the iPhone's Live Activity. Does nothing on a build
 * that can't show one.
 */
export async function showLiveBoard(json: string, kind: LiveBoardShowKind, alert: boolean): Promise<void> {
  await native?.showLiveBoard?.(json, kind, alert);
}

/** Takes the board down. */
export async function endLiveBoard(lingerMs: number): Promise<void> {
  await native?.endLiveBoard?.(lingerMs);
}

/** How the board went since the app last asked (`null`: it is still up, or never was). */
export async function takeLiveBoardEnd(): Promise<LiveBoardEnd | null> {
  return (await native?.takeLiveBoardEnd?.()) ?? null;
}

/** Why the phone won't show a board (for the Settings row), or null when it will or the build can't tell. */
export async function liveBoardBlockedBy(): Promise<LiveBoardBlock | null> {
  try {
    return (await native?.liveBoardBlockedBy?.()) ?? null;
  } catch {
    return null;
  }
}

export async function setWidgetSnapshot(json: string): Promise<void> {
  await native?.setSnapshot(json);
}

/** iPhone: the board's push tokens collected so far; empty on Android and on builds before runtime 1.20. */
export async function liveBoardTokens(): Promise<LiveBoardTokens> {
  return (await native?.liveBoardTokens?.()) ?? {};
}

/** iPhone: calls `listener` when a board push token arrives or changes; read them with `liveBoardTokens`. */
export function onLiveBoardToken(listener: () => void): { remove(): void } {
  if (!native?.liveBoardTokens) return { remove: () => undefined };
  return native.addListener('onLiveBoardToken', listener);
}
