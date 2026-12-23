import { useEffect, useRef, useState } from 'react';
import { StyleSheet, View, type LayoutRectangle } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { BesideColumn } from '@/features/layout/BesideColumn';
import { useTheme, type ThemeColors } from '@/theme';
import { Icon, Skeleton, SPRING, Text } from '@/ui';

import { NewBadge } from '@/features/approvals/NewBadge';
import { Focusable } from '@/features/controller/Focusable';

import type { BoardTile } from './statusBoard';

const ROWS: ReadonlyArray<ReadonlyArray<{ id: BoardTile; label: string; color: keyof ThemeColors }>> = [[
  { id: 'all', label: 'All panes', color: 'allPanes' },
  { id: 'needs', label: 'Needs you', color: 'warning' },
], [
  { id: 'working', label: 'Working', color: 'accent' },
  { id: 'pinned', label: 'Pinned', color: 'pinned' },
]];
const ALL = ROWS.flat();

type Rect = { x: number; y: number; width: number; height: number };

/**
 * Four counts in a 2×2 grid: All panes, Needs you, Working, Pinned (D-17). The selected tile wears
 * its color and filters the list below. Needs you carries "+N" in its corner for what arrived since
 * you last looked; Pinned's mark is a pin, the others' a dot.
 *
 * The selection is one ring that lives on the UI thread. It answers the finger, not React: the tile dips the frame the finger lands, and the ring
 * leaves for the new tile the frame the finger lifts, while the list below re-renders behind it.
 */
export function StatusTiles({ counts, fresh = 0, selected, onSelect }: {
  counts: Partial<Record<BoardTile, number>> | undefined;
  /** What waits on you that the phone hasn't shown you yet. */
  fresh?: number;
  selected: BoardTile;
  onSelect: (tile: BoardTile) => void;
}) {
  const theme = useTheme();
  const colorOf = (id: BoardTile) => theme.colors[ALL.find(t => t.id === id)!.color];

  // Each tile's box in the grid, measured once laid out; the ring flies between them.
  const rects = useSharedValue<Record<string, Rect>>({});
  const rowY = useRef<Record<number, number>>({});
  const cells = useRef<Record<string, { row: number; layout: LayoutRectangle }>>({});
  const ringX = useSharedValue(0);
  const ringY = useSharedValue(0);
  // The ring's size is plain layout, set only when the grid really changes. Animating width or height
  // would make it a layout animation, which on the new architecture commits through the shadow tree and
  // stalls while JavaScript renders the list below: exactly the frames the ring has to fly in.
  const [ringSize, setRingSize] = useState({ width: 0, height: 0 });
  const ringColor = useSharedValue(colorOf(selected));
  const placed = useSharedValue(false);
  const target = useSharedValue<string>(selected);

  const publish = () => {
    const next: Record<string, Rect> = {};
    for (const [id, cell] of Object.entries(cells.current)) {
      const y = rowY.current[cell.row];
      if (y === undefined) return;
      next[id] = { x: cell.layout.x + 12, y: y + cell.layout.y, width: cell.layout.width, height: cell.layout.height };
    }
    if (Object.keys(next).length < ALL.length) return;
    const before = rects.value;
    const moved = !placed.value || ALL.some(({ id }) => {
      const a = before[id], b = next[id];
      return !a || a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height;
    });
    // onLayout also fires when nothing in the grid moved (the list below re-rendering). Snapping then
    // would cut a flight short, so the ring jumps only when a tile's box really changed (a fold, a resize).
    if (!moved) return;
    rects.value = next;
    const r = next[target.value];
    ringX.value = r.x; ringY.value = r.y;
    setRingSize({ width: r.width, height: r.height });
    placed.value = true;
  };

  const flyTo = (id: string, color: string) => {
    'worklet';
    const r = rects.value[id];
    target.value = id;
    if (!r) return;
    ringX.value = withSpring(r.x, SPRING.snap);
    ringY.value = withSpring(r.y, SPRING.snap);
    ringColor.value = withTiming(color, { duration: 160 });
  };

  // A selection made elsewhere (a relaunch restoring the tile, a game controller) moves the ring too.
  // Only when the prop itself changes: on any other re-render the prop can still be the old tile
  // while the UI thread has already flown the ring to the new one, and following it would fly it back.
  const seen = useRef(selected);
  useEffect(() => {
    if (seen.current === selected) return;
    seen.current = selected;
    if (target.value !== selected) flyTo(selected, colorOf(selected));
  }, [selected]);

  // A switch between light and dark recolors the ring for the tile it is on (or flying to).
  const scheme = useRef(theme.scheme);
  useEffect(() => {
    if (scheme.current === theme.scheme) return;
    scheme.current = theme.scheme;
    ringColor.value = colorOf(target.value as BoardTile);
  }, [theme.scheme]);

  const ringStyle = useAnimatedStyle(() => ({
    opacity: placed.value ? 1 : 0,
    transform: [{ translateX: ringX.value }, { translateY: ringY.value }],
    borderColor: ringColor.value,
  }));

  return (
    <BesideColumn>
    <View testID="home-tiles" style={styles.grid} accessibilityRole="tablist">
      {ROWS.map((row, r) => (
        <View key={row[0].id} style={styles.row} onLayout={e => { rowY.current[r] = e.nativeEvent.layout.y; publish(); }}>
          {row.map(tile => (
            <Tile
              key={tile.id}
              id={tile.id}
              label={tile.label}
              color={theme.colors[tile.color]}
              count={counts?.[tile.id]}
              fresh={tile.id === 'needs' && counts?.[tile.id] !== undefined ? fresh : 0}
              on={tile.id === selected}
              onLayout={layout => { cells.current[tile.id] = { row: r, layout }; publish(); }}
              onRelease={() => {
                'worklet';
                flyTo(tile.id, theme.colors[tile.color]);
              }}
              onSelect={onSelect}
            />
          ))}
        </View>
      ))}
      <Animated.View pointerEvents="none" style={[styles.ring, { borderRadius: theme.radius.card, width: ringSize.width, height: ringSize.height }, ringStyle]} />
    </View>
    </BesideColumn>
  );
}

