import * as Haptics from 'expo-haptics';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';

import { useKeyboardVisible } from '@/features/layout/useKeyboardVisible';
import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

import { approvalNeighbours, flickAllowed, flickOutcome } from './approvals';
import { stepApproval, useShownApproval } from './approvalSwitchStore';

/**
 * PROTOTYPE (approval-switch options). How the approval card changes when the screen steps to
 * another approval: 0 today's FlickCard, 1 Glide, 2 Deck, 3 Lift. Read at build time.
 */
export type ApprovalMotion = 0 | 1 | 2 | 3;
const RAW = Number(process.env.EXPO_PUBLIC_APPROVAL_MOTION ?? '0');
export const APPROVAL_MOTION: ApprovalMotion = RAW === 1 || RAW === 2 || RAW === 3 ? RAW : 0;

/** The screen's left edge belongs to Back: a flick starts inside it. */
const BACK_EDGE = 20;
// Critically damped springs: response 0.16 s settles (1 %) in ~170 ms; exits use 0.13 s.
const ENTER = { stiffness: 1542, damping: 78.5, mass: 1 };
const EXIT = { stiffness: 2335, damping: 96.7, mass: 1 };
const BACK = { stiffness: 900, damping: 60, mass: 1 };
const FADE_IN = { duration: 130, easing: Easing.out(Easing.cubic) };
const FADE_OUT = { duration: 90, easing: Easing.out(Easing.quad) };
const REDUCED = { duration: 120, easing: Easing.linear };
const GLIDE = 28;
const LIFT_IN = 12;
const LIFT_OUT = 10;
/** Neighbours mount this long after a step, so a quick second press isn't held up by a mount. */
const MOUNT_NEIGHBOURS_MS = 240;

type Role = 'front' | 'leaving' | 'hidden';
interface Entry { n: number; id: string; role: Role; gen: number; dir: 1 | -1; flicked: boolean; done: boolean }

interface Shared {
  width: SharedValue<number>;
  /** The finger's travel, applied to the layer `owner` names. */
  drag: SharedValue<number>;
  owner: SharedValue<number>;
  /** Release velocity of the flick that committed, for the leaving card to keep. */
  flingV: SharedValue<number>;
}

let layerCount = 1;

/**
 * The approval card as a small deck: the card on screen, its previous and next approvals already
 * mounted out of sight, and the card leaving. A step only changes roles, so the motion starts on
 * the UI thread at once; the route follows later (approvalSwitchStore). A step mid-flight
 * retargets from wherever each card is, and an older ghost disappears at once.
 */
