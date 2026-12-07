import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, Switch, View } from 'react-native';

import type { VoiceTranscriptionMode } from '@shared/types/voiceTranscription';
import { dictationModeRows } from '@shared/voice/dictationMic';

import { useDaemon } from '@/daemon';
import { useTheme } from '@/theme';
import { Icon, ListRow, ListSection, Text } from '@/ui';

import { ComposerSheet, useAfterSheetCloses } from '../composer/ComposerSheet';
import { isDemoProfile } from '../demo/demoHost';
import { explainDemoLimit } from '../demo/explainDemoLimit';
import { useDictationPreferences } from './dictationPreferences';
import type { useVoiceDictation } from './useVoiceDictation';
import { VoiceSetupSheet } from './VoiceSetupSheet';

type Voice = ReturnType<typeof useVoiceDictation>;

/** How long "Voice keys saved" stays above the box. */
const NOTICE_MS = 4000;

/** The mic's two sheets for one composer: setup (no key yet) and options (a long-press). */
export function useDictationSheets() {
  const { profile } = useDaemon();
  const [open, setOpen] = useState<'setup' | 'options' | null>(null);
  const [setupMode, setSetupMode] = useState<VoiceTranscriptionMode>('streaming');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => setSaved(false), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [saved]);
  return {
    open,
    setupMode,
    /** The setup sheet's keys were saved to the host just now. */
    saved,
    /** Opens setup for `mode`, else the mode picked in the options, else Live. The demo explains it can't. */
    openSetup: (mode?: VoiceTranscriptionMode) => {
      if (isDemoProfile(profile)) {
        explainDemoLimit('Voice');
        return;
      }
      setSetupMode(mode ?? useDictationPreferences.getState().mode ?? 'streaming');
      setOpen('setup');
    },
    openOptions: () => setOpen('options'),
    close: () => setOpen(null),
    started: (keysSaved: boolean) => {
      setOpen(null);
      setSaved(keysSaved);
    },
  };
}

/** Renders the sheets `useDictationSheets` opens. */
export function DictationSheets({ sheets, voice }: { sheets: ReturnType<typeof useDictationSheets>; voice: Voice }) {
  return (
    <>
      <VoiceSetupSheet
        // A new mode starts the sheet afresh in that mode.
        key={sheets.setupMode}
        initialMode={sheets.setupMode}
        visible={sheets.open === 'setup'}
        onClose={sheets.close}
        voice={voice}
        onStarted={sheets.started}
      />
      <DictationOptionsSheet visible={sheets.open === 'options'} onClose={sheets.close} voice={voice} onSetup={sheets.openSetup} />
    </>
  );
}

/** "Voice keys saved to <host>", above the box for a few seconds after setup saves keys. */
export function VoiceSavedNotice() {
  const theme = useTheme();
  const { profile } = useDaemon();
  return (
    <View testID="voice-keys-saved" accessibilityLiveRegion="polite" style={[styles.notice, { borderRadius: theme.radius.lg, borderColor: theme.colors.border, backgroundColor: theme.colors.surfaceRaised }]}>
      <Icon ios="checkmark" android="check" size={13} color={theme.colors.success} />
      <Text variant="footnote" style={{ color: theme.colors.success }}>Voice keys saved to {profile.label}</Text>
    </View>
  );
}

/**
 * The mic's options: Live or Recorded (a mode the host has no key for shows
 * which key, and opens setup), "Send when I stop", and the host's voice keys
 * in Settings › Voice. Kept on this device.
 */
function DictationOptionsSheet({ visible, onClose, voice, onSetup }: {
  visible: boolean;
  onClose: () => void;
  voice: Voice;
  onSetup: (mode: VoiceTranscriptionMode) => void;
}) {
  const theme = useTheme();
  const { profile } = useDaemon();
  const chosen = useDictationPreferences(state => state.mode);
  const setMode = useDictationPreferences(state => state.setMode);
  const sendOnStop = useDictationPreferences(state => state.sendOnStop);
  const setSendOnStop = useDictationPreferences(state => state.setSendOnStop);
  const { afterClose, onDismiss } = useAfterSheetCloses();
  const rows = voice.host ? dictationModeRows(chosen, voice.host) : [];
  const leave = (next: () => void) => {
    afterClose(next);
    onClose();
  };

  return (
    <ComposerSheet visible={visible} onClose={onClose} onDismiss={onDismiss} testID="dictation-options-sheet">
      <View style={styles.content}>
        <Text variant="headline" accessibilityRole="header" style={styles.title}>Dictation</Text>
        <ListSection>
          {rows.map(row => (
            <View key={row.mode} style={{ opacity: row.available ? 1 : 0.55 }}>
              <ListRow
                testID={`dictation-mode-${row.mode}`}
                title={row.label}
                subtitle={row.detail}
                trailing={<View style={styles.check}>{row.selected ? <Icon ios="checkmark" android="check" size={17} color={theme.colors.accent} /> : null}</View>}
                onPress={() => {
                  setMode(row.mode);
                  if (row.available) onClose();
                  else leave(() => onSetup(row.mode));
                }}
              />
            </View>
          ))}
        </ListSection>
        <ListSection>
          <ListRow
            title="Send when I stop"
            subtitle="Skips the review step"
            trailing={(
              <Switch
                testID="dictation-send-on-stop"
                accessibilityLabel="Send when I stop"
                trackColor={{ true: theme.colors.accent, false: undefined }}
                value={sendOnStop}
                onValueChange={setSendOnStop}
              />
            )}
          />
        </ListSection>
        <ListSection>
          <ListRow
            testID="dictation-voice-settings"
            title="Voice settings"
            subtitle={`Keys on ${profile.label}`}
            trailing="chevron"
            onPress={() => leave(() => router.push('/settings/voice'))}
          />
        </ListSection>
      </View>
    </ComposerSheet>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 16, paddingBottom: 8, gap: 16 },
  title: { paddingHorizontal: 4 },
  check: { width: 20, alignItems: 'center' },
  notice: { alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 5, borderWidth: 1 },
});
