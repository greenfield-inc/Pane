import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

/** The buzz for something that did not work: a failed send, a refused action. */
export function failureHaptic(): void {
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => undefined);
}

/** A pressed control's opacity: iPhone dims it, Android draws its ripple (`android_ripple`) instead. */
export function pressedOpacity(pressed: boolean, dimmed = 0.6): number {
  return pressed && Platform.OS === 'ios' ? dimmed : 1;
}
