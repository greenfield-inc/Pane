import * as Haptics from 'expo-haptics';
import { use, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  Easing,
  makeMutable,
  useAnimatedStyle,
  useReducedMotion,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN, scheduleOnUI } from 'react-native-worklets';

import { ScreenFocus } from '@/daemon';
import { fade } from '@/features/launch/fade';
import { useKeyboardVisible } from '@/features/layout/useKeyboardVisible';
import { useTheme } from '@/theme';
import { Icon, Text } from '@/ui';

import { arrivalOpacity, assignSlots, DECK, DECK_SLOTS, deckStep, DRAG_LOCK, dragPoses, enterPose, exitPose, flickAllowed, flickOutcome, PARKED_X, pressStepsFromJs, SETTLE_SHIELD_MS, settlesOnFinalize, stackOrder, stepTarget, TAP_SHIELD_MS } from './approvalDeckMotion';
import { raiseShield } from './tapShield';
import { createApprovalDeckStore, useShownApproval, type ApprovalDeckStore } from './approvalDeckStore';

/** The screen's left edge belongs to Back: a flick starts inside it. */
const BACK_EDGE = 20;
/**
 * New neighbours mount once stepping has been quiet this long. Mounting a card holds the UI thread
 * (about 300 ms on an emulator), which would freeze a motion mid-flight; two cards either side are
 * already mounted, so quick presses never need one sooner.
 */
const MOUNT_QUIET_MS = 350;
/**
 * React hears of a step (the pager count, the route) once its motion has played: a React commit
 * holds the UI thread, and one landing mid-motion freezes the cards for its length. Quick presses
 * make one update, after the last.
 */
const PUBLISH_AFTER_MS = 150;

/** One mounted card: which approval index it shows, and its pose. */
interface Slot {
  idx: SharedValue<number>;
  x: SharedValue<number>;
  y: SharedValue<number>;
  s: SharedValue<number>;
  o: SharedValue<number>;
  /** The "Sent" look, shown while an answered card leaves. */
  mark: SharedValue<number>;
  done: SharedValue<boolean>;
}

/** The deck's state on the UI thread, which is ahead of React while a step plays. */
interface DeckState {
  /** The index in the order of the card on top. */
  pos: SharedValue<number>;
  /** The slot holding it, or -1 while that card isn't mounted yet. */
  front: SharedValue<number>;
  count: SharedValue<number>;
  width: SharedValue<number>;
  reduced: SharedValue<boolean>;
  /** Counts steps played on the UI thread, so React knows when it has caught up. */
  seq: SharedValue<number>;
  lastDir: SharedValue<number>;
  /** A finger's Next or Previous already stepped on touch-down; the same press reaching JavaScript uses this up. */
  pressPlayed: SharedValue<boolean>;
  /** Where the tap shield is: over the deck while a card leaves, parked off it otherwise (TAP_SHIELD_MS). */
  shieldX: SharedValue<number>;
  /** A pan began moving the cards (its onStart ran) and hasn't finished. */
  panning: SharedValue<boolean>;
  /** The pan's sideways translation when it took the drag: the card follows the finger from there. */
  panFrom: SharedValue<number>;
  slots: readonly Slot[];
}

/** What the screen hands the card and the pager bar: the deck, and what to tell React after a step. */
export interface ApprovalDeckHandle {
  state: DeckState;
  /** This screen's shown approval, ahead of its route while stepping. */
  store: ApprovalDeckStore;
  onStepped: (to: number, seq: number) => void;
  /** Steps from JavaScript: a screen reader, a controller, or a press the UI thread didn't see. */
  step: (dir: 1 | -1) => void;
  /** The last step React has heard of (DeckState.seq). */
  seenSeq: () => number;
}

/**
 * The deck for an approval screen. Made once with the screen, from the approval it opens on, so
 * the first frame already draws that card.
 */
