import { useRef } from 'react';
import { TextInput, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView, type View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

/** Room left under the box, so its border and the option around it show too. */
const GAP = 16;

/**
 * Keeps the text box being typed in above the keyboard. The card gets shorter when the keyboard opens
 * and longer when an option opens its box or the words wrap: each time, it scrolls just far enough.
 * `toEnd`: the box is under the card, so it is the card's end that shows above it. A person's own
 * scroll, which puts the keyboard away and makes the card longer, stands.
 */
export function useFocusedBoxInView(toEnd = false) {
  const ref = useRef<ScrollView>(null);
  const innerViewRef = useRef<View>(null!);
  const offset = useRef(0);
  const height = useRef(0);
  const animated = !useReducedMotion();
  const reveal = () => {
    if (toEnd) {
      ref.current?.scrollToEnd({ animated });
      return;
    }
    const content = innerViewRef.current;
    if (!content) return;
    // Another card's box isn't inside this content: the measure fails and nothing moves.
    TextInput.State.currentlyFocusedInput()?.measureLayout(content, (_x, top, _width, boxHeight) => {
      const least = top + boxHeight + GAP - height.current;
      if (least > offset.current) ref.current?.scrollTo({ y: least, animated });
    }, () => undefined);
  };
  return {
    ref,
    innerViewRef,
    scrollEventThrottle: 16,
    onScroll: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => { offset.current = nativeEvent.contentOffset.y; },
    onLayout: ({ nativeEvent }: LayoutChangeEvent) => { const shorter = nativeEvent.layout.height < height.current; height.current = nativeEvent.layout.height; if (shorter || !toEnd) reveal(); },
    onContentSizeChange: reveal,
  };
}
