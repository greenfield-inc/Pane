import { createContext, use, useEffect, useState, type ReactNode } from 'react';
import { StyleSheet, type DimensionValue, type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  makeMutable,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import { useTheme } from '@/theme';

import { SKELETON_REVEAL_MS, SKELETON_UNDERLAY_MS, skeletonReveal, skeletonStart, skeletonState } from './skeletonTiming';

/**
 * One breathe for every bone in the app, so all skeletons on screen step together: opacity
 * 1 → 0.5 → 1 over 2 s in five steps each way, about five repaints a second, on the UI thread.
 * It runs only while a bone is mounted.
 */
const breathe = makeMutable(1);
let breathingBones = 0;
let breathing = false;
function startBreathing() {
  breathingBones += 1;
  if (breathing) return;
  breathing = true;
  const step = { duration: 1_000, easing: Easing.steps(5) };
  breathe.value = withRepeat(withSequence(withTiming(0.5, step), withTiming(1, step)), -1);
}
function stopBreathing() {
  breathingBones -= 1;
  if (breathingBones > 0) return;
  // Bones that replace these in the same commit (a skeleton fading out over its content) mount
  // after this cleanup: stop only if none did, so the breathe carries on where it was instead of
  // restarting at full strength for a frame.
  queueMicrotask(() => {
    if (breathingBones > 0 || !breathing) return;
    breathing = false;
    cancelAnimation(breathe);
    breathe.value = 1;
  });
}

/** False for the first 150 ms of a load: the skeleton keeps the screen's shape, blank. */
const BonesShown = createContext(true);

export interface SkeletonProps {
  width?: DimensionValue;
  height?: number;
  radius?: number;
  style?: StyleProp<ViewStyle>;
}

/** A placeholder bone in the footprint of what loads. It holds still under Reduce Motion. */
export function Skeleton({ width = '100%', height = 16, radius, style }: SkeletonProps) {
  const theme = useTheme();
  const reduceMotion = useReducedMotion();
  const shown = use(BonesShown);
  useEffect(() => {
    if (reduceMotion) return undefined;
    startBreathing();
    return stopBreathing;
  }, [reduceMotion]);
  const pulse = useAnimatedStyle(() => ({ opacity: shown ? (reduceMotion ? 1 : breathe.value) : 0 }));

  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{ width, height, borderRadius: radius ?? theme.radius.sm, backgroundColor: theme.colors.skeleton }, style, pulse]}
    />
  );
}

/** The last skeleton to leave the screen, so one that takes over from it continues its timing. */
let lastEnded: { started: number; ended: number } | null = null;

/** Whether a skeleton is up, its bones show, and the content that replaces it fades in. */
function useSkeletonHold(loading: boolean) {
  const [span, setSpan] = useState<{ started: number; ended: number | null } | null>(() => (loading ? { started: Date.now(), ended: null } : null));
  // The time the timer last woke this up. Render reads time only through state, so the React
  // Compiler recomputes the hold whenever the clock moves.
  const [clock, setClock] = useState(Date.now);
  if (loading && (span === null || span.ended !== null)) setSpan({ started: Date.now(), ended: null });
  if (!loading && span !== null && span.ended === null) setSpan({ started: span.started, ended: Date.now() });
  const state = span ? skeletonState(span.started, span.ended, Math.max(clock, span.ended ?? span.started)) : null;
  const changeAt = state?.changeAt ?? null;
  const showing = state?.skeleton ?? false;
  const started = span?.started ?? 0;
  // After the commit, when a skeleton this one replaced has run its cleanup: take over its timing.
  useEffect(() => {
    if (!showing) return;
    const handed = skeletonStart(started, lastEnded);
    if (handed !== started) setSpan(current => (current && current.ended === null ? { started: handed, ended: null } : current));
  }, [showing, started]);
  useEffect(() => {
    if (!showing) return undefined;
    return () => { lastEnded = { started, ended: Date.now() }; };
  }, [showing, started]);
  // A timer that fires a moment before `changeAt` moves the clock, which arms it again.
  useEffect(() => {
    if (changeAt === null) return undefined;
    const timer = setTimeout(() => setClock(Date.now()), Math.max(0, changeAt - Date.now()));
    return () => clearTimeout(timer);
  }, [changeAt, clock]);
  return state ?? { skeleton: false, bones: false, reveal: false };
}

/**
 * The one way to swap a skeleton for what it stands in for, as on the desktop: the skeleton's
 * bones wait 150 ms, a shown skeleton stays 300 ms, and then the content takes its place. The
 * content lays out at once, in the caller's own wrapper and `style`, and the bones fade out on top
 * of it, so the swap never passes through a blank (white in a light theme) frame and nothing moves.
 * Pass `loading` only while there is nothing to show: content the screen already has never gets a
 * skeleton. `style` lays out the content's wrapper (`{ flex: 1 }` for a screen body).
 */
export function SkeletonSwap({ loading, skeleton, children, style, fade = true }: {
  loading: boolean;
  skeleton: ReactNode;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** False when the skeleton already draws part of the content (a screen's top bar), which must not fade again. */
  fade?: boolean;
}) {
  const hold = useSkeletonHold(loading);
  if (hold.skeleton) return <BonesShown value={hold.bones}>{skeleton}</BonesShown>;
  return (
    <Animated.View style={style}>
      {children}
      {/* Positioned absolutely, so it takes no part in the wrapper's layout. */}
      {skeletonReveal({ fade, reveal: hold.reveal }) ? <BonesLeaving skeleton={skeleton} /> : null}
    </Animated.View>
  );
}

/** The skeleton over the content that replaced it, fading out, then gone. */
function BonesLeaving({ skeleton }: { skeleton: ReactNode }) {
  const [gone, setGone] = useState(false);
  const shown = useSharedValue(1);
  useEffect(() => {
    shown.value = withTiming(0, { duration: SKELETON_REVEAL_MS });
    const t = setTimeout(() => setGone(true), SKELETON_UNDERLAY_MS);
    return () => clearTimeout(t);
  }, [shown]);
  const style = useAnimatedStyle(() => ({ opacity: shown.value }));
  if (gone) return null;
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, leavingStyles.box, style]}
    >
      <BonesShown value>{skeleton}</BonesShown>
    </Animated.View>
  );
}

const leavingStyles = StyleSheet.create({ box: { overflow: 'hidden' } });