export function useApprovalDeck(order: readonly string[], routeId: string | undefined, onSettle: (id: string) => void): ApprovalDeckHandle {
  const [state] = useState<DeckState>(() => {
    const at = routeId ? order.indexOf(routeId) : -1;
    const slots = Array.from({ length: DECK_SLOTS }, (_, slot): Slot => ({
      idx: makeMutable(slot === 0 ? at : -1),
      x: makeMutable(slot === 0 && at >= 0 ? 0 : PARKED_X),
      y: makeMutable(0),
      s: makeMutable(1),
      o: makeMutable(slot === 0 && at >= 0 ? 1 : 0),
      mark: makeMutable(0),
      done: makeMutable(false),
    }));
    return {
      pos: makeMutable(at), front: makeMutable(at >= 0 ? 0 : -1), count: makeMutable(order.length), width: makeMutable(0),
      reduced: makeMutable(false), seq: makeMutable(0), lastDir: makeMutable(1), pressPlayed: makeMutable(false), shieldX: makeMutable(PARKED_X), panning: makeMutable(false), panFrom: makeMutable(0), slots,
    };
  });
  const latest = useRef<{ order: readonly string[]; seen: number; timer: ReturnType<typeof setTimeout> | null; onSettle: (id: string) => void }>({ order, seen: 0, timer: null, onSettle });
  const [store] = useState(() => createApprovalDeckStore(id => latest.current.onSettle(id)));
  useLayoutEffect(() => {
    latest.current.order = order;
    latest.current.onSettle = onSettle;
  });
  useEffect(() => () => {
    if (latest.current.timer) clearTimeout(latest.current.timer);
    store.dispose();
  }, [store]);
  const onStepped = (to: number, seq: number) => {
    // The id now, from the list the step was played on: one arriving meanwhile shifts the indexes.
    const id = latest.current.order[to];
    if (id) store.pend(id);
    if (latest.current.timer) clearTimeout(latest.current.timer);
    latest.current.timer = setTimeout(() => {
      latest.current.timer = null;
      latest.current.seen = seq;
      if (id) store.show(id);
    }, PUBLISH_AFTER_MS);
  };
  const step = (dir: 1 | -1) => {
    // A finger's press already played this step on its touch-down frame, however long it was held.
    if (!pressStepsFromJs({ playedOnTouch: state.pressPlayed.value })) {
      state.pressPlayed.value = false;
      return;
    }
    scheduleOnUI(() => {
      'worklet';
      stepDeck(state, onStepped, dir, 0, false);
    });
  };
  return { state, store, onStepped, step, seenSeq: () => latest.current.seen };
}

// Worklet functions capture what they call when they are defined, so each is defined after the ones it calls.
/** Fades `card` out, then parks it off the deck so it can't take a tap meant for the card on screen. */
function fadeOutAndPark(card: Slot, duration: number, easing?: (t: number) => number): void {
  'worklet';
  card.o.value = withTiming(0, fade(duration, easing), finished => {
    'worklet';
    if (!finished) return;
    cancelAnimation(card.x);
    card.x.value = PARKED_X;
  });
}

/** Out of sight at once, and parked. */
function hide(card: Slot): void {
  'worklet';
  cancelAnimation(card.o);
  cancelAnimation(card.x);
  card.o.value = 0;
  card.x.value = PARKED_X;
}

