import { StyleSheet, Text as RNText, type TextProps as RNTextProps } from 'react-native';

import { scaleType, useTheme, type ThemeColors, type TypographyVariant } from '@/theme';
import { typography } from '@/theme/tokens';

import { SelectableText, useInsideSelectableText } from './SelectableText';

type TextTone = 'primary' | 'secondary' | 'muted' | 'accent' | 'warning' | 'danger' | 'onAccent';

const toneColor: Record<TextTone, keyof ThemeColors> = {
  primary: 'text',
  secondary: 'textSecondary',
  muted: 'textMuted',
  accent: 'accentText',
  warning: 'warning',
  danger: 'danger',
  onAccent: 'onAccent',
};

export interface TextProps extends RNTextProps {
  variant?: TypographyVariant;
  tone?: TextTone;
  /** The most this text grows, the UI scale and the system's text size together, for text in a fixed space. */
  maxScale?: number;
  /**
   * Lets the person select part of this text with the system's handles and menu (`SelectableText`);
   * `Text` nested inside follows. Plain `selectable` only offers Copy for the whole block on iOS.
   */
  selectParts?: boolean;
}

export function Text({ variant = 'body', tone = 'primary', maxScale, selectParts, style, ...props }: TextProps) {
  const theme = useTheme();
  const nested = useInsideSelectableText();
  const Component = selectParts || nested ? SelectableText : RNText;
  const scale = maxScale === undefined ? theme.uiScale : Math.min(theme.uiScale, maxScale);
  return (
    <Component
      maxFontSizeMultiplier={maxScale === undefined ? undefined : maxScale / scale}
      // Android's own Text selects by itself once it is selectable.
      {...(selectParts ? { selectable: true } : null)}
      {...props}
      // The theme's variant is already at the UI scale; a capped one and a size set in `style` are scaled here.
      style={[
        scale === theme.uiScale ? theme.typography[variant] : scaleType(typography[variant], scale),
        { color: theme.colors[toneColor[tone]] },
        scale === 1 ? style : scaleType(StyleSheet.flatten(style) ?? {}, scale),
      ]}
    />
  );
}
