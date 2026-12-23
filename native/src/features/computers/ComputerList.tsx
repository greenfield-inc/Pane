import { LegendList } from '@legendapp/list/react-native';
import { useState, type ReactElement } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';
import type { TailnetMachine } from '@shared/types/workspaceAccess';

import { passwordProblem } from '@/auth/computers';
import { useActiveHost } from '@/auth/hostsStore';
import { useSidebarInset } from '@/features/layout/BesideColumn';
import { TAILNET_STATE_TEXT } from '@/features/machines/machines';
import { useTheme } from '@/theme';
import { Button, Skeleton, SkeletonSwap, Text, TextField } from '@/ui';

import { OsLogo } from './OsLogo';
import { useComputers, useConnectComputer } from './useComputers';


interface ComputerListProps {
  /** A computer this phone can reach, asked for the list. */
  directory: RemotePaneConnectionProfile | null;
  /** Above the list, such as the "Find your computers" form. */
  header?: ReactElement;
  onConnected?: () => void;
  connected: boolean;
  onDirectoryChange: (profile: RemotePaneConnectionProfile) => void;
}

/** Your computers on Tailscale, as desktop Pane lists them: tap Connect, no code. */
export function ComputerList({ directory, header, onConnected, connected: isConnected, onDirectoryChange }: ComputerListProps) {
  const theme = useTheme();
  const sidebar = useSidebarInset();
  // At the largest text sizes the button goes under the name instead of squeezing it.
  const stacked = useWindowDimensions().fontScale >= 1.6;
  const computers = useComputers(directory);
  const connect = useConnectComputer(onConnected);
  const active = useActiveHost();
  const [password, setPassword] = useState<{ name: string; value: string } | null>(null);

  const [directoryPassword, setDirectoryPassword] = useState('');
  const directoryProblem = passwordProblem(computers.error);
  const list = computers.data;
  const machines = list?.ok ? list.machines : [];
  const domain = list?.ok ? list.domain : null;
  const failure = connect.error && connect.variables ? { name: connect.variables.machine.name, problem: passwordProblem(connect.error) } : null;

  const start = (machine: TailnetMachine, value?: string) => {
    if (!domain) return;
    connect.mutate({ machine, domain, password: value ?? (directory?.tailnetMachine === machine.name && directory.tailnetDomain === domain ? directory.token : undefined) });
  };

  const renderItem = ({ item: machine, index }: { item: TailnetMachine; index: number }) => {
    const connected = isConnected && active?.tailnetMachine === machine.name && active.tailnetDomain === domain;
    const connectable = machine.state !== 'offline' && machine.state !== 'unreachable' && machine.state !== 'refused';
    const pending = connect.isPending && connect.variables?.machine.name === machine.name;
    // Ask for the password when the computer says it needs one, or rejected the last one.
    const askPassword = password?.name === machine.name
      || (failure?.name === machine.name && failure.problem !== null);
    const detail = [TAILNET_STATE_TEXT[machine.state], machine.mine ? null : machine.ownerLogin].filter(Boolean).join(' · ');
    const rowError = failure?.name === machine.name
      ? failure.problem === 'invalid' ? 'That password is wrong.' : failure.problem ? null : connect.error?.message
      : null;

    return (
      // One grouped card: the end rows round its corners, the rest share hairline separators.
      <View
        testID={`computer-${machine.name}`}
        style={[
          styles.row,
          {
            backgroundColor: theme.colors.card,
            borderColor: theme.colors.cardBorder,
            borderTopWidth: index === 0 ? StyleSheet.hairlineWidth : 0,
            borderBottomWidth: index === machines.length - 1 ? StyleSheet.hairlineWidth : 0,
            borderTopLeftRadius: index === 0 ? theme.radius.card : 0,
            borderTopRightRadius: index === 0 ? theme.radius.card : 0,
            borderBottomLeftRadius: index === machines.length - 1 ? theme.radius.card : 0,
            borderBottomRightRadius: index === machines.length - 1 ? theme.radius.card : 0,
          },
        ]}
      >
        {index > 0 ? <View style={[styles.separator, { backgroundColor: theme.colors.border }]} /> : null}
        <View style={[styles.summary, stacked && styles.stacked]}>
          <View style={styles.logo}><OsLogo os={machine.os} /></View>
          <View style={[styles.text, stacked && styles.stackedText]}>
            <Text variant="rowTitle" numberOfLines={1}>{machine.name}</Text>
            <Text variant="rowDetail" tone="muted" numberOfLines={1}>{detail}</Text>
          </View>
          {askPassword ? null : (
            <Button
              testID={`computer-connect-${machine.name}`}
              title={connected ? 'Connected' : 'Connect'}
              variant={connected ? 'secondary' : 'primary'}
              disabled={connected || !connectable || connect.isPending}
              loading={pending}
              onPress={() => (machine.state === 'password-required'
                ? setPassword({ name: machine.name, value: '' })
                : start(machine))}
            />
          )}
        </View>
        {askPassword ? (
          <View style={styles.password}>
            <TextField
              testID={`computer-password-${machine.name}`}
              placeholder="Password"
              value={password?.name === machine.name ? password.value : ''}
              onChangeText={value => setPassword({ name: machine.name, value })}
              secureTextEntry
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              onSubmitEditing={() => start(machine, password?.value)}
            />
            <View style={styles.actions}>
              <Button testID={`computer-password-cancel-${machine.name}`} title="Cancel" variant="plain" onPress={() => { setPassword(null); connect.reset(); }} />
              <Button
                testID={`computer-password-connect-${machine.name}`}
                title="Connect"
                loading={pending}
                disabled={!password?.value}
                onPress={() => start(machine, password?.value)}
              />
            </View>
          </View>
        ) : null}
        {rowError ? <Text variant="rowDetail" tone="danger">{rowError}</Text> : null}
      </View>
    );
  };

  return (
    <View style={[styles.page, { backgroundColor: theme.colors.grouped }, sidebar]}>
    <LegendList
      testID="computers-list"
      data={machines}
      keyExtractor={machine => machine.dnsName}
      estimatedItemSize={64}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      refreshing={computers.isRefetching}
      onRefresh={() => void computers.refetch()}
      style={styles.page}
      contentContainerStyle={styles.content}
      renderItem={renderItem}
      ListHeaderComponent={(
        <View style={styles.header}>
          {header}
          {list?.ok ? <Text variant="sectionLabel" tone="muted" style={styles.label}>On {list.tailnet}</Text> : null}
          {list && !list.ok ? <Text variant="subhead" tone="danger">{list.reason}. {list.fix}</Text> : null}
          {directoryProblem && directory ? (
            <View style={styles.password}>
              <Text variant="subhead">Password for {directory.label}</Text>
              <TextField
                testID="computers-directory-password"
                placeholder="Password"
                value={directoryPassword}
                onChangeText={setDirectoryPassword}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                error={directoryProblem === 'invalid' ? 'That password is wrong.' : undefined}
              />
              <Button
                testID="computers-directory-unlock"
                title="Find computers"
                disabled={!directoryPassword || computers.isFetching}
                onPress={() => onDirectoryChange({ ...directory, token: directoryPassword })}
              />
            </View>
          ) : computers.error ? <Text variant="subhead" tone="danger">{computers.error.message}</Text> : null}
        </View>
      )}
      ListEmptyComponent={(
        <SkeletonSwap loading={computers.isLoading} skeleton={<ComputersSkeleton />}>
          {list?.ok ? <Text variant="subhead" tone="secondary">Open Pane on another computer on your Tailscale login to see it here.</Text> : null}
        </SkeletonSwap>
      )}
    />
    </View>
  );
}

