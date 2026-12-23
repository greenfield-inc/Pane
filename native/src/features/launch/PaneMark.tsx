import { StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, G, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { brandColors, launchColors } from '@/theme';

import { BAR, BOWL, DOT, LOGO_UNITS, TILE_RX } from './paneGlyph';

/** The silver fill every part of the glyph shares; `id` must be unique on screen. */
function SilverFill({ id }: { id: string }) {
  return (
    <Defs>
      <LinearGradient id={id} x1="0" y1="0" x2="0.85" y2="1">
        <Stop offset="0" stopColor={brandColors.silver[0]} />
        <Stop offset="0.55" stopColor={brandColors.silver[1]} />
        <Stop offset="1" stopColor={brandColors.silver[2]} />
      </LinearGradient>
    </Defs>
  );
}

/** The glyph's shapes, silver, for inside an Svg drawn in logo units. */
export function GlyphShapes({ id, dot = true }: { id: string; dot?: boolean }) {
  return (
    <>
      <SilverFill id={id} />
      <G fill={`url(#${id})`}>
        <Path d={BAR} />
        <Path d={BOWL} />
        {dot ? <Circle cx={DOT.x} cy={DOT.y} r={DOT.r} /> : null}
      </G>
    </>
  );
}

/** The glyph alone (bar and bowl, and the dot unless `dot` is false), filling a `size` box. */
export function PaneGlyph({ size, id, dot = true }: { size: number; id: string; dot?: boolean }) {
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${LOGO_UNITS} ${LOGO_UNITS}`}>
      <GlyphShapes id={id} dot={dot} />
    </Svg>
  );
}

/**
 * The mark as the splash screen draws it (native/assets/images/splash-icon.png): the black tile, a
 * hairline edge that keeps it apart from the dark screen, and the silver glyph.
 */
export function PaneMark({ size, id }: { size: number; id: string }) {
  const radius = (TILE_RX / LOGO_UNITS) * size;
  return (
    <View style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox={`0 0 ${LOGO_UNITS} ${LOGO_UNITS}`} style={StyleSheet.absoluteFill}>
        <Rect width={LOGO_UNITS} height={LOGO_UNITS} rx={TILE_RX} fill={brandColors.tile} />
      </Svg>
      <View style={[StyleSheet.absoluteFill, { borderRadius: radius, borderWidth: 1, borderColor: launchColors.edge }]} />
      <View style={StyleSheet.absoluteFill}>
        <PaneGlyph size={size} id={id} />
      </View>
    </View>
  );
}
