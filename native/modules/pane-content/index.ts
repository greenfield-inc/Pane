import { NativeModule, requireNativeView, requireOptionalNativeModule } from 'expo';
import type { ComponentType } from 'react';
import type { ViewProps } from 'react-native';

/** A copy, in the app's cache, of something dropped, pasted or shared into Pane. */
export interface ReceivedFile {
  /** `file://` path of the copy. Android deletes copies after a day; the system may clear the cache sooner. */
  uri: string;
  name: string;
  mimeType: string;
  size: number;
}

/** What a drop or paste brought: the copies, and one sentence when an item could not be read. */
export interface ReceivedContent {
  files: ReceivedFile[];
  error?: string;
}

/** What another app shared into Pane (Android's Send). */
export interface SharedContent extends ReceivedContent {
  /** The shared text or link; '' when only files were shared. */
  text: string;
}

declare class PaneContentNativeModule extends NativeModule<{ onShare: () => void }> {
  available: boolean;
  takeShared(): Promise<SharedContent | null>;
}

const native = requireOptionalNativeModule<PaneContentNativeModule>('PaneContent');

/** False in builds without the module (runtime 1.6 and older, Expo Go). */
export const contentAvailable = native?.available ?? false;

export interface NativeReceiverProps extends ViewProps {
  // The types to take: ['image/*'], or ['*/*'] for any file. Text always goes to the text box.
  mimeTypes: string[];
  /** False while the composer can't take anything. */
  receiving: boolean;
  onReceive: (event: { nativeEvent: ReceivedContent }) => void;
  /** A drag the composer would take is over the app (Android) or over the composer (iPhone and iPad). */
  onDragActive: (event: { nativeEvent: { active: boolean } }) => void;
}

/** The native view that wraps a composer; undefined in builds without the module. */
export const NativeReceiver: ComponentType<NativeReceiverProps> | undefined = contentAvailable
  ? requireNativeView<NativeReceiverProps>('PaneContent')
  : undefined;

/** The share that started the app or arrived since the last call, handed over once; null when there is none. */
export async function takeShared(): Promise<SharedContent | null> {
  return (await native?.takeShared()) ?? null;
}

/** Calls `listener` when another app shares into Pane while it runs; take the share with `takeShared`. */
export function onShare(listener: () => void): { remove(): void } {
  return native?.addListener('onShare', listener) ?? { remove: () => undefined };
}
