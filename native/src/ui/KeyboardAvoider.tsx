import { createContext, use, useEffect, useRef, useState, type ComponentProps, type ComponentType, type ReactNode, type Ref } from 'react';
import { AppState, Keyboard, PixelRatio, Platform, useWindowDimensions, View, type LayoutChangeEvent, type StyleProp, type ViewProps, type ViewStyle } from 'react-native';
import Animated, { makeMutable, useAnimatedKeyboard, useAnimatedReaction, useAnimatedStyle, useDerivedValue, useSharedValue, withSpring, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';

import { AnimatedRestingBox } from '@/features/layout/RestingBox';
import { keyboardEndNow, listenKeyboardEnd } from '@/features/layout/useKeyboardEnd';

import { bottomGap, coveredHeight, liftHeight, listOverhang, restingGap, rowTaken } from './keyboardLift';

interface KeyboardAvoiderProps {
  /** False while another part of the window owns the keyboard (the docked Home's search). */
  enabled?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  onLayout?: (event: LayoutChangeEvent) => void;
  children: ReactNode;
}

/**
 * How far the screen around this has risen, and the height its `BottomGap` rests at (null without one).
 * `landed` is the lift React draws, from the keyboard's last landing (`AnimatedRestingBox`).
 */
const Lift = createContext<{ lift: SharedValue<number>; landed: number; resting: SharedValue<number | null> } | null>(null);

/** It hands its ref on to the view, which its type leaves out. */
const Resting = AnimatedRestingBox as ComponentType<Omit<ComponentProps<typeof Animated.View>, 'ref'> & { ref?: Ref<View>; resting: ViewStyle }>;

function useLift() {
  const lift = use(Lift);
  if (!lift) throw new Error('This goes inside a KeyboardAvoider.');
  return lift;
}

// Above the worklet that reads it, which takes its value as the file loads.
const PIXELS = PixelRatio.get();

/** To a whole pixel: what moves together is then rounded alike, and a list that should keep its size does. */
function toPixel(value: number): number {
  'worklet';
  return Math.round(value * PIXELS) / PIXELS;
}

/**
 * A screen that rises and falls with the keyboard, frame by frame on the UI thread, so the keyboard and the
 * box above it make one movement; on the iPhone the conversation and the bottom row's width are part of it.
 * (With `LayoutAnimation`, recorded on iOS 27, the box jumped there in one frame and the conversation's
 * scroll came a frame after.)
 *
 * Android draws edge to edge, which Reanimated detects, so it leaves the window's own padding alone.
 * `useAnimatedKeyboard` is deprecated in favour of react-native-keyboard-controller. That native library
 * is in the build from runtime 1.8 on and nothing uses it yet, so the move can ship over the air: only
 * `useKeyboardHeight` below calls the deprecated hook (also the iPhone Duo's control strip, which rides above the keyboard).
 */
export const KeyboardAvoider = Platform.OS === 'android' ? AndroidKeyboardAvoider : IosKeyboardAvoider;

/** The space under a screen's last row: the bottom safe area, or a hair above the keyboard while it is up. `low` sits the row lower on an iPhone (`restingGap`). Goes last in a `KeyboardAvoider`. */
export const BottomGap = Platform.OS === 'android' ? AndroidBottomGap : IosBottomGap;

/** A chat's list. On the iPhone it keeps its size and place while the keyboard moves (`listOverhang`). `content` is the height of all its rows. */
export const KeyboardList = Platform.OS === 'android' ? AndroidKeyboardList : IosKeyboardList;

interface KeyboardRowProps extends ViewProps {
  ref?: Ref<View>;
  beside: number;
  alone: number;
}

/** A bottom row's box. Its left padding is `beside` the switch button, and `alone` once the iPhone's keyboard is up. Android takes the button away instead (`SwitchSpace`). */
export const KeyboardRow = Platform.OS === 'android' ? AndroidKeyboardRow : IosKeyboardRow;

/** Holds the switch button, which fades as the iPhone's box takes its place. */
export const KeyboardFade = Platform.OS === 'android' ? View : IosKeyboardFade;

function IosKeyboardAvoider({ enabled = true, style, onLayout, children, ...view }: KeyboardAvoiderProps) {
  const [end, setEnd] = useState(keyboardEndNow);
  const height = useKeyboardHeight(setEnd);
  const window = useWindowDimensions();
  const box = useRef<View>(null);
  // How far the screen's bottom edge sits above the window's: the keyboard covers that much less of it.
  const [above, setAbove] = useState(0);
  const measure = (event: LayoutChangeEvent) => {
    box.current?.measureInWindow((_x, y, _width, tall) => setAbove(Math.max(0, window.height - y - tall)));
    onLayout?.(event);
  };
  const lift = useDerivedValue(() => (enabled ? toPixel(Math.max(0, height.value - above)) : 0));
  const landed = enabled ? toPixel(Math.max(0, end - above)) : 0;
  const resting = useSharedValue<number | null>(null);
  const rise = useAnimatedStyle(() => ({ paddingBottom: lift.value }));
  return <Lift value={{ lift, landed, resting }}><Resting ref={box} {...view} onLayout={measure} style={[style, rise]} resting={{ paddingBottom: landed }}>{children}</Resting></Lift>;
}

function IosBottomGap({ low = false }: { low?: boolean }) {
  const insets = useSafeAreaInsets();
  const { lift, landed, resting } = useLift();
  const rest = toPixel(restingGap(insets, low, Platform.OS));
  useEffect(() => {
    resting.value = rest;
    return () => {
      resting.value = null;
    };
  }, [resting, rest]);
  const gap = useAnimatedStyle(() => ({ height: toPixel(bottomGap(lift.value, rest)) }));
  return <Resting style={gap} resting={{ height: toPixel(bottomGap(landed, rest)) }} />;
}

function IosKeyboardList({ content, children }: { content: SharedValue<number>; children: ReactNode }) {
  const { lift, landed, resting } = useLift();
  const covered = useDerivedValue(() => toPixel(coveredHeight(lift.value, resting.value)));
  const space = useSharedValue(0);
  const top = useDerivedValue(() => -listOverhang({ content: content.value, space: space.value, covered: covered.value }));
  const reach = useAnimatedStyle(() => ({ top: top.value }));
  // A reply that grows a short chat moves this with the keyboard standing still too.
  const [restTop, setRestTop] = useState(0);
  useAnimatedReaction(() => (lift.value === landed ? top.value : null), (now, before) => {
    if (now !== null && now !== before) scheduleOnRN(setRestTop, now);
  });
  return (
    <View
      style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}
      onLayout={({ nativeEvent: { layout } }) => scheduleOnUI(tall => {
        'worklet';
        // Not while the keyboard moves: this height is then a frame or two old.
        if (space.value === 0 || covered.value === 0) space.value = tall + covered.value;
      }, layout.height)}
    >
      <Resting style={[{ position: 'absolute', left: 0, right: 0, bottom: 0 }, reach]} resting={{ top: landed > 0 ? restTop : 0 }}>{children}</Resting>
    </View>
  );
}

