import * as Haptics from 'expo-haptics';
import { View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';

import { PaneLogo } from '@/features/machines/PaneLogo';

import { useLaunch } from './launchStore';

/**
 * Home's logo. A tap replays Launch D (an easter egg): no button role, no label, nothing announced;
 * the header around it keeps its own.
 */
export function ReplayLogo() {
  const replay = useLaunch(state => state.replay);
  const play = () => {
    if (replay()) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  };
  const tap = Gesture.Tap().hitSlop(8).runOnJS(true).onEnd((_event, success) => {
    if (success) play();
  });
  return (
    <GestureDetector gesture={tap}>
      <View testID="home-logo" collapsable={false}>
        <PaneLogo />
      </View>
    </GestureDetector>
  );
}
