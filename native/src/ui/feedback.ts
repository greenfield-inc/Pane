import * as Haptics from 'expo-haptics';
import { Alert, Platform } from 'react-native';

/** The buzz for something that did not work: a failed send, a refused action. */
export function failureHaptic(): void {
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => undefined);
}

/** Says an action failed, in an alert with the error's own words, with the failure buzz. */
export function alertFailure(title: string, error: unknown): void {
  failureHaptic();
  Alert.alert(title, error instanceof Error ? error.message : String(error));
}

/** A pressed control's opacity: iPhone dims it, Android draws its ripple (`android_ripple`) instead. */
export function pressedOpacity(pressed: boolean, dimmed = 0.6): number {
  return pressed && Platform.OS === 'ios' ? dimmed : 1;
}
