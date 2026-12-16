import { requireNativeView, requireOptionalNativeModule } from 'expo';
import type { ComponentType } from 'react';
import type { ColorValue, ViewProps } from 'react-native';

interface PaneGlassNativeModule {
  available: boolean;
  liquid: boolean;
}

const native = requireOptionalNativeModule<PaneGlassNativeModule>('PaneGlass');

/** True in iOS builds that include the module (not Android, Expo Go, or runtime 1.x builds before it). */
export const glassAvailable = native?.available ?? false;

/** True where the system has Liquid Glass (iOS 26 and later); older iOS gets a system blur. */
export const liquidGlass = native?.liquid ?? false;

export interface NativeGlassProps extends ViewProps {
  /** `clear` is more see-through; only Liquid Glass tells them apart. Default `regular`. */
  variant?: 'regular' | 'clear';
  /** The theme's colour over the material. */
  tint?: ColorValue;
  /** Glass that reacts to touch, for buttons. Liquid Glass only. */
  interactive?: boolean;
  /** The theme's base, which can differ from the phone's. Default: the phone's. */
  scheme?: 'light' | 'dark' | 'system';
  /** Corner radius in points; when omitted the style's `borderRadius` is used. */
  cornerRadius?: number;
}

/** The native glass view that React children render on top of; undefined where the module is missing. */
export const NativeGlass: ComponentType<NativeGlassProps> | undefined = glassAvailable
  ? requireNativeView<NativeGlassProps>('PaneGlass')
  : undefined;
