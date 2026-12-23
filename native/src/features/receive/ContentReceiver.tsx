import { useState, type ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '@/theme';

import { NativeReceiver, type ReceivedContent } from '../../../modules/pane-content';

export interface ContentReceiverProps {
  /** The types to take: IMAGES_ONLY or ANY_FILE (./received). Text always goes to the text box. */
  accepts: string[];
  /** False while the composer can't take anything. */
  enabled?: boolean;
  onReceive: (content: ReceivedContent) => void;
  /** The outline's corner radius, to match the composer it surrounds. */
  radius?: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}

/**
 * Wraps a composer so images and files can be dropped on it, pasted into its
 * text box or sent from the keyboard (modules/pane-content). While a drag it
 * would take is under way, the composer wears an accent outline. In a build
 * without the module it is a plain view.
 */
export function ContentReceiver({ accepts, enabled = true, onReceive, radius, style, children }: ContentReceiverProps) {
  const theme = useTheme();
  const [dragging, setDragging] = useState(false);
  if (!NativeReceiver) return <View style={style}>{children}</View>;
  return (
    <NativeReceiver
      mimeTypes={accepts}
      receiving={enabled}
      onReceive={event => {
        setDragging(false);
        onReceive(event.nativeEvent);
      }}
      onDragActive={event => setDragging(event.nativeEvent.active)}
      style={style}
    >
      {children}
      {dragging && enabled ? (
        <View testID="drop-target" pointerEvents="none" style={[StyleSheet.absoluteFill, styles.outline, { borderColor: theme.colors.accent, borderRadius: radius ?? theme.radius.lg }]} />
      ) : null}
    </NativeReceiver>
  );
}

const styles = StyleSheet.create({
  outline: { borderWidth: 2 },
});
