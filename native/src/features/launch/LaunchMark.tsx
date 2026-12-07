import { useEffect } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { Easing, interpolateColor, useAnimatedStyle, useDerivedValue, useReducedMotion, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import Svg, { Defs, LinearGradient, RadialGradient, Rect, Stop } from 'react-native-svg';

import { brandColors, launchColors, monoFontFamily } from '@/theme';

import {
  agentFrame,
  CHAR_WIDTH,
  cursorBox,
  dotFrame,
  DURATION_S,
  glyphSolid,
  LOGO_SCALE,
  makeSwarm,
  MARK_SIZE,
  preludeGlyph,
  sheenX,
  tileEdge,
  TILE_RADIUS,
  typedLetters,
  WORD,
  WORD_LEFT,
  WORD_SIZE,
  wordState,
  type Agent,
} from './launchTimeline';
import { DOT, LOGO_UNITS } from './paneGlyph';
import { PaneGlyph } from './PaneMark';

const C = MARK_SIZE / 2;
const SWARM = makeSwarm();
const AGENT_COLORS = { blue: launchColors.blue, green: launchColors.green, amber: launchColors.amber, violet: launchColors.violet } as const;
const EDGE_OFF = 'rgba(230, 237, 243, 0)';
const DOT_R = DOT.r * LOGO_SCALE;
const LINE = WORD_SIZE * 1.2;

/**
 * Launch D, drawn on the UI thread from one clock: the splash's mark folds into a cursor that types
 * "pane" and grows back into the tile while agents spiral in and settle into the P; the last one lands
 * green as the full stop, and a soft sheen crosses the mark. Its first frame is the splash screen's
 * (same size, same place: centered in the window), so the hand-over can't be seen. The clock starts
 * when `started` turns true. Under Reduce Motion the mark simply stays as the splash drew it.
 */
export function LaunchMark({ started }: { started: boolean }) {
  const reduceMotion = useReducedMotion();
  const t = useSharedValue(0);
  const { width } = useWindowDimensions();
  const enterFromX = width / 2 + 40;

  useEffect(() => {
    if (!started) return;
    t.value = reduceMotion ? DURATION_S : withTiming(DURATION_S, { duration: DURATION_S * 1000, easing: Easing.linear });
  }, [started, reduceMotion, t]);

  const boxStyle = useAnimatedStyle(() => {
    const b = cursorBox(t.value);
    return {
      left: C + b.x - b.width / 2,
      top: C + b.y - b.height / 2,
      width: b.width,
      height: b.height,
      borderRadius: b.radius,
      opacity: b.on ? 1 : 0,
      backgroundColor: interpolateColor(b.tint, [0, 1], [launchColors.cursor, brandColors.tile]),
      borderColor: interpolateColor(tileEdge(t.value), [0, 1], [EDGE_OFF, launchColors.edge]),
    };
  });
  const preludeStyle = useAnimatedStyle(() => ({ opacity: preludeGlyph(t.value) }));
  const solidStyle = useAnimatedStyle(() => ({ opacity: glyphSolid(t.value) }));
  const dotStyle = useAnimatedStyle(() => {
    const d = dotFrame(t.value, enterFromX);
    return {
      opacity: d.opacity,
      backgroundColor: interpolateColor(d.silver, [0, 1], [launchColors.green, launchColors.dot]),
      transform: [{ translateX: d.x }, { translateY: d.y }, { scale: d.scale }],
    };
  });
  const glowStyle = useAnimatedStyle(() => {
    const d = dotFrame(t.value, enterFromX);
    return { opacity: d.opacity * (1 - d.silver), transform: [{ translateX: d.x }, { translateY: d.y }] };
  });
  const sheen = useDerivedValue(() => sheenX(t.value));

  return (
    <View style={styles.mark} accessible accessibilityRole="image" accessibilityLabel="Pane">
      {WORD.split('').map((letter, i) => (
        <Letter key={i} index={i} letter={letter} t={t} />
      ))}
      <Animated.View style={[styles.box, boxStyle]} />
      <Animated.View style={[StyleSheet.absoluteFill, preludeStyle]} pointerEvents="none">
        <PaneGlyph size={MARK_SIZE} id="launch-prelude" />
      </Animated.View>
      {SWARM.map((agent, i) => (
        <Particle key={i} agent={agent} t={t} />
      ))}
      <Animated.View style={[StyleSheet.absoluteFill, solidStyle]} pointerEvents="none">
        <PaneGlyph size={MARK_SIZE} id="launch-solid" dot={false} />
      </Animated.View>
      <Animated.View style={[styles.glow, glowStyle]} pointerEvents="none">
        <Svg width={DOT_R * 8} height={DOT_R * 8}>
          <Defs>
            <RadialGradient id="launch-dot-glow" cx="50%" cy="50%" r="50%">
              <Stop offset="0" stopColor={launchColors.green} stopOpacity={0.42} />
              <Stop offset="1" stopColor={launchColors.green} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#launch-dot-glow)" />
        </Svg>
      </Animated.View>
      <Animated.View style={[styles.dot, dotStyle]} pointerEvents="none" />
      <Sheen x={sheen} id="launch-sheen" />
    </View>
  );
}

function Letter({ index, letter, t }: { index: number; letter: string; t: SharedValue<number> }) {
  const style = useAnimatedStyle(() => {
    const w = wordState(t.value);
    return { opacity: typedLetters(t.value) > index ? w.opacity : 0, transform: [{ translateX: w.shift }] };
  });
  return (
    <Animated.Text allowFontScaling={false} style={[styles.letter, { left: C + WORD_LEFT + index * CHAR_WIDTH }, style]}>
      {letter}
    </Animated.Text>
  );
}

function Particle({ agent, t }: { agent: Agent; t: SharedValue<number> }) {
  const color = AGENT_COLORS[agent.color];
  const style = useAnimatedStyle(() => {
    const f = agentFrame(agent, t.value);
    return {
      opacity: f.opacity,
      backgroundColor: interpolateColor(f.whiten, [0, 1], [color, launchColors.white]),
      transform: [{ translateX: f.x }, { translateY: f.y }, { scale: f.scale }],
    };
  });
  const size = agent.size * 2;
  return <Animated.View pointerEvents="none" style={[styles.particle, { left: C - agent.size, top: C - agent.size, width: size, height: size, borderRadius: agent.size }, style]} />;
}

/** One soft band of light, drawn across a 300-unit-wide strip of the logo. */
function SheenBand({ id }: { id: string }) {
  return (
    <Svg width="100%" height="100%">
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2="1" y2="0">
          <Stop offset="0" stopColor={launchColors.white} stopOpacity={0} />
          <Stop offset="0.5" stopColor={launchColors.white} stopOpacity={0.13} />
          <Stop offset="1" stopColor={launchColors.white} stopOpacity={0} />
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${id})`} />
    </Svg>
  );
}

/** The sheen over a mark of MARK_SIZE, at `x` (the band's center in logo units; null hides it). */
export function Sheen({ x, id }: { x: SharedValue<number | null>; id: string }) {
  const style = useAnimatedStyle(() => ({
    opacity: x.value === null ? 0 : 1,
    transform: [{ translateX: ((x.value ?? 0) - 150) * LOGO_SCALE }, { rotate: '18deg' }],
  }));
  return (
    <View style={styles.sheenClip} pointerEvents="none">
      <Animated.View style={[styles.sheenBand, style]}>
        <SheenBand id={id} />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  mark: { width: MARK_SIZE, height: MARK_SIZE },
  letter: { position: 'absolute', top: C - LINE / 2, width: CHAR_WIDTH, height: LINE, lineHeight: LINE, textAlign: 'center', fontFamily: monoFontFamily, fontSize: WORD_SIZE, fontWeight: '500', color: launchColors.text, includeFontPadding: false },
  box: { position: 'absolute', borderWidth: 1 },
  particle: { position: 'absolute' },
  glow: { position: 'absolute', left: C - DOT_R * 4, top: C - DOT_R * 4, width: DOT_R * 8, height: DOT_R * 8 },
  dot: { position: 'absolute', left: C - DOT_R, top: C - DOT_R, width: DOT_R * 2, height: DOT_R * 2, borderRadius: DOT_R },
  sheenClip: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, borderRadius: TILE_RADIUS, overflow: 'hidden' },
  sheenBand: { position: 'absolute', top: -MARK_SIZE * 0.3, left: 0, width: (300 / LOGO_UNITS) * MARK_SIZE, height: MARK_SIZE * 1.6 },
});
