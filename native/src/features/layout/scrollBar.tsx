import { LegendList as List } from '@legendapp/list/react-native';
import { use, type ComponentProps, type Ref } from 'react';
import { ScrollView as Scroll } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { StatusColumnWidth } from './BesideColumn';
import { hasStatusColumn } from './statusColumn';

/**
 * iOS moves a scroll bar in from the window's safe area, and measures how far the two overlap while
 * the view may still be sliding into place. On the unfolded iPhone Duo, whose right inset is the status
 * column, it kept that overlap after the slide, and the bar stood in the middle of the text. Every
 * scroll view there stops short of the column already, so its bar needs no inset. Folded, some run on
 * under the column and do; so do other phones.
 */
function useBarInset(): boolean | undefined {
  const insets = useSafeAreaInsets();
  const folded = use(StatusColumnWidth) > 0;
  return hasStatusColumn(insets) && !folded ? false : undefined;
}

/** React Native's `ScrollView`, its bar at its own edge on the unfolded Duo. */
export function ScrollView(props: ComponentProps<typeof Scroll> & { ref?: Ref<Scroll> }) {
  return <Scroll automaticallyAdjustsScrollIndicatorInsets={useBarInset()} {...props} />;
}
export type ScrollView = Scroll;

/** `LegendList`, its bar at its own edge on the unfolded Duo. */
export const LegendList = function LegendList(props: ComponentProps<typeof List>) {
  return <List automaticallyAdjustsScrollIndicatorInsets={useBarInset()} {...props} />;
} as typeof List;