function IosKeyboardRow({ beside, alone, style, ...view }: KeyboardRowProps) {
  const { lift, landed } = useLift();
  const padding = useAnimatedStyle(() => ({ paddingLeft: beside + (alone - beside) * rowTaken(lift.value) }));
  return <Resting {...view} style={[style, padding]} resting={{ paddingLeft: beside + (alone - beside) * rowTaken(landed) }} />;
}

function IosKeyboardFade({ style, ...view }: ViewProps) {
  const { lift, landed } = useLift();
  const fade = useAnimatedStyle(() => ({ opacity: 1 - rowTaken(lift.value) }));
  return <Resting {...view} style={[style, fade]} resting={{ opacity: 1 - rowTaken(landed) }} />;
}

/** The keyboard's height, frame by frame, and zero whenever the keyboard is really down. `onLand` hears where the iPhone's came to rest. */
export const useKeyboardHeight = Platform.OS === 'android' ? useAndroidKeyboardHeight : useIosKeyboardHeight;

/** Measured on iOS 27, frame by frame: critically damped, at 22.5 a second. Above the worklet that reads it, as `PIXELS` is. */
const KEYBOARD_SPRING = { mass: 1, stiffness: 506, damping: 45, overshootClamping: true };

function springTo(height: SharedValue<number>, end: number, onLand?: (end: number) => void) {
  'worklet';
  height.value = withSpring(end, KEYBOARD_SPRING, finished => {
    'worklet';
    if (finished && onLand) scheduleOnRN(onLand, end);
  });
}

