import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { notifyAnswerCommand, type NotifyItem } from '@shared/types/notify';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { useTheme } from '@/theme';
import { Button, Text } from '@/ui';

import { useMachineNotifyCommand, useNotifyCommand } from './hooks';
import { inTerminalMessage } from './notifyQuestions';

/**
 * Yes, No and Send under an Approvals row or on its card for an agent's terminal prompt (nothing for other
 * questions); its other choices are in the question's sheet. `machine` is another saved machine the prompt is on, answered there
 * without switching. A prompt only its terminal can answer now gets a line saying so instead of buttons.
 */
export function AgentPromptActions({ item, machine, inset = 36, onAnswered }: {
  item: NotifyItem;
  /** The host took the answer (the approval card holds it for Undo from then). */
  onAnswered?: () => void;
  /** Lines the buttons up with the row's title, past its status dot. */
  inset?: number;
  machine?: RemotePaneConnectionProfile | null;
}) {
  const onAccepted = () => {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    onAnswered?.();
  };
  const live = useNotifyCommand(onAccepted);
  const remote = useMachineNotifyCommand(machine ?? null, onAccepted);
  const command = machine ? remote : live;
  const theme = useTheme();
  const [picked, setPicked] = useState('');
  const prompt = item.agentPrompt;
  if (!prompt) return null;
  if (prompt.inTerminal) {
    return <Line inset={inset} testID={`agent-prompt-in-terminal-${item.id}`} text={inTerminalMessage(item)} />;
  }
  const choices = [{ name: 'yes', title: 'Yes', choice: prompt.yes }, { name: 'no', title: 'No', choice: prompt.no }];
  return (
    <View style={[styles.actions, { paddingLeft: inset }]}>
      <View style={styles.buttons}>
        {choices.map(({ name, title, choice }) => {
          const selected = picked === choice;
          return (
            <Pressable key={name} testID={`agent-prompt-${name}-${item.id}`} accessibilityRole="radio" accessibilityLabel={title} accessibilityState={{ checked: selected, disabled: command.isPending }}
              disabled={command.isPending} onPress={() => setPicked(selected ? '' : choice)}
              style={({ pressed }) => [styles.pick, { borderRadius: theme.radius.md, borderColor: selected ? theme.colors.accent : theme.colors.border, backgroundColor: pressed ? theme.colors.surfacePressed : selected ? theme.colors.selected : theme.colors.surface }]}>
              <Text variant="callout" style={styles.bold}>{title}</Text>
            </Pressable>
          );
        })}
        <View style={styles.button}>
          <Button testID={`agent-prompt-send-${item.id}`} title="Send" loading={command.isPending} disabled={!picked} onPress={() => command.mutate([notifyAnswerCommand(item, { choice: picked })])} />
        </View>
      </View>
      {command.isError ? <Text testID={`agent-prompt-error-${item.id}`} variant="footnote" tone="danger">{command.error.message}</Text> : null}
    </View>
  );
}

function Line({ text, testID, inset }: { text: string; testID: string; inset: number }) {
  return (
    <View style={[styles.actions, { paddingLeft: inset }]}>
      <Text testID={testID} variant="subhead" tone="secondary">{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  actions: { gap: 6, paddingRight: 12, paddingBottom: 12 },
  buttons: { flexDirection: 'row', gap: 10 },
  button: { flex: 1, maxWidth: 160 },
  pick: { flex: 1, maxWidth: 120, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1 },
  bold: { fontWeight: '600' },
});