/** The card in `target` comes to the top from side `dir`; the card on top now leaves; anything else still on screen clears. */
function playMove(deck: DeckState, target: number, dir: 1 | -1, velocity: number, flicked: boolean): void {
  'worklet';
  const w = deck.width.value;
  const reduced = deck.reduced.value;
  const leaving = deck.front.value;
  let interrupted = false;
  raiseShield(deck.shieldX, TAP_SHIELD_MS);
  for (let slot = 0; slot < deck.slots.length; slot += 1) {
    const other = deck.slots[slot];
    if (slot === leaving || slot === target) continue;
    if (other.o.value > 0.01) {
      // A card still leaving from an earlier press: it goes now, so presses never queue behind it.
      interrupted = true;
      fadeOutAndPark(other, DECK.clear, Easing.out(Easing.quad));
      other.mark.value = withTiming(0, { duration: DECK.clear });
    }
  }
  if (leaving >= 0 && leaving !== target) {
    const card = deck.slots[leaving];
    if (card.o.value < 0.98 || card.s.value < 0.995) interrupted = true;
    const out = exitPose(dir, w, flicked, reduced);
    if (out) {
      card.x.value = withSpring(out.x, { ...DECK.exit, velocity: flicked ? velocity : 0 });
      card.y.value = withSpring(out.y, DECK.exit);
      card.s.value = withSpring(out.s, DECK.exit);
    }
    card.mark.value = card.done.value && !reduced ? 1 : 0;
    // fade(): with Reduce Motion on, Reanimated's default would cut a fade; a crossfade is what it keeps.
    if (reduced) fadeOutAndPark(card, DECK.reduced, Easing.linear);
    else if (card.done.value) fadeOutAndPark(card, DECK.doneFade, Easing.in(Easing.quad));
    else if (flicked) fadeOutAndPark(card, DECK.flickFade, Easing.linear);
    else fadeOutAndPark(card, DECK.fadeOut, Easing.out(Easing.quad));
  }
  deck.front.value = target;
  if (target < 0) return;
  const card = deck.slots[target];
  cancelAnimation(card.x);
  cancelAnimation(card.y);
  cancelAnimation(card.s);
  cancelAnimation(card.o);
  card.mark.value = 0;
  if (card.o.value < 0.02) {
    // Out of sight until now: it starts from its side of the deck.
    const start = enterPose(dir, w, reduced);
    card.x.value = start.x;
    card.y.value = start.y;
    card.s.value = start.s;
    card.o.value = arrivalOpacity(start.o, interrupted);
  }
  if (reduced) {
    card.x.value = 0;
    card.y.value = 0;
    card.s.value = 1;
    card.o.value = withTiming(1, fade(DECK.reduced, Easing.linear));
    return;
  }
  // A flick back keeps the finger's speed on the card it drew in.
  card.x.value = withSpring(0, { ...DECK.enter, velocity: flicked && dir === -1 ? velocity : 0 });
  card.y.value = withSpring(0, DECK.enter);
  card.s.value = withSpring(1, DECK.enter);
  card.o.value = withTiming(1, { duration: DECK.fadeIn, easing: Easing.out(Easing.cubic) });
}

/**
 * Moves the deck one card on the UI thread: the card on top leaves, its neighbour arrives, and
 * React hears about it after. A step that lands mid-flight starts every card from where it is
 * this frame; past either end nothing happens. A neighbour not mounted yet is asked of React,
 * which mounts it and plays the move (ApprovalDeck's layout effect). Returns what happened.
 */
function stepDeck(deck: DeckState, onStepped: (to: number, seq: number) => void, dir: 1 | -1, velocity: number, flicked: boolean): 'moved' | 'asked' | 'none' {
  'worklet';
  const mounted: number[] = [];
  for (let slot = 0; slot < deck.slots.length; slot += 1) mounted.push(deck.slots[slot].idx.value);
  const next = deckStep(deck.pos.value, dir, deck.count.value, mounted);
  if (next === null) {
    const to = stepTarget(deck.pos.value, dir, deck.count.value);
    if (to === null) return 'none';
    scheduleOnRN(onStepped, to, deck.seq.value);
    return 'asked';
  }
  const to = next.to;
  playMove(deck, next.slot, dir, velocity, flicked);
  deck.pos.value = to;
  deck.seq.value += 1;
  deck.lastDir.value = dir;
  scheduleOnRN(onStepped, to, deck.seq.value);
  return 'moved';
}

/** Puts `target` on top at rest with no motion: the first card, or a jump of more than one. */
function placeDeck(deck: DeckState, target: number): void {
  'worklet';
  for (let slot = 0; slot < deck.slots.length; slot += 1) {
    const card = deck.slots[slot];
    cancelAnimation(card.x);
    cancelAnimation(card.y);
    cancelAnimation(card.s);
    cancelAnimation(card.o);
    card.x.value = slot === target ? 0 : PARKED_X;
    card.y.value = 0;
    card.s.value = 1;
    card.o.value = slot === target ? 1 : 0;
    card.mark.value = 0;
  }
  deck.front.value = target;
}

