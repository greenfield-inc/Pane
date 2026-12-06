import Svg, { Rect } from 'react-native-svg';

import { GlyphShapes } from '@/features/launch/PaneMark';
import { LOGO_UNITS, TILE_RX } from '@/features/launch/paneGlyph';
import { brandColors } from '@/theme';

/** The Pane app icon, drawn from main/assets/icon-source.svg. Its colors are the brand's, in both themes. */
export function PaneLogo({ size = 28 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox={`0 0 ${LOGO_UNITS} ${LOGO_UNITS}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Rect width={LOGO_UNITS} height={LOGO_UNITS} rx={TILE_RX} fill={brandColors.tile} />
      <GlyphShapes id="pane-logo-silver" />
    </Svg>
  );
}