/** How tall the iPhone's keyboard last came up. */
const lastEnd = makeMutable(0);

/**
 * iOS's keyboard goes where it is going on a spring that stops without swinging back. The same spring from
 * the same moment keeps the screen with it. It starts on the UI thread as the keyboard sets off, since the
 * app's own JavaScript can be several frames late (a chat just opened, a reply coming in), for the height
 * the keyboard last had. What iOS announced then settles where it ends: Reanimated also says opening or
 * closing when the keyboard's view only moves, as when it changes height.
 * With Reduce Motion on, Reanimated goes straight to the end.
 */
function useIosKeyboardHeight(onLand?: (end: number) => void): SharedValue<number> {
  const height = useSharedValue(keyboardEndNow());
  const announced = useRef(keyboardEndNow());
  const keyboard = useAnimatedKeyboard();
  // Runs after the announcement of the same movement, if there was one: iOS sent that first.
  const settle = () => springTo(height, announced.current, onLand);
  useAnimatedReaction(() => keyboard.state.value, (state, before) => {
    if (state === before) return;
    if (state === KEYBOARD_CLOSING) springTo(height, 0, onLand);
    else if (state === KEYBOARD_OPENING && lastEnd.value > 0) springTo(height, lastEnd.value, onLand);
    else return;
    scheduleOnRN(settle);
  });
  useEffect(() => listenKeyboardEnd(end => {
    if (end > 0) lastEnd.value = end;
    announced.current = end;
    springTo(height, end, onLand);
  }), [height, onLand]);
  return height;
}

/**
 * Android reports the keyboard's every frame. Reanimated alone keeps the last height when Android takes the
 * keyboard away without animating it (a fold that restarts the screen with the keyboard up, for one), which
 * left the screen lifted over an empty band. React Native's own report of the keyboard settles it (`liftHeight`).
 */
function useAndroidKeyboardHeight(_onLand?: (end: number) => void): SharedValue<number> {
  const keyboard = useAnimatedKeyboard();
  const reportedHidden = useSharedValue(!Keyboard.isVisible());
  useEffect(() => {
    const settle = () => {
      reportedHidden.value = !Keyboard.isVisible();
    };
    // A screen the restart remounts, and a return to the app, read it again.
    settle();
    const show = Keyboard.addListener('keyboardDidShow', settle);
    const hide = Keyboard.addListener('keyboardDidHide', settle);
    const app = AppState.addEventListener('change', state => {
      if (state === 'active') settle();
    });
    return () => {
      show.remove();
      hide.remove();
      app.remove();
    };
  }, [reportedHidden]);
  // The keyboard starts to open before React Native reports it shown: follow it from its first frame.
  useAnimatedReaction(() => keyboard.state.value, state => {
    if (state === KEYBOARD_OPENING) reportedHidden.value = false;
  });
  return useDerivedValue(() => liftHeight({ height: keyboard.height.value, state: keyboard.state.value, reportedHidden: reportedHidden.value }));
}

/** Reanimated's `KeyboardState`. */
const KEYBOARD_OPENING = 1;
const KEYBOARD_CLOSING = 3;

function AndroidKeyboardAvoider({ enabled = true, style, children, ...view }: KeyboardAvoiderProps) {
  const height = useKeyboardHeight();
  const lift = useAnimatedStyle(() => ({ paddingBottom: enabled ? height.value : 0 }));
  return <Animated.View {...view} style={[style, lift]}>{children}</Animated.View>;
}

function AndroidBottomGap(_props: { low?: boolean }) {
  const insets = useSafeAreaInsets();
  const height = useKeyboardHeight();
  const gap = useAnimatedStyle(() => ({ height: bottomGap(height.value, insets.bottom) }));
  return <Animated.View style={gap} />;
}

function AndroidKeyboardList({ children }: { content: SharedValue<number>; children: ReactNode }) {
  return <View style={{ flex: 1, minHeight: 0 }}>{children}</View>;
}

function AndroidKeyboardRow({ beside, alone: _alone, style, ...view }: KeyboardRowProps) {
  return <View {...view} style={[style, { paddingLeft: beside }]} />;
}
