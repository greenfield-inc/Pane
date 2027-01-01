import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { AnimatedRestingBox } from '@/features/layout/RestingBox';
import { InColumn } from '@/features/layout/wideLayout';
import { useTheme } from '@/theme';

import { DuoPanel } from './DuoPanel';
import { DuoSidebar, Round } from './DuoSidebar';
import { DUO_LEFT, DUO_MOTION, DUO_SIDE } from './duoLayout';
import { sameItem, sideShown, toggleSide, type DuoItem } from './duoSteps';
import { useDuo, useSessionThumbs } from './duoStore';
import { ThumbRail } from './ThumbRail';

/** The layout's one period; with Reduce Motion on, each change happens at once. */
export function duoTiming(reduced: boolean) {
  return { duration: reduced ? 0 : DUO_MOTION.duration, easing: Easing.bezier(...DUO_MOTION.bezier) };
}

/**
 * Everything the unfolded Duo on its side draws over `WideFrame`'s sidebar and stack: what opens
 * beside the chat (sliding in from the right, growing to full screen and back), a file beside a
 * full-screen approval, the sidebar over the chat, the sidebar button while the sidebar is away (over a Session the rail has it), the
 * swipe from the left edge that brings it back, and the thumb buttons. `width` is the frame's width
 * between the window's left edge and the status column (`inset` wide).
 */
export function DuoLayer({ width, left, inset }: { width: number; left: number; inset: number }) {
  const { colors } = useTheme();
  const duo = useDuo();
  const go = duo.go;
  const railHasSide = useSessionThumbs(state => state.shown !== null);
  // The approval stays on the left of a pair; its file is beside it.
  const primary: DuoItem | null = duo.pair && duo.item?.kind === 'ref' ? { kind: 'approval', notifyId: duo.item.notifyId } : duo.item;
  const primaryLeft = !duo.item ? width : duo.full ? 0 : DUO_LEFT;
  const primaryWidth = duo.pair ? DUO_LEFT : width - (duo.full ? 0 : DUO_LEFT);
  // An item in full screen has its own way back (⤡ on it); the chat's full screen is the sidebar hidden.
  const away = !sideShown(duo) && !duo.full;
  const edge = Gesture.Pan().activeOffsetX(16).failOffsetY([-12, 12]).onEnd(event => {
    if (event.translationX > 80) scheduleOnRN(go, toggleSide);
  });
  return (
    <>
      {/* The open screen runs on under the status column, which only the thumb buttons float over. */}
      <View pointerEvents="none" style={[styles.band, { width: inset, backgroundColor: colors.background }]} />
      <Glide item={primary} left={left + primaryLeft} width={primaryWidth} exitTo={left + width} move={duo.move}>
        {item => <DuoPanel item={item} front={!duo.pair} />}
      </Glide>
      <Glide item={duo.pair ? duo.item : null} left={left + DUO_LEFT} width={width - DUO_LEFT} exitTo={left + width} move={duo.move}>
        {item => <DuoPanel item={item} front />}
      </Glide>
      {away && !duo.peek ? (
        <>
          <GestureDetector gesture={edge}><View testID="duo-edge" style={[styles.edge, { left }]} /></GestureDetector>
          {/* Over a Session the rail carries this button, so the chat runs to the top. */}
          {railHasSide ? null : (
            <View style={[styles.sideButton, { left: left + 8 }]}>
              <Round testID="duo-sidebar-show" label="Show the sidebar" ios="sidebar.left" android="left_panel_open" onPress={() => go(toggleSide)} />
            </View>
          )}
        </>
      ) : null}
      <Peek shown={duo.peek} left={left} onClose={() => go(toggleSide)} />
      <ThumbRail inset={inset} />
    </>
  );
}

/** Where a place on the right stands, for Reanimated and for React (`AnimatedRestingBox`). */
function placed(left: number, width: number, x = 0, opacity = 1) {
  'worklet';
  return { left, width, opacity, transform: [{ translateX: x }] };
}

/**
 * One place on the right: what is in it slides in from the right edge (fading up from 40%), moves
 * when its place changes, and slides back out when it closes. Another item in the same place slides
 * in over the last one on a step forward, and the last one slides off it on a step back.
 */
