import { useNavigationContainerRef } from 'expo-router';
import { useEffect, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

import { useTheme } from '@/theme';

import { setBackLeavesApp, setNavigationButtonsDark } from '../../../modules/pane-content';
import { backIsOwned, backLeavesApp, onBackOwnersChange } from './backOwner';

/**
 * Keeps two pieces of Android's own chrome in step with the app. Renders nothing; iPhone needs neither.
 *
 * The 3-button navigation bar's buttons: dark over the light theme, light over the dark one. The
 * build picks the shade at start, and a theme change while the app is open sets it again here.
 *
 * Back: on the first screen, with nothing of the app's own to close, Back leaves the app. The app
 * then hands the gesture to Android, which shows the home screen behind the app while the finger
 * moves (predictive back). Everywhere else the app keeps Back, as before.
 */
export function AndroidChrome() {
  if (Platform.OS !== 'android') return null;
  return <Chrome />;
}

function Chrome() {
  const { scheme } = useTheme();
  useEffect(() => {
    setNavigationButtonsDark(scheme === 'light');
  }, [scheme]);

  const navigation = useNavigationContainerRef();
  const owned = useSyncExternalStore(onBackOwnersChange, backIsOwned);
  useEffect(() => {
    const sync = () => setBackLeavesApp(backLeavesApp(!navigation.isReady() || navigation.canGoBack(), owned));
    sync();
    const stop = navigation.addListener('state', sync);
    return () => {
      stop();
      // Unmounting (a reload): the app takes Back again.
      setBackLeavesApp(false);
    };
  }, [navigation, owned]);

  return null;
}