export function ApprovalSwitch({ motion, routeId, order, renderCard, isDone }: {
  motion: Exclude<ApprovalMotion, 0>;
  /** The approval the route names. */
  routeId: string;
  /** The list the pager walks. */
  order: readonly string[];
  renderCard: (id: string) => ReactNode;
  /** The card was answered: it leaves looking done. */
  isDone: (id: string) => boolean;
}) {
  const shown = useShownApproval(routeId);
  const reduced = useReducedMotion();
  const keyboardVisible = useKeyboardVisible();
  const width = useSharedValue(0);
  const drag = useSharedValue(0);
  const owner = useSharedValue(-1);
  const flingV = useSharedValue(0);
  const shared = useMemo<Shared>(() => ({ width, drag, owner, flingV }), [width, drag, owner, flingV]);
  const flicked = useRef(false);
  const [entries, setEntries] = useState<Entry[]>(() => withNeighbours([{ n: 0, id: shown, role: 'front', gen: 0, dir: 1, flicked: false, done: false }], order, shown));
  const front = entries.find(entry => entry.role === 'front');

  // Derived during render: roles change in the same commit as the step, and a card that wasn't
  // mounted yet mounts already at its starting pose.
  if (front?.id !== shown) {
    const from = front ? order.indexOf(front.id) : -1;
    const to = order.indexOf(shown);
    const dir: 1 | -1 = from >= 0 && to >= 0 && to < from ? -1 : 1;
    const fl = flicked.current;
    flicked.current = false;
    const next: Entry[] = entries.map(entry => {
      if (entry.id === shown) return { ...entry, role: 'front', gen: entry.gen + 1, dir, flicked: fl };
      if (entry.role === 'front') return { ...entry, role: 'leaving', gen: entry.gen + 1, dir, flicked: fl, done: isDone(entry.id) };
      if (entry.role === 'leaving') return { ...entry, role: 'hidden', gen: entry.gen + 1 };
      return entry;
    });
    if (!next.some(entry => entry.id === shown)) next.push({ n: layerCount++, id: shown, role: 'front', gen: 1, dir, flicked: fl, done: false });
    setEntries(next);
  }

  // Once a step has played: drop what is no longer a neighbour, mount the new neighbours.
  useEffect(() => {
    const timer = setTimeout(() => setEntries(current => withNeighbours(current, order, shown)), MOUNT_NEIGHBOURS_MS);
    return () => clearTimeout(timer);
  }, [order, shown]);

  const frontN = front?.n ?? -1;
  const frontGen = front?.gen ?? 0;
  useLayoutEffect(() => {
    // After the layers' own effects: they read the finger's travel first, then the new card takes the finger.
    scheduleOnUI(() => {
      'worklet';
      if (owner.value !== frontN) {
        cancelAnimation(drag);
        drag.value = 0;
        owner.value = frontN;
      }
    });
  }, [frontN, frontGen, owner, drag]);

  const { previous, next } = approvalNeighbours(order, shown);
  const flip = (to: 'next' | 'previous') => {
    flicked.current = true;
    if (!stepApproval(order, routeId, to)) {
      flicked.current = false;
      return;
    }
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  };
  const refused = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);

  const pan = Gesture.Pan()
    .enabled(flickAllowed({ keyboardVisible }))
    .activeOffsetX([-16, 16])
    .failOffsetY([-12, 12])
    .hitSlop({ left: -BACK_EDGE })
    .onStart(() => {
      cancelAnimation(drag);
      owner.value = frontN;
    })
    .onUpdate(event => {
      const open = event.translationX < 0 ? next !== null : previous !== null;
      drag.value = open ? event.translationX : event.translationX / 4;
    })
    .onEnd(event => {
      const outcome = flickOutcome({ dx: event.translationX, vx: event.velocityX, width: width.value }, { previous, next });
      if (outcome === 'next' || outcome === 'previous') {
        const dir = outcome === 'next' ? 1 : -1;
        flingV.value = event.velocityX;
        // Keep the finger's speed on the UI thread at once; the roles change a frame or two later.
        if (motion !== 3) drag.value = withSpring(-dir * width.value, { ...EXIT, velocity: event.velocityX });
        scheduleOnRN(flip, outcome);
        return;
      }
      if (outcome === 'refused') scheduleOnRN(refused);
      drag.value = withSpring(0, { ...BACK, velocity: event.velocityX });
    })
    .onFinalize((_event, success) => {
      if (!success) drag.value = withSpring(0, BACK);
    });

  // One element per card, so a step (or the route catching up) re-renders no card; new data (a new renderCard) renders them again.
  const cards = useMemo(() => new Map<string, ReactNode>(), [renderCard]); // eslint-disable-line react-hooks/exhaustive-deps -- renderCard changes only with the data
  const card = (id: string) => {
    let node = cards.get(id);
    if (node === undefined) {
      node = renderCard(id);
      cards.set(id, node);
    }
    return node;
  };

  return (
    <GestureDetector gesture={pan}>
      <View testID="approval-flick" style={styles.fill} onLayout={({ nativeEvent: { layout } }) => { width.value = layout.width; }}>
        {entries.map(entry => (
          <SwitchLayer key={entry.id} entry={entry} motion={motion} reduced={reduced} shared={shared} peeks={motion === 2 && entry.id === next && entry.role === 'hidden'}>
            {card(entry.id)}
          </SwitchLayer>
        ))}
      </View>
    </GestureDetector>
  );
}

/** The layers a card on screen keeps: itself, the card leaving, and its two neighbours, mounted. */
function withNeighbours(entries: Entry[], order: readonly string[], shown: string): Entry[] {
  const { previous, next } = approvalNeighbours(order, shown);
  const keep = new Set([shown, previous, next].filter((id): id is string => id !== null));
  const kept = entries.filter(entry => keep.has(entry.id) || entry.role === 'front');
  for (const id of keep) {
    if (!kept.some(entry => entry.id === id)) kept.push({ n: layerCount++, id, role: 'hidden', gen: 0, dir: 1, flicked: false, done: false });
  }
  return kept.length === entries.length && kept.every((entry, at) => entry === entries[at]) ? entries : kept;
}