function Tile({ id, label, color, count, fresh, on, onLayout, onRelease, onSelect }: {
  id: BoardTile; label: string; color: string; count: number | undefined; fresh: number; on: boolean;
  onLayout(layout: LayoutRectangle): void;
  onRelease(): void;
  onSelect(tile: BoardTile): void;
}) {
  const theme = useTheme();
  const press = useSharedValue(0);
  // Where and when the finger landed, to tell a tap from the start of a scroll on lift.
  const downAt = useSharedValue({ x: 0, y: 0, t: 0 });
  const fired = useSharedValue(false);
  const tap = Gesture.Tap()
    .maxDuration(5000)
    .onTouchesDown(event => {
      // The frame the finger lands: the tile gives a little, before any JavaScript runs.
      const touch = event.allTouches[0];
      downAt.value = { x: touch.absoluteX, y: touch.absoluteY, t: Date.now() };
      fired.value = false;
      press.value = withTiming(1, { duration: 90 });
    })
    .onTouchesUp(event => {
      // Answer on lift, not when Tap "ends": inside a scrolling list that waits for the scroll view to
      // give the touch up, about 100 ms later. A finger that travelled or lingered was not a tap.
      const touch = event.changedTouches[0];
      const moved = Math.hypot(touch.absoluteX - downAt.value.x, touch.absoluteY - downAt.value.y);
      if (moved < 12 && Date.now() - downAt.value.t < 600) {
        fired.value = true;
        onRelease();
        scheduleOnRN(onSelect, id);
      }
    })
    .onEnd((_e, success) => {
      // A path that reached the end without the lift above (it can't today; kept as the safe fallback).
      if (success && !fired.value) {
        onRelease();
        scheduleOnRN(onSelect, id);
      }
    })
    .onFinalize(() => {
      press.value = withSpring(0, SPRING.snap);
    });
  const pressStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - press.value * 0.035 }],
    backgroundColor: press.value > 0.5 ? theme.colors.surfacePressed : theme.colors.card,
  }));

  return (
    <View style={styles.tileBox} onLayout={e => onLayout(e.nativeEvent.layout)}>
      <Focusable style={styles.fill} onActivate={() => onSelect(id)}>
        <GestureDetector gesture={tap}>
          <Animated.View
            testID={`home-tile-${id}`}
            accessible
            accessibilityRole="tab"
            accessibilityLabel={[label, count === undefined ? undefined : String(count), fresh > 0 ? `${fresh} new` : undefined].filter(Boolean).join(', ')}
            accessibilityState={{ selected: on }}
            // TalkBack and VoiceOver activate through this action: the tap gesture never sees their double tap.
            accessibilityActions={[{ name: 'activate' }]}
            onAccessibilityAction={() => onSelect(id)}
            style={[styles.tile, { borderRadius: theme.radius.card }, pressStyle]}
          >
            <View>
              <Text style={[styles.count, { color: count === undefined ? 'transparent' : on ? color : theme.colors.text }]} numberOfLines={1} maxScale={1.4}>
                {count === undefined ? '0' : String(count)}
              </Text>
              {count === undefined ? <Skeleton width={28} height={22} style={styles.countBone} /> : null}
            </View>
            <View style={styles.label}>
              <TileMark id={id} color={color} />
              <Text variant="rowDetail" tone="secondary" numberOfLines={1} maxScale={1.4}>{label}</Text>
            </View>
            <NewBadge count={fresh} testID="home-tile-needs-new" style={styles.fresh} />
          </Animated.View>
        </GestureDetector>
      </Focusable>
    </View>
  );
}

/** A tile's mark before its label: a pin for Pinned, a dot in its color for the rest, in one box so the labels line up. */
function TileMark({ id, color }: { id: BoardTile; color: string }) {
  return (
    <View style={styles.mark}>
      {id === 'pinned' ? <Icon ios="pin.fill" android="push_pin" size={10} color={color} /> : <View style={[styles.dot, { backgroundColor: color }]} />}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { gap: 8, paddingHorizontal: 12 },
  row: { flexDirection: 'row', gap: 8 },
  tileBox: { flex: 1 },
  fill: { flex: 1 },
  tile: { flex: 1, minHeight: 72, paddingHorizontal: 12, paddingVertical: 9, borderWidth: 1.5, borderColor: 'transparent', justifyContent: 'center' },
  ring: { position: 'absolute', left: 0, top: 0, borderWidth: 1.5 },
  count: { fontSize: 26, lineHeight: 30, fontWeight: '700', fontVariant: ['tabular-nums'] },
  countBone: { position: 'absolute', left: 0, top: 4 },
  label: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  mark: { width: 10, height: 10, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  fresh: { position: 'absolute', top: 8, right: 8 },
});
