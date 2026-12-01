import { NativeModule, requireOptionalNativeModule } from 'expo';

declare class PaneWidgetsNativeModule extends NativeModule {
  /** Saves the snapshot where the widgets read it, then asks the system to redraw them. */
  setSnapshot(json: string): Promise<void>;
}

const native = requireOptionalNativeModule<PaneWidgetsNativeModule>('PaneWidgets');

/** False in builds without the module (runtime 1.6 and older, Expo Go). */
export const widgetsAvailable = native !== null;

/**
 * Hands the home-screen widgets a new snapshot (src/features/widgets/widgetSnapshot.ts, as JSON).
 * Android keeps it in the app's files and redraws its Glance widgets; iPhone keeps it in the app
 * group its widget extension shares and reloads their timelines.
 */
export async function setWidgetSnapshot(json: string): Promise<void> {
  await native?.setSnapshot(json);
}
