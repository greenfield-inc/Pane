import { useState } from 'react';
import { Image, Pressable, StyleSheet } from 'react-native';

import { useDoc } from '@/features/pages/useDoc';
import { PictureViewer } from '@/features/pages/PictureViewer';
import { useTheme } from '@/theme';
import { pressedOpacity } from '@/ui';

/** An option's picture; a tap opens it over the whole screen. Nothing while the computer hasn't sent one the phone can draw: a computer on an older Pane never does. */
export function OptionPicture({ path, approval, label, testID }: { path: string; approval: string; label: string; testID: string }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const { data } = useDoc({ path, approval });
  // React Native's Image draws no SVG.
  if (data?.kind !== 'image' || data.dataUrl.startsWith('data:image/svg')) return null;
  return (
    <>
      <Pressable testID={testID} accessibilityRole="imagebutton" accessibilityLabel={`Picture of ${label}`} accessibilityHint="Opens it full screen" onPress={() => setOpen(true)} style={({ pressed }) => [styles.box, { borderColor: colors.border, opacity: pressedOpacity(pressed) }]}>
        <Image accessible={false} source={{ uri: data.dataUrl }} resizeMode="cover" style={StyleSheet.absoluteFill} />
      </Pressable>
      <PictureViewer pictures={[{ src: data.dataUrl, label }]} open={open ? 0 : null} onClose={() => setOpen(false)} />
    </>
  );
}

const styles = StyleSheet.create({
  box: { width: 96, height: 64, marginVertical: 13, marginRight: 14, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth * 2, overflow: 'hidden' },
});
