import { CameraView, useCameraPermissions } from 'expo-camera';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, Linking, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { parseRelayPairingLink, type RelayPairingLink } from '@shared/remoteClient';

import { useTheme } from '@/theme';
import { Button, EmptyState, Screen, Text } from '@/ui';

import { RelayPairPrompt } from './RelayPairPrompt';

/** Scanning a pairing link or connection code opens the same confirmation as pasting it. */
export function PairingCamera({ caption, actions, onPaired }: { caption: string; actions: ReactNode; onPaired?: () => void }) {
  const theme = useTheme();
  // Opening the scanner asks iOS or Android directly; the system dialog shows the camera purpose string.
  const [permission, , getPermission] = useCameraPermissions({ request: true });
  const cancelled = useRef<{ code: string; until: number } | null>(null);
  const [scanned, setScanned] = useState<{ code: string; link: RelayPairingLink | null } | null>(null);

  // Pick up a change made in Settings when the person comes back to the app.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void getPermission();
    });
    return () => subscription.remove();
  }, [getPermission]);

  if (!permission || permission.status === 'undetermined') {
    return <View style={[styles.fill, { backgroundColor: 'black' }]} />;
  }

  if (!permission.granted) {
    return (
      <SafeAreaView style={[styles.fill, { backgroundColor: theme.colors.background }]}>
        <EmptyState
          testID="scan-camera-off"
          title="Camera is off"
          message="Scanning the code uses the camera. You can turn on camera access for Pane in Settings, or paste a connection code instead."
          action={
            <View style={styles.actions}>
              <Button testID="scan-open-settings" title="Open Settings" variant="secondary" onPress={() => void Linking.openSettings()} />
              {actions}
            </View>
          }
        />
      </SafeAreaView>
    );
  }

  const scanAgain = () => {
    cancelled.current = null;
    setScanned(null);
  };

  if (scanned) {
    return (
      <SafeAreaView style={[styles.fill, { backgroundColor: theme.colors.background }]}>
        <Screen scroll>
          <RelayPairPrompt code={scanned.code} link={scanned.link} onPaired={onPaired} onCancel={() => {
            // Give the person time to move the camera away before accepting the same code again.
            cancelled.current = { code: scanned.code, until: Date.now() + 2_000 };
            setScanned(null);
          }} onScanAgain={scanAgain} />
        </Screen>
      </SafeAreaView>
    );
  }

  return (
    <View style={[styles.fill, { backgroundColor: 'black' }]}>
      <CameraView
        style={StyleSheet.absoluteFill}
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={({ data }) => {
          if (data === cancelled.current?.code && Date.now() < cancelled.current.until) return;
          const link = parseRelayPairingLink(data);
          if (!link && !data.startsWith('pane-remote://')) return;
          setScanned({ code: data, link });
        }}
      />
      <SafeAreaView style={styles.overlay} pointerEvents="box-none">
        <Text variant="headline" style={styles.caption}>{caption}</Text>
        <View style={styles.frame} />
        <View style={styles.actions}>{actions}</View>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  overlay: { flex: 1, justifyContent: 'space-between', padding: 24, alignItems: 'stretch' },
  caption: { color: 'white', textAlign: 'center', marginTop: 16 },
  frame: { alignSelf: 'center', width: 240, height: 240, borderRadius: 24, borderWidth: 3, borderColor: 'rgba(255,255,255,0.9)' },
  actions: { gap: 8 },
});