/** Which layer draws on top: Deck's card on the top of the pile, else the card arriving. */
function zOf(motion: number, entry: Entry): number {
  if (entry.role === 'hidden') return 0;
  if (motion === 2) {
    // Forward: the card you leave is the top of the deck and slides off it. Back: the earlier card drops on top.
    if (entry.role === 'leaving') return entry.dir === 1 ? 2 : 1;
    return entry.dir === 1 ? 1 : 2;
  }
  return entry.role === 'front' ? 2 : 1;
}

interface Pose { x: number; y: number; s: number; o: number }
const REST: Pose = { x: 0, y: 0, s: 1, o: 1 };
const GONE: Pose = { x: 0, y: 0, s: 1, o: 0 };

/** Where a card arriving from `dir` starts. */
function enterPose(motion: number, dir: 1 | -1, width: number, reduced: boolean): Pose {
  'worklet';
  if (reduced) return { x: 0, y: 0, s: 1, o: 0 };
  if (motion === 1) return { x: dir * GLIDE, y: 0, s: 0.985, o: 0 };
  if (motion === 2) return dir === 1 ? { x: 0, y: 10, s: 0.95, o: 0.4 } : { x: -0.4 * width, y: 0, s: 1, o: 0 };
  return { x: 0, y: dir * LIFT_IN, s: 1, o: 0 };
}

const SwitchLayer = memo(function SwitchLayer({ entry, motion, reduced, shared, peeks, children }: {
  entry: Entry; motion: number; reduced: boolean; shared: Shared; peeks: boolean; children: ReactNode;
}) {
  const theme = useTheme();
  const { width, drag, owner, flingV } = shared;
  const start = entry.role === 'hidden' ? GONE : entry.gen === 0 ? REST : enterPose(motion, entry.dir, width.value, reduced);
  const x = useSharedValue(start.x);
  const y = useSharedValue(start.y);
  const s = useSharedValue(start.s);
  const o = useSharedValue(start.o);
  /** 1 while this layer is Deck's next card, drawn under a leftward drag. */
  const peek = useSharedValue(peeks ? 1 : 0);
  const mounted = useRef(false);
  const n = entry.n;

  useLayoutEffect(() => {
    peek.value = peeks ? 1 : 0;
  }, [peeks, peek]);

  useLayoutEffect(() => {
    const first = !mounted.current;
    mounted.current = true;
    const { role, dir, flicked, done } = entry;
    if (first && role !== 'front') return;
    scheduleOnUI(() => {
      'worklet';
      const w = width.value;
      if (role === 'hidden') {
        // An older ghost (or a neighbour) goes at once: presses never queue behind it.
        cancelAnimation(o);
        o.value = 0;
        return;
      }
      if (role === 'front') {
        if (peek.value === 1 && owner.value !== n) {
          // Deck: take over the pose the drag gave it, then rise the rest of the way.
          const p = Math.min(1, Math.abs(drag.value) / Math.max(1, w));
          x.value = 0;
          s.value = 0.95 + 0.05 * p;
          y.value = 10 * (1 - p);
          o.value = drag.value < 0 ? 0.4 + 0.6 * p : 0.4;
        } else if (!first) {
          // A mounted neighbour was out of sight: start it from its side (from where it is, if it was leaving).
          const startPose = enterPose(motion, dir, w, reduced);
          if (o.value < 0.02) {
            x.value = startPose.x;
            y.value = startPose.y;
            s.value = startPose.s;
            o.value = startPose.o;
          }
        }
        peek.value = 0;
        const t = reduced ? REDUCED : null;
        x.value = t ? withTiming(0, t) : withSpring(0, { ...ENTER, velocity: flicked && motion === 1 ? flingV.value * 0.15 : 0 });
        y.value = t ? withTiming(0, t) : withSpring(0, ENTER);
        s.value = t ? withTiming(1, t) : withSpring(1, ENTER);
        o.value = withTiming(1, t ?? FADE_IN);
        return;
      }
      // Leaving: fold the finger's travel into this card, so nothing jumps when the new card takes the finger.
      if (owner.value === n) {
        const travel = drag.value;
        if (motion === 3) {
          // Lift drew a quarter of the travel and faded with it: keep exactly that.
          o.value = o.value * (1 - 0.6 * Math.min(1, Math.abs(travel) / Math.max(1, w)));
          x.value = x.value + travel * 0.25;
        } else x.value = x.value + travel;
        owner.value = -1;
      }
      const out = reduced ? null
        : motion === 1 ? { x: flicked ? -dir * w : -dir * GLIDE, y: 0, s: 0.985 }
        : motion === 2 ? (dir === 1 ? { x: flicked ? -w : -0.4 * w, y: 0, s: 1 } : { x: 0, y: 10, s: 0.95 })
        : { x: x.value, y: -dir * LIFT_OUT, s: 1 };
      if (out) {
        x.value = withSpring(out.x, { ...EXIT, velocity: flicked ? flingV.value : 0 });
        y.value = withSpring(out.y, EXIT);
        s.value = withSpring(out.s, EXIT);
      }
      // A done card stays readable a little longer, so its check is seen as it goes.
      o.value = withTiming(0, reduced ? REDUCED : done ? { duration: 170, easing: Easing.in(Easing.quad) } : flicked && motion !== 3 ? { duration: 160, easing: Easing.linear } : FADE_OUT);
    });
  }, [entry.gen]); // eslint-disable-line react-hooks/exhaustive-deps -- a layer animates when its role changes, from where it is

  const style = useAnimatedStyle(() => {
    const travel = owner.value === n ? drag.value : 0;
    const w = Math.max(1, width.value);
    if (peek.value === 1) {
      const p = Math.min(1, Math.abs(drag.value) / w);
      return { opacity: drag.value < -1 ? 0.4 + 0.6 * p : 0, transform: [{ translateX: 0 }, { translateY: 10 * (1 - p) }, { scale: 0.95 + 0.05 * p }] };
    }
    if (motion === 3) {
      // Lift follows the finger a quarter of the way and fades toward the flip.
      const p = Math.min(1, Math.abs(travel) / w);
      return { opacity: o.value * (1 - 0.6 * p), transform: [{ translateX: x.value + travel * 0.25 }, { translateY: y.value }, { scale: s.value }] };
    }
    return { opacity: o.value, transform: [{ translateX: x.value + travel }, { translateY: y.value }, { scale: s.value }] };
  });

  const front = entry.role === 'front';
  return (
    <Animated.View
      pointerEvents={front ? 'auto' : 'none'}
      importantForAccessibility={front ? 'auto' : 'no-hide-descendants'}
      accessibilityElementsHidden={!front}
      style={[StyleSheet.absoluteFill, { zIndex: zOf(motion, entry), backgroundColor: theme.colors.background }, style]}
    >
      {children}
      {entry.role === 'leaving' && entry.done ? <DoneMark /> : null}
    </Animated.View>
  );
});

