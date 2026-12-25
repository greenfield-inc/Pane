import { useNavigationContainerRef } from 'expo-router';
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { Dimensions, Platform, StyleSheet, View } from 'react-native';
import { ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { ScreenFocus } from '@/daemon';
import { closedAny } from '@/features/app/reopenScreen';
import { ArchiveHoldProvider } from '@/features/approvals/ArchiveUndo';
import { usePageFull } from '@/features/browser/pageFull';
import { DUO_LEFT, DUO_SIDE, isDuoLandscape } from '@/features/duo/duoLayout';
import { DuoLayer, duoTiming } from '@/features/duo/DuoLayer';
import { DuoSidebar } from '@/features/duo/DuoSidebar';
import { sideShown } from '@/features/duo/duoSteps';
import { useDuo } from '@/features/duo/duoStore';
import { HomeScreen } from '@/features/home/HomeScreen';
import { useTheme, withAlpha } from '@/theme';
import { GLASS_MOTION, pageStyle, SPRING } from '@/ui';

import { ReachesColumn, StatusColumnWidth } from './BesideColumn';
import { StripHost } from './ControlStrip';
import { ColumnHandle } from './ColumnHandle';
import { AnimatedRestingBox } from './RestingBox';
import { columnWidth, hasStatusColumn } from './statusColumn';
import { InColumn, LandingWidth, noteScreenClosed, useRail, useWideLayout } from './wideLayout';
import { columnRange, columnStops, homeColumnWidth, isWide, orientationOf, RAIL_WIDTH, type WindowSize } from './windowRule';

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

  // The unfolded iPhone Duo on its side has its own layout (round 6): a sidebar that slides away
  // whenever something opens beside the chat, and the thumb buttons over the status column.
  const duo = isDuoLandscape(insets, laidOut, wide);
  useEffect(() => useDuo.getState().setActive(duo), [duo]);
  // Both at once: a Session that saw a wide window before the Duo's layout would take the desktop's split as a tablet does.
  const measured = (window: WindowSize) => {
    useDuo.getState().setActive(isDuoLandscape(insets, window, isWide(window)));
    setWindow(window);
  };
  // iOS also announces the window's new size, before this frame's `onLayout` on a fold and again if it
  // changed while the app was away. The latest word wins: with `onLayout` alone, an app kept busy
  // between the two, or one that missed it, drew the unfolded layout on the Duo's front screen.
  const announced = useEffectEvent(measured);
  useEffect(() => {
    if (Platform.OS !== 'ios') return undefined;
    const size = Dimensions.addEventListener('change', ({ window }) => announced({ width: window.width, height: window.height }));
    return () => size.remove();
  }, []);
  const duoSide = useDuo(state => sideShown(state));
  const duoBeside = useDuo(state => state.item !== null);
  // A page that fills the window: the open screen covers the sidebar, the thumb buttons and the side padding.
  const pageFull = usePageFull(state => state.panelId !== null);
  const over = wide && pageFull;
  const target = duo ? (duoSide ? DUO_SIDE : 0) : wide ? (rail ? RAIL_WIDTH : column) : 0;
  const edge = useSharedValue(target);
  const reduced = useReducedMotion();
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
  // Where the open screen last landed. It changes only after a landing, while Reanimated still holds the
  // same place itself, so the change never shows.
  const [rest, setRest] = useState(target);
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
    const landed = (finished?: boolean) => {
      'worklet';
      if (finished) {
        flying.value = false;
        scheduleOnRN(setBasis, target);
        scheduleOnRN(setRest, target);
        scheduleOnRN(setColumnBox, target);
      }
    };
    // On the Duo the sidebar and the chat move by the same distance in the layout's one period.
    edge.value = duo ? withTiming(target, duoTiming(reduced), landed) : withSpring(target, motion, landed);
  }, [edge, target, flying, basisLeft, rail, reduced, fade, duo]);

  const nothingOpen = useWideLayout(state => state.open === null);

  // Home's content keeps its final width; arriving from the left edge, it slides in with the edge.
  // On the Duo the sidebar itself slides out to the left and back.
  const contentStyle = useAnimatedStyle(() => ({ transform: [{ translateX: duo ? edge.value - DUO_SIDE : Math.min(0, edge.value - target) }] }));
  // A flight's position lives only on the UI thread. React sets the width alone: if it also moved the
  // view, its commit and the worklet's next frame would land on different frames and the offset would
  // count twice. Once landed, React takes the same place over (`rest`).
  const left = insets.left;
  // Always attached: Reanimated leaves the last transform on a view whose animated style is removed,
  // so a fold to the phone layout would keep the screen pushed right by the old column.
  // Left and transform change in one update, so a flight's start and end never count the offset twice.
  const stackStyle = useAnimatedStyle(() => (wide && !over
    ? { left: left + (flying.value ? basisLeft.value : edge.value), opacity: fade.value, transform: [{ translateX: flying.value ? edge.value - basisLeft.value : 0 }] }
    : { left: 0, opacity: 1, transform: [{ translateX: 0 }] }));

  // On the folded iPhone Duo the right inset is the status column alone: each screen leaves it clear
  // itself (`useSidebarInset`), so its own background runs on under it.
  const beside = columnWidth(insets, wide);
  const sides = beside > 0 || pageFull ? null : { paddingLeft: insets.left, paddingRight: insets.right };
  const frameWidth = beside > 0 ? width : width - insets.left - insets.right;
  // Unfolded, the Duo keeps its status column and the window's sides are padded: the open screen's
  // Back and symbol buttons go in that padding, under the column, instead of leaving it empty.
  const stripInPadding = wide && hasStatusColumn(insets) && !duo;
  // The open screen's corner: the Duo's dark look softens it (round 2), and with the sidebar away it meets the window's edge.
  const corner = duo ? (target === 0 ? 0 : theme.scheme === 'dark' ? DUO_DARK_CORNER : theme.radius.hero) : theme.radius.hero;
  return (
    <StatusColumnWidth value={beside}>
    <ArchiveHoldProvider>
      <View style={[styles.row, sides, pageStyle(theme.colors, true)]} onLayout={({ nativeEvent: { layout } }) => measured({ width: layout.width, height: layout.height })}>
        <StripHost enabled={stripInPadding}>
        {wide ? (
          <View key="home" testID="home-column" accessibilityElementsHidden={over} importantForAccessibility={over ? 'no-hide-descendants' : 'auto'} style={[styles.column, { width: columnBox, opacity: over ? 0 : 1 }]}>
            <AnimatedRestingBox resting={{ transform: [{ translateX: duo ? rest - DUO_SIDE : Math.min(0, rest - target) }] }} style={[{ width: duo ? DUO_SIDE : target, flex: 1 }, contentStyle]}>
              <InColumn value>
                <ScreenFocus value>
                  {/* Docked Home stops at the open screen, so its buttons stay in its bar; with nothing open the window's strip is free, and Home's buttons go there. */}
                  {duo ? <DuoSidebar /> : <ReachesColumn value={stripInPadding && nothingOpen}><HomeScreen /></ReachesColumn>}
                </ScreenFocus>
              </InColumn>
            </AnimatedRestingBox>
          </View>
        ) : null}
        <AnimatedRestingBox
          key="stack"
          resting={{ left: wide && !over ? left + rest : 0 }}
          style={over
            ? [styles.stack, { width, backgroundColor: theme.colors.grouped }, stackStyle]
            : wide
            ? [styles.stack, { width: duo && duoBeside ? DUO_LEFT : Math.max(0, frameWidth - basis), borderTopLeftRadius: corner, borderBottomLeftRadius: corner, backgroundColor: theme.colors.grouped, shadowColor: theme.colors.shadow }, ...(duo && theme.scheme === 'dark' && corner > 0 ? [styles.duoDark, { borderColor: withAlpha(theme.colors.text, 0.06) }] : []), stackStyle]
            : [styles.fill, stackStyle]}
        >
          <LandingWidth value={wide ? (duo && duoBeside ? DUO_LEFT : Math.max(0, frameWidth - target)) : null}>{children}</LandingWidth>
        </AnimatedRestingBox>
        {duo ? <View key="duo" pointerEvents="box-none" style={over ? styles.hidden : styles.layer}><DuoLayer width={frameWidth} left={left} inset={insets.right} /></View> : null}
        {wide && !rail && !duo && !over ? (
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

/** The open screen's corner in the Duo's dark look: softer than the hero curve, with a light edge and a short, faint shadow. */
const DUO_DARK_CORNER = 14;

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
  fill: { flex: 1, overflow: 'hidden' },
  layer: { position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 },
  hidden: { display: 'none' },
  duoDark: { borderLeftWidth: StyleSheet.hairlineWidth * 2, shadowOpacity: 0.28, shadowRadius: 6, shadowOffset: { width: -2, height: 0 } },
});
