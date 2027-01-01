import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, View, type ScrollView } from 'react-native';
import Animated, { useAnimatedReaction, useAnimatedScrollHandler, useAnimatedStyle, useReducedMotion, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import type { SessionFile } from '@shared/types/sessionFiles';

import { useTheme, viewerColors } from '@/theme';

import { fileKey } from './sessionFiles';
import { flowLayout, type Flow } from './viewerRules';

/** Files this far from the open one are drawn, so a swipe always finds its neighbour there. */
const DRAWN = 2;

interface FlowProps {
  files: readonly SessionFile[];
  /** The open file's place. */
  at: number;
  /** Edge to edge, where the file itself scrolls and zooms, instead of cards. */
  full: boolean;
  onAt: (index: number) => void;
  onFull: () => void;
  /** The file's page or picture; `near` is the open one and the ones beside it, which load ahead. */
  children: (file: SessionFile, place: { open: boolean; near: boolean; onZoomed: (zoomed: boolean) => void }) => ReactNode;
}

/**
 * The files side by side, one open: a sideways drag moves through them. It is a native paging scroll
 * view, so a page or zoomed picture inside one scrolls by itself and hands the drag over at its edge.
 */
export function FileFlow(props: FlowProps) {
  const [room, setRoom] = useState<{ width: number; height: number } | null>(null);
  return (
    <View style={styles.fill} onLayout={({ nativeEvent: { layout: { width, height } } }) => setRoom(room?.width === width && room.height === height ? room : { width, height })}>
      {/* A turn, a fold or Full size lays the files out afresh at the open one. */}
      {room ? <Files key={`${props.full}:${room.width}`} {...props} flow={flowLayout(room, props.full)} width={room.width} /> : null}
    </View>
  );
}

export function Files({ files, at, full, onAt, onFull, children, flow, width }: FlowProps & { flow: Flow; width: number }) {
  const { spacing } = flow;
  const list = useRef<ScrollView>(null);
  const reduceMotion = useReducedMotion();
  const [start] = useState(at * spacing);
  const x = useSharedValue(start);
  const [zoomed, setZoomed] = useState(false);
  const last = files.length - 1;
  /** Where the scroll view stands: an `at` that differs came from outside (Next, or the list changed). */
  const standing = useRef(at);
  const arrived = (index: number) => {
    if (index < 0 || index > last || index === standing.current) return;
    standing.current = index;
    setZoomed(false);
    onAt(index);
  };
  // Android clamps the starting offset while the content has no width yet and reports the clamped
  // places as scrolls, which would open the file before the last one. Nothing counts as a move until
  // the list has stood where it opened, or the person drags it.
  const settled = useSharedValue(Platform.OS !== 'android');
  const dragging = useSharedValue(false);
  /** Back to the open file at once, unless a finger holds the list: letting go brings it to a file. */
  const stand = () => {
    if (!dragging.value) list.current?.scrollTo({ x: standing.current * spacing, animated: false });
  };
  /** Whether the list was last laid out at the width the files are. */
  const fits = useRef(false);
  const onScroll = useAnimatedScrollHandler({
    onScroll: event => {
      // A fold or turn gives the native list its new width before the files are laid out for it. These
      // ones then end too soon, and the list is pulled back from the last of them: that is no swipe.
      // It goes back from here too, as a width that returns at once is never reported as a layout.
      if (Math.abs(event.layoutMeasurement.width - width) > 1) {
        scheduleOnRN(stand);
        return;
      }
      x.value = event.contentOffset.x;
      if (Math.abs(event.contentOffset.x - start) < 1) settled.value = true;
    },
    onBeginDrag: () => { settled.value = true; dragging.value = true; },
    onEndDrag: () => { dragging.value = false; },
  });
  useAnimatedReaction(() => Math.round(x.value / spacing), (index, before) => {
    if (settled.value && before !== null && index !== before) scheduleOnRN(arrived, index);
  });
  const openKey = fileKey(files[at]);
  const openBefore = useRef(openKey);
  const follow = useEffectEvent(() => {
    // The same file in a new place: the list changed under it, and nothing should seem to move.
    const step = openBefore.current !== openKey && Math.abs(standing.current - at) === 1;
    openBefore.current = openKey;
    if (standing.current === at) return;
    standing.current = at;
    setZoomed(false);
    // It has moved on from where it opened, so a list that grows later doesn't send it back there.
    settled.value = true;
    list.current?.scrollTo({ x: at * spacing, animated: step && !reduceMotion });
  });
  useEffect(() => { follow(); }, [at, openKey]);

  return (
    <Animated.ScrollView
      ref={list}
      testID="viewer-files"
      horizontal
      scrollEnabled={!zoomed}
      contentOffset={{ x: start, y: 0 }}
      snapToInterval={spacing}
      snapToAlignment="start"
      decelerationRate="fast"
      disableIntervalMomentum
      showsHorizontalScrollIndicator={false}
      contentInsetAdjustmentBehavior="never"
      scrollEventThrottle={16}
      onScroll={onScroll}
      // iOS can place a new list while it still has the width of the one before, short of its start.
      onLayout={({ nativeEvent: { layout } }) => {
        const fitted = fits.current;
        fits.current = Math.abs(layout.width - width) <= 1;
        if (fits.current && !fitted) stand();
      }}
      // Once the content has its width, a clamped start goes back to the open file.
      onContentSizeChange={() => { if (!settled.value) list.current?.scrollTo({ x: start, animated: false }); }}
      style={styles.fill}
      contentContainerStyle={{ width: width + last * spacing, height: '100%' }}
    >
      {files.map((file, index) => {
        const away = Math.abs(index - at);
        if (away > DRAWN) return null;
        const open = index === at;
        return (
          <FileCard key={fileKey(file)} index={index} x={x} flow={flow} full={full} left={(width - flow.width) / 2 + index * spacing} hidden={full && !open}
            label={open ? `${file.label}. Full size` : `Show ${file.label}`} onPress={open ? onFull : () => onAt(index)}>
            {children(file, { open, near: away <= 1, onZoomed: zoom => { if (open) setZoomed(zoom); } })}
          </FileCard>
        );
      })}
    </Animated.ScrollView>
  );
}

/** One file: a card that leans away and fades as it leaves the middle, or the whole room. */
function FileCard({ index, x, flow, full, left, hidden, label, onPress, children }: {
  index: number;
  x: SharedValue<number>;
  flow: Flow;
  full: boolean;
  left: number;
  /** Out of view at full size: a screen reader skips it. */
  hidden: boolean;
  label: string;
  onPress: () => void;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const reduceMotion = useReducedMotion();
  const { spacing, width, height, scale } = flow;
  const lean = useAnimatedStyle(() => {
    const away = Math.max(-1, Math.min(1, index - x.value / spacing));
    const far = Math.abs(away);
    if (full) return {};
    return {
      opacity: 1 - far * 0.35,
      zIndex: far < 0.5 ? 1 : 0,
      transform: [{ translateX: away * 8 }, { scale: 1 - far * 0.1 }, { rotate: `${reduceMotion ? 0 : away * 1.6}deg` }],
    };
  });
  if (full) {
    return (
      <View accessibilityElementsHidden={hidden} importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'} style={[styles.whole, { left, width, backgroundColor: colors.background }]}>{children}</View>
    );
  }
  return (
    <Animated.View style={[styles.card, { left, width, height, borderColor: viewerColors.edge, shadowColor: viewerColors.shadow, backgroundColor: colors.background }, lean]}>
      {/* A card only shows its file: a touch moves to it or opens it at full size, where it scrolls and zooms. */}
      <Pressable testID={`viewer-card-${index}`} accessible accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={styles.window}>
        <View pointerEvents="none" style={[styles.shrunk, { width: width / scale, height: height / scale, transform: [{ scale }] }]}>{children}</View>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  whole: { position: 'absolute', top: 0, bottom: 0 },
  card: { position: 'absolute', top: 14, borderRadius: 20, borderWidth: 1, transformOrigin: '50% 60%', shadowOpacity: 0.6, shadowRadius: 25, shadowOffset: { width: 0, height: 18 } },
  // The shadow needs the card unclipped; its page is clipped here.
  window: { flex: 1, borderRadius: 19, overflow: 'hidden' },
  shrunk: { transformOrigin: '0% 0%' },
});
