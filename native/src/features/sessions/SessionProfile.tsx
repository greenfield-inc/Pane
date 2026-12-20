import * as Haptics from 'expo-haptics';
import { useSyncExternalStore } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { agentLabel } from '@shared/agents';
import { arrangeComposerControls, triggerLabels } from '@shared/chatComposerControls';
import type { AgentFarmProfileList } from '@shared/types/agentFarmProfiles';
import type { OrchestrationSessionRecord } from '@shared/types/orchestrationSession';
import type { ToolPanel } from '@shared/types/panels';

import { useDaemon, useInvokeQuery, useReadOnlyHost } from '@/daemon';
import { useTheme } from '@/theme';
import { pressedOpacity, Text } from '@/ui';

import { chatTabViewerFor } from '../chatTab/useChatTab';
import { WorkingRing } from '../home/SessionRows';
import { FloatingCard, type CardPlace } from '../layout/FloatingCard';
import { FLOAT_SIZE } from '../layout/floating';
import { useLargeText } from '../newSession/NewParts';
import { ProfileAvatar } from '../newSession/ProfileAvatar';
import { PICTURES_READ, profilePicture, type ProfilePictures } from '../newSession/profilePictures';
import { useSessionActivity } from './hooks';
import { sessionWho, type SessionWho } from './sessionWho';

export interface SessionFace extends SessionWho { picture?: string }

const never = () => () => undefined;

/**
 * Who the Session is with, at once from what the phone has, and their picture when it comes. A computer's
 * pictures can be 1 MB: they are read once the chat on screen has its messages, and not again on each
 * return to the app or reconnect, which the chat needs the connection for. `chat` is the chat on screen.
 */
export function useSessionFace(session: OrchestrationSessionRecord | undefined, opened: boolean, chat: ToolPanel | undefined): SessionFace | undefined {
  const { client, profile } = useDaemon();
  const readOnly = useReadOnlyHost();
  const viewer = chat?.type === 'chat' ? chatTabViewerFor(profile.id, chat.id, client).viewer : undefined;
  const chatRead = useSyncExternalStore(viewer?.subscribe ?? never, () => !viewer || viewer.snapshot().transcript !== undefined);
  // A Read only phone is refused both.
  const ready = opened && chatRead && !readOnly;
  const quiet = { meta: { onScreen: false }, refetchOnWindowFocus: false, refetchOnReconnect: false };
  const ref = session && sessionWho(session, undefined).profileRef;
  const profiles = useInvokeQuery<AgentFarmProfileList>('chat-tab:profiles', [], { retry: false, staleTime: 60_000, ...quiet, enabled: ready && !!ref });
  const pictures = useInvokeQuery<ProfilePictures>('profiles:photos', [], { ...PICTURES_READ, ...quiet, enabled: ready && !!ref && !!profiles.data?.profiles.length });
  if (!session) return undefined;
  const who = sessionWho(session, profiles.data);
  return { ...who, picture: profilePicture(pictures.data, who.profileRef) };
}

/** Who the Session is with, as the button that opens its menu; a hold, or VoiceOver's action, opens the card about them. */
export function ProfileButton({ face, size = FLOAT_SIZE, testID, waiting = 0, onPress, onAbout }: {
  face: SessionFace;
  /** The picture's, inside a 48 pt button. */
  size?: number;
  testID: string;
  waiting?: number;
  onPress: () => void;
  onAbout: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={waiting > 0 ? `${face.name}, ${waiting} waiting` : face.name}
      accessibilityHint="Opens the Session’s menu"
      accessibilityActions={[{ name: 'about', label: `About ${face.name}` }]}
      onAccessibilityAction={event => { if (event.nativeEvent.actionName === 'about') onAbout(); }}
      onPress={onPress}
      onLongPress={() => {
        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        onAbout();
      }}
      style={({ pressed }) => [styles.button, size === FLOAT_SIZE ? [styles.raised, { shadowColor: colors.shadow }] : null, { opacity: pressedOpacity(pressed) }]}
    >
      <Avatar face={face} size={size} />
    </Pressable>
  );
}

