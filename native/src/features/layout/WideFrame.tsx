import { useNavigationContainerRef } from 'expo-router';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import Animated, { Easing, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { ScreenFocus } from '@/daemon';
import { closedAny } from '@/features/app/reopenScreen';
import { ArchiveHoldProvider } from '@/features/approvals/ArchiveUndo';
import { HomeScreen } from '@/features/home/HomeScreen';
import { useReducedTransparency, useTheme } from '@/theme';
import { GLASS_MOTION, pageStyle, SPRING } from '@/ui';

import { ReachesColumn, StatusColumnWidth } from './BesideColumn';
import { StripHost } from './ControlStrip';
import { ColumnHandle } from './ColumnHandle';
import { HomeOver } from './HomeOver';
import { columnWidth, hasStatusColumn } from './statusColumn';
import { InColumn, LandingWidth, noteScreenClosed, useRail, useWideLayout } from './wideLayout';
import { columnRange, columnStops, homeColumnWidth, orientationOf, RAIL_WIDTH } from './windowRule';

/**
 * The signed-in app's frame. In a wide window Home is docked in a column to the left of the stack;
 * otherwise the stack fills the window and its root is Home. The stack keeps its place in the tree
 * either way, so folding, unfolding and collapsing only change widths: nothing open is remounted.
 *
 * One shared value, `edge`, is where Home's column visibly ends. Every change of width (a resize,
 * collapsing to the rail and back, unfolding) springs `edge` from where it is to where the rule
 * says, so a change that interrupts another starts from the current frame, never from a jump.
 * The open screen rides `edge` on a transform and is laid out at most twice per change (at the
 * wider of its two widths for the flight, then at its own on landing), so a terminal never
 * resizes its computer's PTY frame by frame. Home's column is clipped, not reflowed: its content
 * holds its final width and is revealed or covered.
 */
export function WideFrame({ children }: { children: ReactNode }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const wide = useWideLayout(state => state.wide);
  const laidOut = useWideLayout(state => state.window);
  const width = laidOut.width;
  const orientation = orientationOf(laidOut);
  const dragged = useWideLayout(state => state.columnWidths[orientation]);
  const setColumnWidth = useWideLayout(state => state.setColumnWidth);
  const rail = useRail();
  // On iOS the column rests on a few standard widths; Android keeps any width the person drags it to (D-3).
  const snaps = Platform.OS === 'ios';
  const column = homeColumnWidth(width, dragged, snaps);
  const range = columnRange(width);
  const setWindow = useWideLayout(state => state.setWindow);
  const setStack = useWideLayout(state => state.setStack);
  const navigation = useNavigationContainerRef();
  useEffect(() => {
    let before = navigation.getRootState();
    const note = () => {
      const root = navigation.getRootState();
      setStack(root);
      if (useWideLayout.getState().wide && closedAny(before, root)) noteScreenClosed();
      before = root;
    };
    note();
    return navigation.addListener('state', note);
  }, [navigation, setStack]);

  const target = wide ? (rail ? RAIL_WIDTH : column) : 0;
  const edge = useSharedValue(target);
  const reduced = useReducedMotion();
  const solid = useReducedTransparency();
  // Docking from the rail and back (round 2): Home grows and the open screen makes room, quicker
  // than other width changes. Reduce Motion jumps it, and the screen beside fades back in (`fade`).
  const wasRail = useRef(rail);
  const fade = useSharedValue(1);
  // During a flight the open screen is laid out at basisLeft and slides on a transform; at rest it sits
  // at its real `left` with no transform. Android's native screen transitions draw the screens without
  // an ancestor's transform, so a screen positioned by transform jumps to x=0 for every push.
  const flying = useSharedValue(false);
  const basisLeft = useSharedValue(target);
  const velocity = useRef(0);
  // The open screen's laid-out width during a flight: the wider of where it left and where it lands.
  const [basis, setBasis] = useState(target);
  // Home's laid-out width during a flight: the wider of where it left and where it lands. The stack
  // slides over the part it doesn't need, so nothing here animates width (a layout prop, which stalls
  // while JavaScript is busy); only transforms move.
  const [columnBox, setColumnBox] = useState(target);
  const last = useRef(target);
  useEffect(() => {
    if (last.current === target) return;
    const from = last.current;
    last.current = target;
    setBasis(Math.min(from, target));
    setColumnBox(Math.max(from, target));
    basisLeft.value = Math.min(from, target);
    flying.value = true;
    const v = velocity.current;
    velocity.current = 0;
    const docking = wasRail.current !== rail;
    wasRail.current = rail;
    const motion = docking ? { duration: rail ? GLASS_MOTION.dock.out : GLASS_MOTION.dock.in, dampingRatio: 1 } : v !== 0 ? { ...SPRING.thrown, velocity: v } : SPRING.move;
    if (reduced && docking) {
      fade.value = 0;
      fade.value = withTiming(1, { duration: GLASS_MOTION.crossfade, reduceMotion: ReduceMotion.Never });
    }
    edge.value = withSpring(target, motion, finished => {
      if (finished) {
        flying.value = false;
        scheduleOnRN(setBasis, target);
        scheduleOnRN(setColumnBox, target);
      }
    });
  }, [edge, target, flying, basisLeft, rail, reduced, fade]);

  // Home over a Pane, on a folded phone: 0 closed, 1 open. The Pane recedes to 92%, rounds its
  // corners and dims under it; with Reduce Motion it only dims, and Home fades in (HomeOver).
  const homeOver = useWideLayout(state => state.homeOver);
  const nothingOpen = useWideLayout(state => state.open === null);
  const over = useSharedValue(0);
  useEffect(() => {
    const duration = reduced ? GLASS_MOTION.crossfade : homeOver ? GLASS_MOTION.homeOver.in : GLASS_MOTION.homeOver.out;
    over.value = withTiming(homeOver ? 1 : 0, { duration, easing: homeOver ? Easing.out(Easing.cubic) : Easing.inOut(Easing.cubic), reduceMotion: ReduceMotion.Never });
  }, [homeOver, reduced, over]);
  const recede = reduced ? 0 : 1;
  const hero = theme.radius.hero;
  const dimStyle = useAnimatedStyle(() => ({ opacity: over.value * (solid ? 1 : 0.5) }));

  // Home's content keeps its final width; arriving from the left edge, it slides in with the edge.
  const contentStyle = useAnimatedStyle(() => ({ transform: [{ translateX: Math.min(0, edge.value - target) }] }));
  // Position lives only on the UI thread. React sets the width alone: if it also moved the view, its
  // commit and the worklet's next frame would land on different frames and the offset would count twice.
  const left = insets.left;
  // Always attached: Reanimated leaves the last transform on a view whose animated style is removed,
  // so a fold to the phone layout would keep the screen pushed right by the old column.
  // Left and transform change in one update, so a flight's start and end never count the offset twice.
  const stackStyle = useAnimatedStyle(() => (wide
    ? { left: left + (flying.value ? basisLeft.value : edge.value), opacity: fade.value, borderRadius: 0, transform: [{ translateX: flying.value ? edge.value - basisLeft.value : 0 }, { scale: 1 }] }
    : { left: 0, opacity: 1, borderRadius: over.value * recede * hero, transform: [{ translateX: 0 }, { scale: 1 - (1 - GLASS_MOTION.homeOver.scale) * over.value * recede }] }));

  // On the folded iPhone Duo the right inset is the status column alone: screens run the full width,
  // as before the sides were padded for a phone on its side, and what rests beside the column keeps
  // clear of it itself (`BesideColumn`).
  const beside = columnWidth(insets, wide);
  const sides = beside > 0 ? null : { paddingLeft: insets.left, paddingRight: insets.right };
  const frameWidth = beside > 0 ? width : width - insets.left - insets.right;
  // Unfolded, the Duo keeps its status column and the window's sides are padded: the open screen's
  // Back and symbol buttons go in that padding, under the column, instead of leaving it empty.
  const stripInPadding = wide && hasStatusColumn(insets);
  return (
    <StatusColumnWidth value={beside}>
    <ArchiveHoldProvider>
      <View style={[styles.row, sides, pageStyle(theme.colors, true)]} onLayout={({ nativeEvent: { layout } }) => setWindow({ width: layout.width, height: layout.height })}>
        <StripHost enabled={stripInPadding}>
        {wide ? (
          <View key="home" testID="home-column" style={[styles.column, { width: columnBox }]}>
            <Animated.View style={[{ width: target, flex: 1 }, contentStyle]}>
              <InColumn value>
                <ScreenFocus value>
                  {/* Docked Home stops at the open screen, so its buttons stay in its bar; with nothing open the window's strip is free, and Home's buttons go there. */}
                  <ReachesColumn value={stripInPadding && nothingOpen}><HomeScreen /></ReachesColumn>
                </ScreenFocus>
              </InColumn>
            </Animated.View>
          </View>
        ) : null}
        <Animated.View
          key="stack"
          style={wide
            ? [styles.stack, { width: Math.max(0, frameWidth - basis), borderTopLeftRadius: theme.radius.hero, borderBottomLeftRadius: theme.radius.hero, backgroundColor: theme.colors.grouped, shadowColor: theme.colors.shadow }, stackStyle]
            : [styles.fill, stackStyle]}
        >
          <LandingWidth value={wide ? Math.max(0, frameWidth - target) : null}>{children}</LandingWidth>
          {wide ? null : <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: solid ? theme.colors.scrimSolid : theme.colors.scrim }, dimStyle]} />}
        </Animated.View>
        {wide ? null : <HomeOver over={over} width={frameWidth} reduced={reduced} />}
        {wide && !rail ? (
          <ColumnHandle
            inset={insets.left}
            edge={edge}
            width={column}
            min={range.min}
            max={range.max}
            stops={snaps ? columnStops(width) : undefined}
            onRelease={(next, v) => {
              // A release on the width it already has starts no flight, so it must leave no speed behind.
              velocity.current = next === column ? 0 : v;
              setColumnWidth(orientation, next);
            }}
            onReset={() => setColumnWidth(orientation, null)}
          />
        ) : null}
        </StripHost>
      </View>
    </ArchiveHoldProvider>
    </StatusColumnWidth>
  );
}

const styles = StyleSheet.create({
  row: { flex: 1, flexDirection: 'row', overflow: 'hidden' },
  column: { overflow: 'hidden' },
  // Depth: the open screen is a platform a layer above Home, rounded on the side that meets the
  // column, with a soft shadow onto it instead of a line between them.
  stack: {
    // Clip to its own bounds: Android's native push slides the outgoing screen left past this edge,
    // which would draw it over Home's column for the length of every open.
    position: 'absolute', top: 0, bottom: 0, overflow: 'hidden',
    elevation: 10, shadowOpacity: 0.18, shadowRadius: 14, shadowOffset: { width: -2, height: 0 },
  },
  // Clipped, so the Pane's corners round as it recedes under Home.
  fill: { flex: 1, overflow: 'hidden' },
});
