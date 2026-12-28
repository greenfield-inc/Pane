import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Switch, View } from 'react-native';

import { DEFAULT_RELAY_DOMAIN, RelayPairingError, type RelayPairingLink } from '@shared/remoteClient';
import { linkJoin, type LinkPreviewAnswer } from '@shared/remoteClient/relayLinkPreview';
import { DEVICE_ACCESS_LABELS, READ_ONLY_GRANT_HELP } from '@shared/types/accessLevel';

import { isPersonalProfile, isReadOnlyProfile } from '@/auth/access';
import { useHostsStore } from '@/auth/hostsStore';
import { goBack } from '@/features/app/goBack';
import { ReadOnlyChip } from '@/features/hosts/ReadOnlyChip';
import { Button, ListRow, ListSection, Text } from '@/ui';

import { describeConnectionCode } from './describeCode';
import { previewLink, usePairing } from './usePairing';

/** Scanning, opening and pasting a code all wait for the same confirmation. */
export function RelayPairPrompt({ code, link, onPaired, onCancel = goBack, onScanAgain }: {
  code: string;
  link: RelayPairingLink | null;
  onPaired?: () => void;
  onCancel?: () => void;
  onScanAgain?: () => void;
}) {
  const pairing = usePairing(onPaired);
  const [isPersonal, setPersonal] = useState(true);
  const [preview, setPreview] = useState<LinkPreviewAnswer>();
  const [unreachable, setUnreachable] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);
  const saved = useHostsStore(state => state.profiles).filter(isPersonalProfile);
  const customRelay = link && link.domain !== DEFAULT_RELAY_DOMAIN;
  // Keep the first contact with a custom relay behind a tap unless we need to show both groups.
  const check = link && (!customRelay || saved.some(profile => profile.relay && !isReadOnlyProfile(profile)));
  useEffect(() => {
    if (!link || !check) return;
    let active = true;
    previewLink(link).then(result => {
      if (active) setPreview(result);
    }, (error: Error) => { if (active) setUnreachable(error); });
    return () => { active = false; };
  }, [attempt, check, link]);

  const error = unreachable ?? pairing.error;
  if (check && preview === undefined && !error) {
    return (
      <View style={styles.container} testID="relay-pair-checking">
        <Text variant="title">{`Checking ${link.name}…`}</Text>
        <ActivityIndicator />
      </View>
    );
  }

  const host = link ? null : describeConnectionCode(code);
  const join = link && linkJoin(link, preview ?? null, saved);
  const name = preview?.group[0]?.name ?? link?.name ?? host?.label ?? 'this computer';
  const watchOnly = preview?.access === 'read';
  const linking = isPersonal && !watchOnly && join;
  const pair = () => {
    if (unreachable) {
      setUnreachable(null);
      setAttempt(attempt + 1);
    } else {
      pairing.mutate({ code, preview, isPersonal });
    }
  };
  const confirm = watchOnly ? `Pair ${DEVICE_ACCESS_LABELS.read}` : linking ? `Link ${name}` : 'Pair';
  return (
    <View style={styles.container} testID={join ? 'relay-pair-join' : 'relay-pair'}>
      <Text variant="title">{watchOnly ? `Watch ${name}` : `Pair with ${name}`}</Text>
      {host ? <Text variant="callout" tone="secondary">{host.baseUrl}</Text> : null}
      {watchOnly ? <ReadOnlyChip /> : null}
      {preview === null ? (
        <Text variant="callout" tone="secondary">{`${name} didn’t say what this code gives. It may be ${DEVICE_ACCESS_LABELS.read}.`}</Text>
      ) : null}
      {customRelay ? (
        <Text variant="callout" tone="secondary" testID="relay-pair-domain">
          {`This code connects through ${link.domain}. Pair only if you set up this relay.`}
        </Text>
      ) : null}
      {preview && preview.group.length > 1 ? (
        <ListSection title="From this link">
          {preview.group.map(computer => <ListRow key={computer.id} title={computer.name} subtitle={computer.id === link?.computerId ? 'Made this link' : undefined} />)}
        </ListSection>
      ) : null}
      {watchOnly ? <Text variant="callout" tone="secondary">{READ_ONLY_GRANT_HELP}</Text> : (
        <ListSection footer={isPersonal
          ? 'Share integration keys and Pane secrets with your other computers. Turn this off for someone else’s computer.'
          : 'Your phone will keep keys and secrets separate and won’t link this computer to yours.'}>
          <ListRow title="This is my computer" titleLines={0} trailing={
            <Switch testID="pair-personal" accessibilityLabel="This is my computer" value={isPersonal} disabled={pairing.isPending} onValueChange={setPersonal} />
          } />
        </ListSection>
      )}
      {linking ? (
        <ListSection title="Link with" footer="Linked computers can run agents on each other.">
          {linking.here.map(label => <ListRow key={label} title={label} />)}
        </ListSection>
      ) : null}
      {error ? (
        <View accessibilityRole="alert">
          <Text variant="headline">{error instanceof RelayPairingError ? error.message : 'Couldn’t pair'}</Text>
          <Text variant="callout" tone="secondary">{error instanceof RelayPairingError ? error.detail : error.message}</Text>
        </View>
      ) : null}
      {error instanceof RelayPairingError && error.scanAgain ? (
        <Button testID="relay-pair-scan" title="Scan the new code" onPress={onScanAgain ?? (() => router.replace('/scan'))} />
      ) : (
        <Button testID="relay-pair-confirm" title={error ? 'Try again' : confirm} loading={pairing.isPending} onPress={pair} />
      )}
      <Button testID="relay-pair-cancel" variant="secondary" title="Cancel" disabled={pairing.isPending} onPress={onCancel} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 12, paddingTop: 8 },
});
