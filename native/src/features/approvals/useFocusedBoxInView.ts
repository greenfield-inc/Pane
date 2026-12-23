import { useRef } from 'react';
import { TextInput, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView, type View } from 'react-native';

/** Room left under the box, so its border and the option around it show too. */
const GAP = 16;

/**
 * Keeps the text box being typed in above the keyboard. The card gets shorter when the keyboard opens
 * and longer when an option opens its box or the words wrap: each time, it scrolls just far enough.
 */
export function useFocusedBoxInView() {
  const ref = useRef<ScrollView>(null);
  const innerViewRef = useRef<View>(null!);
  const offset = useRef(0);
  const height = useRef(0);
  const reveal = () => {
    const content = innerViewRef.current;
    if (!content) return;
    // Another card's box isn't inside this content: the measure fails and nothing moves.
    TextInput.State.currentlyFocusedInput()?.measureLayout(content, (_x, top, _width, boxHeight) => {
      const least = top + boxHeight + GAP - height.current;
      if (least > offset.current) ref.current?.scrollTo({ y: least, animated: true });
    }, () => undefined);
  };
  return {
    ref,
    innerViewRef,
    scrollEventThrottle: 16,
    onScroll: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => { offset.current = nativeEvent.contentOffset.y; },
    onLayout: ({ nativeEvent }: LayoutChangeEvent) => { height.current = nativeEvent.layout.height; reveal(); },
    onContentSizeChange: reveal,
  };
}