/** The "On <tailnet>" label over a card of computer rows, while the list loads. */
function ComputersSkeleton() {
  const theme = useTheme();
  return (
    <View testID="computers-skeleton" accessible accessibilityLabel="Loading computers">
      <View style={[styles.label, styles.skeletonLabel]}><Skeleton width={120} height={13} /></View>
      <View style={[styles.skeletonCard, { borderRadius: theme.radius.card, backgroundColor: theme.colors.card, borderColor: theme.colors.cardBorder }]}>
        {[0.4, 0.55].map((width, index) => (
          <View key={width} style={styles.skeletonRow}>
            {index > 0 ? <View style={[styles.separator, { backgroundColor: theme.colors.border }]} /> : null}
            <View style={styles.summary}>
              <View style={styles.logo}><Skeleton width={20} height={20} radius={theme.radius.sm} /></View>
              <View style={styles.text}>
                <Skeleton width={`${width * 100}%`} height={16} style={styles.bone} />
                <Skeleton width="30%" height={12} style={styles.bone} />
              </View>
              <Skeleton width={92} height={44} radius={theme.radius.md} />
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  content: { paddingHorizontal: 16, paddingVertical: 16 },
  header: { gap: 12, marginBottom: 8 },
  label: { paddingHorizontal: 4 },
  // Where the label sits once loaded: the header's 12 pt gap under it, less its 8 pt margin, then 8 pt above the rows.
  skeletonLabel: { justifyContent: 'center', height: 18, marginTop: 4, marginBottom: 8 },
  skeletonCard: { overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth },
  // A computer row's footprint, inside the card's own border.
  skeletonRow: { minHeight: 58, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 9 },
  bone: { marginVertical: 3 },
  row: { minHeight: 58, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 9, gap: 8, borderLeftWidth: StyleSheet.hairlineWidth, borderRightWidth: StyleSheet.hairlineWidth },
  // Inset past the logo, as ListSection does below a row with a leading icon.
  separator: { position: 'absolute', top: 0, left: 54, right: 0, height: StyleSheet.hairlineWidth },
  summary: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  stacked: { flexDirection: 'column', alignItems: 'flex-start' },
  stackedText: { flex: 0, alignSelf: 'stretch' },
  logo: { width: 24, alignItems: 'center' },
  text: { flex: 1, minWidth: 0, gap: 1 },
  password: { gap: 8 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
});