/**
 * The approval card as a deck of mounted cards: the one on screen and two either side, so a
 * press or a flick moves cards that are already drawn, on the UI thread, on the frame the finger
 * lands. The route follows once stepping stops (approvalDeckStore).
 */
export function ApprovalDeck({ deck, routeId, order, renderCard, isDone }: {
  deck: ApprovalDeckHandle;
  /** The approval the route names. */
  routeId: string;
  /** The list the pager walks. */
  order: readonly string[];
  renderCard: (id: string) => ReactNode;
  /** The card was answered: it leaves looking done. */
  isDone: (id: string) => boolean;
}) {
  const { state, onStepped } = deck;
  const shown = useShownApproval(deck.store, routeId);
  const reduced = useReducedMotion();
  const keyboardVisible = useKeyboardVisible();
  const [slotIds, setSlotIds] = useState<readonly (string | null)[]>(() => Array.from({ length: DECK_SLOTS }, (_, slot) => (slot === 0 ? shown : null)));
  // The card that was on top before this one: it may still be leaving, so its slot is kept.
  const [shownBefore, setShownBefore] = useState({ now: shown, before: shown });
  if (shownBefore.now !== shown) setShownBefore({ now: shown, before: shownBefore.now });
  // A card the deck must show and hasn't mounted mounts at once; the rest wait for quiet (MOUNT_QUIET_MS).
  const assigned = slotIds.includes(shown) ? slotIds : assignSlots(slotIds, order, shown, slot => slotIds[slot] === shownBefore.before || slotIds[slot] === shownBefore.now);
  if (assigned !== slotIds) setSlotIds(assigned);
  useEffect(() => {
    const timer = setTimeout(() => setSlotIds(current => assignSlots(current, order, shown, slot => current[slot] === shown)), MOUNT_QUIET_MS);
    return () => clearTimeout(timer);
  }, [order, shown]);

  // Tell the UI thread what React now knows: which index each slot shows, and (once React has
  // caught up with every step) which card is on top, playing the move when it came from elsewhere
  // (the route, an answer given on another screen).
  const idxs = assigned.map(id => (id === null ? -1 : order.indexOf(id)));
  const dones = assigned.map(id => id !== null && isDone(id));
  const shownSlot = assigned.indexOf(shown);
  const shownAt = order.indexOf(shown);
  const count = order.length;
  useLayoutEffect(() => {
    const seen = deck.seenSeq();
    scheduleOnUI(() => {
      'worklet';
      state.reduced.value = reduced;
      state.count.value = count;
      for (let slot = 0; slot < state.slots.length; slot += 1) {
        state.slots[slot].idx.value = idxs[slot];
        state.slots[slot].done.value = dones[slot];
      }
      if (state.seq.value !== seen) {
        // The UI thread is ahead: a step React hasn't heard of yet. If its card wasn't mounted, it is now.
        if (state.front.value < 0) {
          for (let slot = 0; slot < state.slots.length; slot += 1) {
            if (state.slots[slot].idx.value === state.pos.value) playMove(state, slot, state.lastDir.value === -1 ? -1 : 1, 0, false);
          }
        }
        return;
      }
      if (shownSlot < 0 || shownAt < 0) return;
      if (state.front.value === shownSlot) {
        state.pos.value = shownAt;
        return;
      }
      const from = state.pos.value;
      const leavingGone = state.front.value >= 0 && state.slots[state.front.value].idx.value < 0;
      if (state.front.value < 0 || (!leavingGone && Math.abs(shownAt - from) > 1)) placeDeck(state, shownSlot);
      else playMove(state, shownSlot, leavingGone || shownAt >= from ? 1 : -1, 0, false);
      state.pos.value = shownAt;
    });
  });

  const pan = Gesture.Pan()
    .enabled(flickAllowed({ keyboardVisible }))
    .activeOffsetX([-DRAG_LOCK.activeX, DRAG_LOCK.activeX])
    .failOffsetY([-DRAG_LOCK.failY, DRAG_LOCK.failY])
    .hitSlop({ left: -BACK_EDGE })
    .onStart(event => {
      state.panning.value = true;
      state.panFrom.value = event.translationX;
      const front = state.front.value;
      if (front >= 0) {
        cancelAnimation(state.slots[front].x);
      }
    })
    .onUpdate(event => {
      const front = state.front.value;
      // Under Reduce Motion the card still follows the finger (dragPoses); a step plays as a crossfade.
      if (front < 0) return;
      const next = slotAt(state, state.pos.value + 1);
      const previous = slotAt(state, state.pos.value - 1);
      const poses = dragPoses(event.translationX - state.panFrom.value, state.width.value, next >= 0, previous >= 0, state.reduced.value);
      setPose(state.slots[front], poses.front);
      if (next >= 0) {
        if (poses.next) setPose(state.slots[next], poses.next);
        else hide(state.slots[next]);
      }
      if (previous >= 0) {
        if (poses.previous) setPose(state.slots[previous], poses.previous);
        else hide(state.slots[previous]);
      }
    })
    .onEnd(event => {
      const has = (dir: 1 | -1) => stepTarget(state.pos.value, dir, state.count.value) !== null;
      const drag = { dx: event.translationX - state.panFrom.value, dy: event.translationY, vx: event.velocityX, vy: event.velocityY, width: state.width.value };
      const outcome = flickOutcome(drag, { previous: has(-1), next: has(1) });
      const stepped = outcome === 'next' || outcome === 'previous' ? stepDeck(state, onStepped, outcome === 'next' ? 1 : -1, event.velocityX, true) : 'none';
      if (stepped !== 'none') scheduleOnRN(landed);
      if (stepped === 'moved') return;
      if (outcome === 'refused') scheduleOnRN(refused);
      settleBack(state, event.velocityX);
    })
    .onFinalize((_event, success) => {
      const started = state.panning.value;
      state.panning.value = false;
      if (settlesOnFinalize({ started, success })) settleBack(state, 0);
    });

  return (
    <GestureDetector gesture={pan}>
      <View testID="approval-flick" style={styles.fill} onLayout={({ nativeEvent: { layout } }) => { state.width.value = layout.width; }}>
        {assigned.map((id, slot) => (
          // Keyed by slot: a slot's card changes only while it is out of sight.
          <DeckCard key={slot} slot={state.slots[slot]} front={slot === shownSlot} z={id === null ? 0 : stackOrder(idxs[slot], count)} id={id} renderCard={renderCard} />
        ))}
        <TapShield x={state.shieldX} z={count + 2} />
      </View>
    </GestureDetector>
  );
}

