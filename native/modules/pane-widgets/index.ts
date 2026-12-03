import { NativeModule, requireOptionalNativeModule } from 'expo';

declare class PaneWidgetsNativeModule extends NativeModule<{ onWatchAnswer: () => void }> {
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
}

/** One answer tapped on the Apple Watch (src/features/watch/watchAnswers.ts). */
export interface WatchAnswerTap {
  token: string;
  question: string;
  value: string;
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

export async function setWidgetSnapshot(json: string): Promise<void> {
  await native?.setSnapshot(json);
}
