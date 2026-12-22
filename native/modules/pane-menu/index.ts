import { NativeModule, requireNativeView, requireOptionalNativeModule } from 'expo';
import type { ComponentType } from 'react';
import { Platform, type ViewProps } from 'react-native';

/** One setting in the sheet: choices with one current, or a switch when `on` and `off` are given. */
export interface SheetControl {
  id: string;
  title: string;
  value: string;
  options: Array<{ value: string; title: string }>;
  /** The values that mean on and off, for a switch. */
  on?: string;
  off?: string;
  /** The person may choose which choices the sheet lists; the phone remembers it. */
  hideable?: boolean;
}

export interface SettingsSheetConfig {
  title: string;
  /** Shown, but nothing can be changed (the agent is working). */
  disabled: boolean;
  /** Each group is a section; switches that are neighbours share one. */
  groups: SheetControl[][];
  /** Why the last change failed, shown above the controls. */
  error?: string;
  /** The app's theme, which need not be the phone's. */
  scheme: 'light' | 'dark';
  /** The accent colour, `#rrggbb`. */
  tint: string;
}

/** One row of a pull-down menu. With `children` it is a submenu, or a section in place when `inline`. */
export interface NativeMenuItem {
  id: string;
  title: string;
  subtitle?: string;
  /** An SF Symbol's name. */
  symbol?: string;
  checked?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  inline?: boolean;
  children?: NativeMenuItem[];
}

type Events = {
  onSettingChange: (event: { id: string; value: string }) => void;
  onSettingsDismiss: () => void;
};

declare class PaneMenuNativeModule extends NativeModule<Events> {
  available: boolean;
  presentSettings(config: SettingsSheetConfig): Promise<void>;
  updateSettings(config: SettingsSheetConfig): Promise<void>;
  dismissSettings(): Promise<void>;
}

const native = Platform.OS === 'ios' ? requireOptionalNativeModule<PaneMenuNativeModule>('PaneMenu') : null;

/** Whether this build has the system sheet and menu (an iPhone build that carries the module). */
export const nativeMenus = native?.available === true;

/**
 * Shows the system's settings sheet, or replaces what the open one shows. `onChange` gets each pick,
 * `onDismiss` runs once when the sheet has closed, however it closed. Returns what closes it.
 */
export function presentSettings(config: SettingsSheetConfig, handlers: { onChange: (id: string, value: string) => void; onDismiss: () => void }): () => void {
  if (!native) return () => undefined;
  const change = native.addListener('onSettingChange', event => handlers.onChange(event.id, event.value));
  const dismiss = native.addListener('onSettingsDismiss', () => {
    change.remove();
    dismiss.remove();
    handlers.onDismiss();
  });
  void native.presentSettings(config);
  return () => {
    change.remove();
    dismiss.remove();
    void native.dismissSettings();
  };
}

/** New values for the open sheet. */
export function updateSettings(config: SettingsSheetConfig): void {
  void native?.updateSettings(config);
}

export interface NativeMenuProps extends ViewProps {
  items: NativeMenuItem[];
  title?: string;
  /** A tap is `onPress` and a hold opens the menu; without it a tap opens the menu. */
  hold?: boolean;
  /** What VoiceOver reads for the button. */
  label?: string;
  /** What VoiceOver reads after the label. */
  hint?: string;
  /** For a switch: its state, read as "On" or "Off". */
  checked?: boolean;
  enabled?: boolean;
  onSelect?: (event: { nativeEvent: { id: string } }) => void;
  onPress?: () => void;
}

/** Wraps a drawn button and opens the system's pull-down menu from it. Null where the build has none. */
export const NativeMenu: ComponentType<NativeMenuProps> | null = nativeMenus ? requireNativeView<NativeMenuProps>('PaneMenu') : null;