const landed = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
const refused = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);

/** The slot showing order index `at`, or -1. */
function slotAt(deck: DeckState, at: number): number {
  'worklet';
  if (at < 0 || at >= deck.count.value) return -1;
  for (let slot = 0; slot < deck.slots.length; slot += 1) if (deck.slots[slot].idx.value === at) return slot;
  return -1;
}

function setPose(card: Slot, pose: { x: number; y: number; s: number; o: number }): void {
  'worklet';
  cancelAnimation(card.y);
  cancelAnimation(card.s);
  cancelAnimation(card.o);
  card.x.value = pose.x;
  card.y.value = pose.y;
  card.s.value = pose.s;
  card.o.value = pose.o;
}

/** A drag let go short of a flip: the top card springs back and its neighbours slip away again. */
function settleBack(deck: DeckState, velocity: number): void {
  'worklet';
  const front = deck.front.value;
  if (front < 0) return;
  // Its neighbours fade away: hold taps until they are gone, so none reaches them.
  raiseShield(deck.shieldX, SETTLE_SHIELD_MS);
  const card = deck.slots[front];
  card.x.value = withSpring(0, { ...DECK.back, velocity });
  card.y.value = withSpring(0, DECK.back);
  card.s.value = withSpring(1, DECK.back);
  card.o.value = withTiming(1, { duration: DECK.fadeIn });
  const w = deck.width.value;
  const next = slotAt(deck, deck.pos.value + 1);
  if (next >= 0 && deck.slots[next].o.value > 0) {
    const under = enterPose(1, w, false);
    deck.slots[next].y.value = withSpring(under.y, DECK.back);
    deck.slots[next].s.value = withSpring(under.s, DECK.back);
    fadeOutAndPark(deck.slots[next], DECK.fadeIn);
  }
  const previous = slotAt(deck, deck.pos.value - 1);
  if (previous >= 0 && deck.slots[previous].o.value > 0) {
    deck.slots[previous].x.value = withSpring(-w, { ...DECK.back, velocity });
    fadeOutAndPark(deck.slots[previous], DECK.fadeIn * 2, Easing.in(Easing.quad));
  }
}

