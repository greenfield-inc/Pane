import { useIsFocused } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { BackHandler, Pressable, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { viewerColors, withAlpha } from '@/theme';
import { Icon, pressedOpacity } from '@/ui';

import { useOwnsBack } from '../app/backOwner';
import { usePageFull } from './pageFull';

const leave = () => usePageFull.setState({ panelId: null });

/** Over a page that fills the window: the one button that leaves. Android's Back leaves too, and so does another screen opening or the tab closing. */
export function FullPage() {
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  useOwnsBack(true);
  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      leave();
      return true;
    });
    return () => {
      back.remove();
      leave();
    };
  }, []);
  useEffect(() => {
    if (!focused) leave();
  }, [focused]);
  return (
    <>
      <StatusBar hidden />
      <Pressable
        testID="browser-full-leave"
        accessibilityRole="button"
        accessibilityLabel="Leave full screen"
        hitSlop={6}
        onPress={leave}
        style={({ pressed }) => [styles.leave, { top: insets.top + 10, left: insets.left + 10, opacity: pressedOpacity(pressed) }]}
      >
        <Icon ios="arrow.down.right.and.arrow.up.left" android="close_fullscreen" size={14} color={viewerColors.textMuted} />
      </Pressable>
    </>
  );
}

const styles = StyleSheet.create({
  leave: { position: 'absolute', width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: withAlpha(viewerColors.background, 0.4) },
});