function Glide({ item, left, width, exitTo, move, children }: { item: DuoItem | null; left: number; width: number; exitTo: number; move: 'push' | 'pop' | 'swap' | null; children: (item: DuoItem) => ReactNode }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(item);
  const [leaving, setLeaving] = useState<{ item: DuoItem; back: boolean } | null>(null);
  const x = useSharedValue(item ? left : exitTo);
  const fade = useSharedValue(1);
  const step = useSharedValue(1);
  const box = useSharedValue({ left: item ? left : exitTo, width });
  const was = useRef({ item, left, width });
  // Where it last landed (an opening starts from its first frame).
  const [rest, setRest] = useState(() => placed(item ? left : exitTo, width));

  useEffect(() => {
    const timing = duoTiming(reduced);
    const before = was.current;
    was.current = { item, left, width };
    const land = () => setRest(placed(left, width));
    // A place opened again before this runs stays.
    const gone = () => { if (!was.current.item) setShown(null); };
    if (item && !before.item) {
      // Opening: in from the right edge.
      setShown(item);
      setLeaving(null);
      setRest(placed(left, width, exitTo - left, 0.4));
      box.value = { left, width };
      x.value = exitTo - left;
      fade.value = 0.4;
      x.value = withTiming(0, timing, done => { if (done) scheduleOnRN(land); });
      fade.value = withTiming(1, timing);
      return;
    }
    if (!item && before.item) {
      // Closing: out to the right edge, then gone.
      x.value = withTiming(exitTo - box.value.left, timing, done => { if (done) scheduleOnRN(gone); });
      fade.value = withTiming(0.4, timing);
      return;
    }
    if (!item) return;
    // The same place moved (full screen and back): it lays out where it lands and glides there.
    if (before.left !== left || before.width !== width) {
      const from = box.value.left + x.value;
      box.value = { left, width };
      x.value = from - left;
      x.value = withTiming(0, timing, done => { if (done) scheduleOnRN(land); });
    }
    if (before.item && !sameItem(before.item, item)) {
      setLeaving({ item: before.item, back: move === 'pop' });
      setShown(item);
      step.value = 0;
      step.value = withTiming(1, timing, done => { if (done) scheduleOnRN(setLeaving, null); });
    }
  }, [item, left, width, exitTo, move, reduced, box, x, fade, step]);

  const place = useAnimatedStyle(() => placed(box.value.left, box.value.width, x.value, fade.value));
  // A step forward: the new one over the old, which steps back a little; a step back: the old one off the new.
  const front = useAnimatedStyle(() => ({ transform: [{ translateX: (1 - step.value) * box.value.width }] }));
  const under = useAnimatedStyle(() => ({ opacity: 1 - 0.4 * step.value, transform: [{ translateX: -0.12 * box.value.width * step.value }] }));
  const backFront = useAnimatedStyle(() => ({ transform: [{ translateX: step.value * box.value.width }] }));
  const backUnder = useAnimatedStyle(() => ({ opacity: 0.6 + 0.4 * step.value, transform: [{ translateX: -0.12 * box.value.width * (1 - step.value) }] }));

  if (!shown) return null;
  const current = <Animated.View key="shown" style={[StyleSheet.absoluteFill, leaving ? (leaving.back ? backUnder : front) : null]}>{children(shown)}</Animated.View>;
  const old = leaving ? <Animated.View key="leaving" pointerEvents="none" style={[StyleSheet.absoluteFill, leaving.back ? backFront : under]}>{children(leaving.item)}</Animated.View> : null;
  return (
    <AnimatedRestingBox resting={rest} style={[styles.glide, { shadowColor: colors.shadow }, place]}>
      {leaving?.back ? <>{current}{old}</> : <>{old}{current}</>}
    </AnimatedRestingBox>
  );
}

/** While something is open beside the chat, the sidebar slides over the chat behind a dim layer; a tap outside closes it. */
function Peek({ shown, left, onClose }: { shown: boolean; left: number; onClose: () => void }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const [mounted, setMounted] = useState(shown);
  const open = useSharedValue(shown ? 1 : 0);
  // Where it last landed: 1 over the chat, 0 away.
  const [rest, setRest] = useState(shown ? 1 : 0);
  if (shown && !mounted) setMounted(true);
  useEffect(() => {
    const land = () => {
      setRest(shown ? 1 : 0);
      if (!shown) setMounted(false);
    };
    open.value = withTiming(shown ? 1 : 0, duoTiming(reduced), done => { if (done) scheduleOnRN(land); });
  }, [shown, reduced, open]);
  const scrim = useAnimatedStyle(() => ({ opacity: open.value }));
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: (open.value - 1) * DUO_SIDE }] }));
  if (!mounted) return null;
  return (
    <>
      <AnimatedRestingBox resting={{ opacity: rest }} style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }, scrim]}>
        <Pressable testID="duo-peek-scrim" accessibilityRole="button" accessibilityLabel="Close the sidebar" onPress={onClose} style={StyleSheet.absoluteFill} />
      </AnimatedRestingBox>
      <AnimatedRestingBox resting={{ transform: [{ translateX: (rest - 1) * DUO_SIDE }] }} style={[styles.peek, { left, shadowColor: colors.shadow }, slide]}>
        <InColumn value><DuoSidebar peek /></InColumn>
      </AnimatedRestingBox>
    </>
  );
}

const styles = StyleSheet.create({
  band: { position: 'absolute', top: 0, bottom: 0, right: 0 },
  glide: { position: 'absolute', top: 0, bottom: 0, overflow: 'hidden', shadowOpacity: 0.16, shadowRadius: 14, shadowOffset: { width: -4, height: 0 } },
  edge: { position: 'absolute', top: 0, bottom: 0, width: 20 },
  sideButton: { position: 'absolute', top: 2 },
  peek: { position: 'absolute', top: 0, bottom: 0, width: DUO_SIDE, shadowOpacity: 0.25, shadowRadius: 18, shadowOffset: { width: 12, height: 0 } },
});