/**
 * One mounted card. It draws its approval itself, so a step (which changes only `front`) renders no
 * card again. Every card takes touches: the ones out of sight are parked off the deck on the UI
 * thread, so a tap right after a step reaches the card now on screen before React hears of it.
 * The screen reader follows React's `front`.
 */
function DeckCard({ slot, front, z, id, renderCard }: { slot: Slot; front: boolean; z: number; id: string | null; renderCard: (id: string) => ReactNode }) {
  const theme = useTheme();
  const { x, y, s, o, mark } = slot;
  const style = useAnimatedStyle(() => ({ opacity: o.value, transform: [{ translateX: x.value }, { translateY: y.value }, { scale: s.value }] }));
  const markStyle = useAnimatedStyle(() => ({ opacity: mark.value }));
  // A parked card's controls take no controller focus: only the one on screen can be pressed.
  const focused = use(ScreenFocus) && front;
  return (
    <Animated.View
      importantForAccessibility={front ? 'auto' : 'no-hide-descendants'}
      accessibilityElementsHidden={!front}
      style={[StyleSheet.absoluteFill, { zIndex: z, backgroundColor: theme.colors.background }, style]}
    >
      <ScreenFocus value={focused}>{id === null ? null : renderCard(id)}</ScreenFocus>
      <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[StyleSheet.absoluteFill, styles.done, { borderColor: theme.colors.success }, markStyle]}>
        <View style={[styles.donePill, { backgroundColor: theme.colors.success, borderRadius: theme.radius.md }]}>
          <Icon ios="checkmark" android="check" size={14} color={theme.colors.onAccent} />
          <Text variant="footnote" style={{ color: theme.colors.onAccent, fontWeight: '600' }}>Sent</Text>
        </View>
      </Animated.View>
    </Animated.View>
  );
}

/**
 * Over the deck while a card leaves (TAP_SHIELD_MS), parked off it otherwise. Touching it does
 * nothing, so a tap in that moment reaches neither card; the flick on the deck still works.
 */
function TapShield({ x, z }: { x: SharedValue<number>; z: number }) {
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  return <Animated.View testID="approval-deck-shield" accessible={false} importantForAccessibility="no-hide-descendants" style={[StyleSheet.absoluteFill, { zIndex: z }, style]} />;
}

/**
 * Next or Previous in the pager bar, played on the UI thread on the frame the finger lands, not
 * after the press reaches JavaScript. The button inside still draws its press and says what it is
 * to a screen reader; its own press (a screen reader's, a controller's) steps from JavaScript.
 */
export function DeckStepTouch({ deck, dir, enabled, children }: { deck: ApprovalDeckHandle; dir: 1 | -1; enabled: boolean; children: ReactNode }) {
  const { state, onStepped } = deck;
  const touch = Gesture.Manual()
    .enabled(enabled)
    .onTouchesDown((_event, manager) => {
      // Only a press that stepped: one that didn't leaves the button's own press to step from JavaScript.
      state.pressPlayed.value = stepDeck(state, onStepped, dir, 0, false) !== 'none';
      // Never claims the touch: the button keeps its own press.
      manager.fail();
    });
  return <GestureDetector gesture={touch}><View collapsable={false}>{children}</View></GestureDetector>;
}

const styles = StyleSheet.create({
  fill: { flex: 1, overflow: 'hidden' },
  done: { borderWidth: 2 },
  donePill: { position: 'absolute', top: 12, right: 12, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3 },
});