const Avatar = ({ face, size }: { face: SessionFace; size: number }) => <ProfileAvatar profileRef={face.profileRef} agent={face.agent} title={face.title} picture={face.picture} size={size} />;

/** The card a hold opens beside the button: who the Session is with. It stays until a tap elsewhere; nothing on it can be pressed. */
export function ProfileCard({ visible, onClose, place, ...about }: AboutProps & { visible: boolean; onClose: () => void; place: CardPlace }) {
  const window = useWindowDimensions();
  const room = window.width - (place.left ?? place.right ?? 0) - CARD_MARGIN;
  const large = useLargeText();
  return (
    <FloatingCard visible={visible} place={place} width={large ? Math.min(LARGE_CARD_WIDTH, room) : Math.min(CARD_WIDTH, room)} onClose={onClose} testID="session-profile-card">
      <About {...about} />
    </FloatingCard>
  );
}

const CARD_WIDTH = 300;
/** With large text, where the picture stands over the name and each fact's name over the fact. */
const LARGE_CARD_WIDTH = 420;
const CARD_MARGIN = 12;

interface AboutProps {
  face: SessionFace;
  session: OrchestrationSessionRecord;
  /** The Session's chat, for its model. */
  chat: ToolPanel | undefined;
}

function About({ face, session, chat }: AboutProps) {
  const theme = useTheme();
  const large = useLargeText();
  const { client, profile } = useDaemon();
  const activity = useSessionActivity().data;
  const working = activity?.some(entry => entry.sessionId === session.id && entry.state === 'working');
  // What the phone last heard from the chat, if it has been open: reading it here would start a chat that isn't on screen.
  const controls = chat?.type === 'chat' ? chatTabViewerFor(profile.id, chat.id, client).viewer.snapshot().view?.controls : undefined;
  const { model, effort } = triggerLabels(arrangeComposerControls(controls ?? []));
  const facts = [
    { name: 'Session', value: session.name },
    { name: 'Agent', value: [agentLabel(session.agent), model, effort].filter(Boolean).join(' · ') },
    { name: 'Computer', value: profile.label },
  ].filter(fact => fact.value);
  return (
    <View style={styles.card}>
      <View style={large ? styles.stackedHead : styles.head}>
        <Avatar face={face} size={64} />
        <View style={large ? null : styles.words}>
          <Text variant="headline" accessibilityRole="header" numberOfLines={large ? undefined : 2} style={styles.name}>{face.name}</Text>
          {activity ? (
            <View style={styles.state}>
              {working ? <WorkingRing size={11} /> : null}
              <Text variant="rowDetail" tone="secondary">{working ? 'Working' : 'Idle'}</Text>
            </View>
          ) : null}
        </View>
      </View>
      {face.description ? <Text testID="session-profile-description" variant="rowDetail" tone="secondary" style={styles.description}>{face.description}</Text> : null}
      <View style={[styles.rule, { backgroundColor: theme.colors.border }]} />
      <View style={styles.facts}>
        {facts.map(fact => (
          <View key={fact.name} accessible accessibilityLabel={`${fact.name}, ${fact.value}`} style={large ? null : styles.fact}>
            <Text variant="rowDetail" tone="muted" style={large ? null : styles.factName}>{fact.name}</Text>
            <Text variant="rowDetail" style={large ? null : styles.factValue}>{fact.value}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  button: { width: FLOAT_SIZE, height: FLOAT_SIZE, borderRadius: FLOAT_SIZE / 2, alignItems: 'center', justifyContent: 'center' },
  raised: { shadowOpacity: 0.12, shadowRadius: 10, shadowOffset: { width: 0, height: 3 } },
  card: { padding: 15 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  stackedHead: { gap: 8 },
  words: { flex: 1, minWidth: 0, gap: 1 },
  name: { lineHeight: 22 },
  state: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  description: { lineHeight: 20, marginTop: 12 },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 12 },
  facts: { gap: 10 },
  fact: { flexDirection: 'row' },
  factName: { width: 80, lineHeight: 20 },
  factValue: { flex: 1, lineHeight: 20 },
});