/** The answered card's look as it leaves: a green edge and a "Sent" check. */
function DoneMark() {
  const theme = useTheme();
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.done, { borderColor: theme.colors.success }]}>
      <View style={[styles.donePill, { backgroundColor: theme.colors.success, borderRadius: theme.radius.md }]}>
        <Icon ios="checkmark" android="check" size={14} color={theme.colors.onAccent} />
        <Text variant="footnote" style={{ color: theme.colors.onAccent, fontWeight: '600' }}>Sent</Text>
      </View>
    </View>
  );
}

/**
 * Lift's pager count: the new number rolls in from below (Next) or above (Previous) in a fixed,
 * clipped box, so the bar never moves.
 */
export function RollingCount({ text, dir, children }: { text: string; dir: 1 | -1; children: ReactNode }) {
  return (
    <View style={styles.roll}>
      <RollIn key={text} dir={dir}>{children}</RollIn>
    </View>
  );
}

function RollIn({ dir, children }: { dir: 1 | -1; children: ReactNode }) {
  const reduced = useReducedMotion();
  const y = useSharedValue(reduced ? 0 : dir * 10);
  const o = useSharedValue(0);
  useEffect(() => {
    y.value = reduced ? 0 : withSpring(0, ENTER);
    o.value = withTiming(1, reduced ? REDUCED : FADE_IN);
  }, [o, y, reduced]);
  const style = useAnimatedStyle(() => ({ opacity: o.value, transform: [{ translateY: y.value }] }));
  return <Animated.View style={style}>{children}</Animated.View>;
}

const styles = StyleSheet.create({
  fill: { flex: 1, overflow: 'hidden' },
  done: { borderWidth: 2 },
  donePill: { position: 'absolute', top: 12, right: 12, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3 },
  roll: { overflow: 'hidden', alignItems: 'center' },
});
