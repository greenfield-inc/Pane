import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { EDIT_NOTICE, type MessageEdit } from '@shared/chatTabEdit';
import type { ChatTabClient, ChatTabConversation } from '@shared/types/chatTab';

import { scaleType, useTheme } from '@/theme';
import { Button, Text } from '@/ui';

import { ComposerSheet } from '../composer/ComposerSheet';

export function EditMessageSheet({ edit, disabled, onSend, onClose }: {
  edit: MessageEdit; disabled: boolean; onSend: (text: string) => Promise<void>; onClose: () => void;
}) {
  const theme = useTheme();
  const [text, setText] = useState(edit.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const send = async () => {
    setBusy(true);
    setError(undefined);
    try { await onSend(text); onClose(); }
    catch (failure) {
      setBusy(false);
      setError(failure instanceof Error ? failure.message : 'Could not continue from this message.');
    }
  };
  return <ComposerSheet visible onClose={() => { if (!busy) onClose(); }}>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
      <Text variant="headline" accessibilityRole="header">Edit and continue</Text>
      <Text variant="subhead">{EDIT_NOTICE}{edit.images && ' Attached images will be sent again.'}</Text>
      <TextInput accessibilityLabel="Edited message" multiline autoFocus editable={!busy} value={text} onChangeText={setText}
        style={[scaleType(styles.input, theme.uiScale), { color: theme.chat.foreground, backgroundColor: theme.chat.muted, borderRadius: theme.radius.card }]} />
      {error && <Text tone="danger" accessibilityRole="alert">{error}</Text>}
      <Button title="Send edit" loading={busy} disabled={disabled || !text.trim()} onPress={() => void send()} />
      <Button title="Cancel" variant="plain" disabled={busy} onPress={onClose} />
    </ScrollView>
  </ComposerSheet>;
}

export function ResumeSheet({ chat, panelId, onClose }: { chat: ChatTabClient; panelId: string; onClose: () => void }) {
  const [rows, setRows] = useState<ChatTabConversation[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    void chat.conversations(panelId).then(setRows, failure => setError(failure instanceof Error ? failure.message : 'Could not load conversations.'));
  }, [chat, panelId]);
  const resume = async (sessionId: string) => {
    setBusy(true);
    try { await chat.resume(panelId, sessionId); onClose(); }
    catch (failure) {
      setBusy(false);
      setError(failure instanceof Error ? failure.message : 'Could not open this conversation.');
    }
  };
  return <ComposerSheet visible onClose={onClose}>
    <View style={styles.content}>
      <Text variant="headline" accessibilityRole="header">Continue a past conversation</Text>
      {error && <Text tone="danger" accessibilityRole="alert">{error}</Text>}
      {!error && !rows && <Text>Loading conversations...</Text>}
      {rows?.length === 0 && <Text>No past conversations in this folder yet.</Text>}
      <ScrollView>
        {rows?.map(row => <Pressable key={row.sessionId} accessibilityRole="button" disabled={busy || !!row.current || !!row.openIn}
          style={styles.row} onPress={() => void resume(row.sessionId)}>
          <Text numberOfLines={2}>{row.title || 'Untitled conversation'}</Text>
          <Text variant="footnote">{[row.updatedAt && new Date(row.updatedAt).toLocaleString(), row.current ? 'Open here' : row.openIn && 'Open in ' + row.openIn.title].filter(Boolean).join(' / ')}</Text>
        </Pressable>)}
      </ScrollView>
    </View>
  </ComposerSheet>;
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 16, paddingBottom: 12, gap: 10, flexShrink: 1 },
  input: { minHeight: 96, maxHeight: 180, padding: 12, fontSize: 16, textAlignVertical: 'top' },
  row: { paddingVertical: 12 },
});
