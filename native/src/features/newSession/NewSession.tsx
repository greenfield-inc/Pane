import { useMutation, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { File } from 'expo-file-system';
import { useState, type Dispatch, type SetStateAction } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';

import { agentConfig, agentLabel } from '@shared/agents';
import { plainProfileAgent, profileDisplayName } from '@shared/agentProfiles';
import type { AgentChatReceipt } from '@shared/types/agentChat';
import type { AgentFarmProfileList } from '@shared/types/agentFarmProfiles';
import type { ChatTabSend } from '@shared/types/chatTab';
import { createBlockedReason, recentSessions, sessionCreateInput } from '@shared/newSession/newSession';
import { filterSessionChoices, modelDisplayName } from '@shared/newSession/sessionChoices';
import { nextOrchestrationSessionName, type OrchestrationSessionListResult, type OrchestrationSessionRecord, type SessionRuntimes } from '@shared/types/orchestrationSession';
import type { RemotePaneConnectionProfile, RemotePwaAffordances } from '@shared/types/remoteDaemon';
import { DEFAULT_SESSION_PROFILE } from '@shared/types/sessionProfile';

import { CREATE_ON_MACHINE, CREATE_TIMEOUT_MS, useMachineCommand, useMachineQuery } from '@/daemon/machines';
import { useTheme } from '@/theme';
import { failureHaptic, ListSection, Skeleton, Text } from '@/ui';
import { showToast } from '@/ui/toast';

import { addToChatDraft } from '../chatTab/chatDraftAdditions';
import type { ChatDraftImage } from '../chatTab/chatComposer';
import { noteFirstMessage } from '../chatTab/firstMessage';
import { pickChatImages, type PickedChatImages } from '../chatTab/pickChatImages';
import { Focusable } from '../controller/Focusable';
import { rowTime } from '../home/homeSessions';
import { useMachinePrefs } from '../machines/machinePrefs';
import type { Machine } from '../machines/machines';
import { Notice } from '../panes/PaneKit';
import { chatImagesFrom } from '../receive/received';
import { sessionsUnavailable, sessionViewArgs } from '../sessions/hooks';
import { createSession, type CreatedSession } from './createSession';
import { NewComposer } from './NewComposer';
import { machineBlocked } from './newMachine';
import { Dock, FieldCard, Greeting, MachineChip, NewNote, NewScroll, OptionsPage, PickChip, PickRow, SwitchRow } from './NewParts';
import { PickerSheet } from './PickerSheet';
import { ProfileAvatar } from './ProfileAvatar';
import { profilePicture, type ProfilePictures } from './profilePictures';
import { ALL_AGENTS, sessionOptions, startsPinned, type MachineRead } from './sessionOptions';

/** What the person has written and picked for a Session. It outlives a change of machine, and a look at Pane. */
export interface SessionDraft {
  text: string;
  images: ChatDraftImage[];
  readingImages: boolean;
  toKey: string | null;
  name: string;
  goal: string;
  /** Undefined follows the computer's own default. */
  pinned?: boolean;
  /** The launch command picked or typed; null leaves the agent's default. A `saved` one belongs to the machines that have it. */
  launch: { command: string; saved: boolean } | null;
  /** The edited Session behavior; undefined leaves the computer's own. */
  behavior?: string;
  wsl: { machineKey: string; distribution: string } | null;
}

export const newSessionDraft = (toKey: string | null): SessionDraft => ({
  text: '', images: [], readingImages: false, toKey, name: '', goal: '', launch: null, wsl: null,
});

export type NewPage = 'main' | 'options' | 'behavior';

export interface NewSessionProps {
  machine: Machine & { profile: RemotePaneConnectionProfile };
  draft: SessionDraft;
  setDraft: Dispatch<SetStateAction<SessionDraft>>;
  page: NewPage;
  setPage: (page: NewPage) => void;
  onPickMachine: () => void;
  onCreated: (sessionId: string) => void;
  onOpenRecent: (sessionId: string) => void;
}

function machineRead<T>(query: UseQueryResult<T>): MachineRead<T> {
  if (query.data !== undefined) return { data: query.data };
  return query.isError ? 'unavailable' : 'loading';
}

const operationId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** New's Session side: the message is the main thing, who and where sit above it, and the rest is behind Options. */
export function NewSession({ machine, draft, setDraft, page, setPage, onPickMachine, onCreated, onOpenRecent }: NewSessionProps) {
  const queryClient = useQueryClient();
  const send = useMachineCommand();
  const setNewTo = useMachinePrefs(state => state.setNewTo);
  const [sheet, setSheet] = useState<'to' | 'launch' | 'runtime' | null>(null);
  const [imageProblem, setImageProblem] = useState<string>();
  const { profile } = machine;
  const patch = (change: Partial<SessionDraft>) => setDraft(current => ({ ...current, ...change }));

  const sessions = useMachineQuery<OrchestrationSessionListResult>(profile, 'orchestration-sessions:list', [], { retry: false });
  const affordances = useMachineQuery<RemotePwaAffordances>(profile, 'remote:pwa-affordances', [], { staleTime: 5 * 60_000 });
  const profiles = useMachineQuery<AgentFarmProfileList>(profile, 'chat-tab:profiles', [], { retry: false, staleTime: 60_000 });
  // Pictures and pins only add to what shows: a computer too old to have them leaves initials, its own order and Start pinned off.
  const pictures = useMachineQuery<ProfilePictures>(profile, 'profiles:photos', [], { retry: false, staleTime: 5 * 60_000, enabled: !!profiles.data?.profiles.length }).data;
  const pinned = startsPinned(draft.pinned, affordances.data);
  const runtimes = useMachineQuery<SessionRuntimes>(profile, 'orchestration-sessions:runtimes', [], { retry: false, staleTime: 60_000 });

  const distributions = runtimes.data?.distributions ?? [];
  const wslDistribution = draft.wsl?.machineKey === machine.key && distributions.includes(draft.wsl.distribution) ? draft.wsl.distribution : '';
  const savedCommands = affordances.data?.customCommands;
  // A command saved on another computer stays there; one typed here goes along.
  const launchCommand = draft.launch && (!draft.launch.saved || !savedCommands || savedCommands.some(saved => saved.command === draft.launch?.command)) ? draft.launch.command : null;
  const hasText = draft.text.trim().length > 0;
  const hasImages = draft.images.length > 0;
  const { choices, to, profilesNote, launch, target } = sessionOptions({
    machine: { name: machine.name, agents: affordances.data?.sessionAgents ?? ALL_AGENTS, profiles: machineRead(profiles), runtimes: machineRead(runtimes), pins: affordances.data?.pinnedProfiles },
    toKey: draft.toKey, wslDistribution, launchCommand, hasMessage: hasText || hasImages,
  });
  const blocked = createBlockedReason({ machineUnavailable: machineBlocked(machine), readingImages: draft.readingImages, hasImages, hasText, to, launch, target });
  const defaultName = nextOrchestrationSessionName(sessions.data?.sessions ?? []);
  const profileModel = to && !to.profileRef ? agentConfig(to.agent)?.chat?.profileModel : undefined;

  const create = useMutation({
    mutationKey: CREATE_ON_MACHINE,
    mutationFn: async ({ text }: { text: string; machineKey: string }) => {
      if (!to) throw new Error(`${machine.name} has no agent that can run a Session. Install one there, then try again.`);
      const made = await createSession({
        input: sessionCreateInput({ to, startPinned: pinned, goal: draft.goal, launch, profile: draft.behavior, wslDistribution: wslDistribution || undefined }),
        name: draft.name, defaultName, text, images: draft.images, operationId: operationId(),
        create: input => send<CreatedSession>(
          profile, 'orchestration-sessions:create', [input, { chatTabs: true, chatAgents: true }],
          `The connection dropped before ${machine.name} answered. Check its Sessions before trying again: the Session may already exist.`,
          CREATE_TIMEOUT_MS,
        ),
        send: async (panelId: string, request: ChatTabSend) => {
          const receipt = await send<AgentChatReceipt>(profile, 'chat-tab:send', [panelId, request], `${machine.name} didn’t confirm the message.`, CREATE_TIMEOUT_MS);
          if (receipt?.state === 'failed') throw new Error(receipt.error ?? `${machine.name} refused the message`);
        },
        keepDraft: addToChatDraft,
      });
      // Until the chat has it, the new Session shows the message instead of an empty conversation.
      if (text.trim() && !made.notSent && made.view.panel.type === 'chat') noteFirstMessage(made.view.panel.id, text.trim());
      return { ...made, toKey: to.key };
    },
    onSuccess: ({ view, notSent, toKey }) => {
      // The Session opens without another fetch on the machine the phone is on.
      if (machine.current) queryClient.setQueryData([profile.id, 'orchestration-sessions:get', ...sessionViewArgs(view.session.id)], view);
      setNewTo(toKey);
      if (notSent) Alert.alert('First message not sent', notSent);
      onCreated(view.session.id);
    },
    onError: failureHaptic,
    // Created, refused or unconfirmed: read that machine again, so its lists show whether the Session exists.
    onSettled: () => queryClient.invalidateQueries({ queryKey: [profile.id] }),
  });
  const busy = create.isPending;
  const submit = (text = draft.text) => {
    if (busy || blocked || !to) return;
    setImageProblem(undefined);
    create.mutate({ text, machineKey: machine.key });
  };

  const addImages = async (read: () => Promise<PickedChatImages>) => {
    patch({ readingImages: true });
    setImageProblem(undefined);
    try {
      const picked = await read();
      setDraft(current => ({ ...current, images: [...current.images, ...picked.images] }));
      setImageProblem(picked.problem);
    } catch (error) {
      setImageProblem(`${error instanceof Error ? error.message : 'The images couldn’t be read.'} No image was attached: try again, or choose another image.`);
    } finally {
      patch({ readingImages: false });
    }
  };

  if (sessionsUnavailable(sessions.error)) {
    return (
      <>
        <NewScroll>
          <Greeting>What should we work on?</Greeting>
          <Notice testID="new-session-unavailable" message={`${machine.name} runs an older Pane without Sessions. Update Pane there, or start a Pane instead.`} />
        </NewScroll>
        <Dock picks={<MachineChip machine={machine} disabled={false} onPress={onPickMachine} />}>{null}</Dock>
      </>
    );
  }

  if (page === 'behavior') {
    return <BehaviorPage initial={draft.behavior ?? DEFAULT_SESSION_PROFILE} onBack={() => setPage('options')} onSave={behavior => { patch({ behavior }); setPage('options'); }} />;
  }
  if (page === 'options') {
    const savedName = savedCommands?.find(saved => saved.command === launchCommand)?.name;
    return (
      <OptionsPage testID="new-session-options" title="Session options" onBack={() => setPage('main')}>
        <FieldCard testID="new-session-name" label="Name" value={draft.name} onChangeText={name => patch({ name })} placeholder="Named from your first message" returnKeyType="done"
          hint="Optional. Rename it any time from its title." />
        <FieldCard testID="new-session-goal" label="What is this Session for?" value={draft.goal} onChangeText={goal => patch({ goal })} multiline style={styles.goal} />
        <View style={styles.gap}>
          <ListSection>
            <SwitchRow testID="new-session-pinned" title="Start pinned" detail="Show this Session in the pinned section immediately." value={pinned} onChange={next => patch({ pinned: next })} />
            {distributions.length > 0 ? <PickRow testID="new-session-runtime" title="Run agent in" value={wslDistribution ? `WSL · ${wslDistribution}` : 'Windows'} onPress={() => setSheet('runtime')} /> : null}
          </ListSection>
        </View>
        <ListSection title="Launch command and behavior" footer="For a Session that starts an agent on its own; a profile brings its own launch.">
          <PickRow testID="new-session-launch" title="Launch command" value={to?.profileRef ? 'From the profile' : launchCommand === null ? 'Agent default' : savedName ?? launchCommand} disabled={!!to?.profileRef} onPress={() => setSheet('launch')} />
          <PickRow testID="new-session-behavior" title="Session behavior" value={draft.behavior === undefined ? 'Default' : 'Edited'} onPress={() => setPage('behavior')} />
        </ListSection>
        <PickerSheet testID="new-session-runtime-sheet" title="Run agent in" visible={sheet === 'runtime'} onClose={() => setSheet(null)}
          options={[{ key: '', title: 'Windows' }, ...distributions.map(name => ({ key: name, title: `WSL · ${name}` }))]} selected={wslDistribution}
          onPick={distribution => patch({ wsl: distribution ? { machineKey: machine.key, distribution } : null })} />
        <PickerSheet testID="new-session-launch-sheet" title="Launch command" visible={sheet === 'launch'} onClose={() => setSheet(null)}
          options={[{ key: 'default', title: 'Agent default' }, ...(savedCommands ?? []).map(saved => ({ key: `saved:${saved.command}`, title: saved.name, detail: saved.command }))]}
          selected={launchCommand === null ? 'default' : draft.launch?.saved ? `saved:${launchCommand}` : undefined}
          onPick={key => patch({ launch: key === 'default' ? null : { command: key.slice('saved:'.length), saved: true } })}
          footer={(
            <View style={styles.sheetField}>
              <FieldCard testID="new-session-command" label="Custom command and arguments" value={draft.launch && !draft.launch.saved ? draft.launch.command : ''}
                onChangeText={command => patch({ launch: command ? { command, saved: false } : null })} placeholder="claude --model sonnet" autoCapitalize="none" autoCorrect={false} spellCheck={false} returnKeyType="done"
                onSubmitEditing={() => setSheet(null)} hint={`Runs on ${machine.name}. Pane resumes chat Sessions by itself.`} />
            </View>
          )} />
      </OptionsPage>
    );
  }

  const recents = recentSessions(sessions.data?.sessions ?? []);
  // A failure belongs to the computer it happened on.
  const problem = (create.variables?.machineKey === machine.key ? create.error?.message : undefined) ?? imageProblem;
  return (
    <>
      <NewScroll testID="new-session-sheet">
        <Greeting>What should we work on?</Greeting>
        {recents.length > 0 ? (
          <>
            <Text variant="sectionLabel" tone="muted" accessibilityRole="header" style={styles.recentLabel}>Recent Sessions</Text>
            {recents.map(session => <RecentRow key={session.id} session={session} picture={profilePicture(pictures, session.agentProfile?.ref)} disabled={busy} onPress={() => onOpenRecent(session.id)} />)}
          </>
        ) : sessions.isPending ? (
          <View accessible accessibilityLabel="Reading recent Sessions" style={styles.bones}><Skeleton height={44} /><Skeleton height={44} /><Skeleton height={44} /></View>
        ) : null}
      </NewScroll>
      <Dock picks={(
        <>
          <PickChip testID="new-session-to" label="Start with" name={to?.label ?? 'Pick an agent'} disabled={busy} onPress={() => setSheet('to')}
            leading={<ProfileAvatar profileRef={to?.profileRef} agent={to?.agent} title={to?.profileRef ? to.label : undefined} picture={profilePicture(pictures, to?.profileRef)} size={24} />} />
          <MachineChip machine={machine} disabled={busy} onPress={onPickMachine} />
        </>
      )}>
        {problem ? <NewNote danger message={problem} /> : null}
        {blocked ? <NewNote message={blocked} /> : null}
        <NewComposer
          text={draft.text} onText={text => patch({ text })}
          images={draft.images} onRemoveImage={key => setDraft(current => ({ ...current, images: current.images.filter(image => image.key !== key) }))}
          readingImages={draft.readingImages}
          onAttach={() => void addImages(pickChatImages)}
          onReceive={content => (content.files.length ? void addImages(() => chatImagesFrom(content.files, uri => new File(uri).base64())) : setImageProblem(content.error))}
          pinned={pinned} onPinned={next => patch({ pinned: next })}
          model={profileModel ? modelDisplayName(profileModel) : undefined}
          onModel={() => showToast({ message: `${agentLabel(to?.agent ?? '')} starts with ${modelDisplayName(profileModel ?? '')}. Change it in the Session’s chat once it opens.` })}
          busy={busy} blocked={!!blocked || !to} onSubmit={submit} />
      </Dock>
      <PickerSheet testID="new-session-to-sheet" title="Start with" visible={sheet === 'to'} onClose={() => setSheet(null)}
        options={choices.map(choice => ({
          key: choice.key, title: choice.label, detail: choice.disabledReason ?? choice.detail, disabled: !!choice.disabledReason, group: GROUPS[choice.group],
          leading: <ProfileAvatar profileRef={choice.profileRef} agent={choice.agent} title={choice.profileRef ? choice.label : undefined} picture={profilePicture(pictures, choice.profileRef)} size={36} />,
        }))}
        selected={to?.key}
        // A launch command belongs to the agent it was picked for.
        onPick={toKey => patch(toKey === to?.key ? { toKey } : { toKey, launch: null })}
        search={{ placeholder: choices.some(choice => choice.profileRef) ? 'Search agents and profiles' : 'Search agents', match: (option, query) => filterSessionChoices(choices, query).some(choice => choice.key === option.key) }}
        empty={`${machine.name} has no agent that can run a Session.`}
        footer={profilesNote ?? undefined} />
    </>
  );
}

const GROUPS = { agents: 'Agents', profiles: 'Profiles', other: 'Other agents' } as const;

function RecentRow({ session, picture, disabled, onPress }: { session: OrchestrationSessionRecord; picture?: string; disabled: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  const [now] = useState(Date.now);
  const ref = session.agentProfile?.ref;
  const who = ref && !plainProfileAgent(ref) ? profileDisplayName(ref) : agentLabel(session.agent);
  const detail = session.report?.summary || session.goal || who;
  const time = rowTime(Date.parse(session.updatedAt), now);
  return (
    <Focusable enabled={!disabled} onActivate={onPress}>
      <Pressable testID={`new-recent-${session.id}`} accessibilityRole="button" accessibilityLabel={`${session.name}, ${detail}, ${time}`} disabled={disabled} onPress={onPress}
        android_ripple={{ color: colors.surfacePressed }} style={({ pressed }) => [styles.recent, { backgroundColor: pressed ? colors.surfacePressed : 'transparent' }]}>
        <ProfileAvatar profileRef={ref} agent={session.agent} picture={picture} size={40} />
        <View style={styles.recentBody}>
          <View style={styles.recentTop}>
            <Text variant="headline" numberOfLines={1} style={styles.fill}>{session.name}</Text>
            <Text variant="rowDetail" tone="muted">{time}</Text>
          </View>
          <Text variant="subhead" tone="secondary" numberOfLines={1}>{detail}</Text>
        </View>
      </Pressable>
    </Focusable>
  );
}

/** Long text on a page of its own. Save keeps it for this Session; Back leaves it as it was. */
function BehaviorPage({ initial, onBack, onSave }: { initial: string; onBack: () => void; onSave: (behavior: string) => void }) {
  const [behavior, setBehavior] = useState(initial);
  return (
    <OptionsPage testID="new-session-behavior-page" title="Session behavior" onBack={onBack} action={{ title: 'Save', onPress: () => onSave(behavior) }}>
      <FieldCard testID="new-session-behavior-text" label="Instructions for this Session" value={behavior} onChangeText={setBehavior} multiline scrollEnabled={false} style={styles.behavior}
        hint="These instructions guide the agent when you send a message. The Session waits for you before starting work. Pane’s own are shown here; left unedited, the Session uses the ones saved on its computer." />
    </OptionsPage>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  gap: { paddingTop: 16 },
  goal: { minHeight: 76 },
  behavior: { minHeight: 320 },
  sheetField: { paddingHorizontal: 16 },
  bones: { gap: 12, paddingTop: 48 },
  recentLabel: { paddingTop: 24, paddingBottom: 4, paddingHorizontal: 4 },
  recent: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingHorizontal: 4, paddingVertical: 8, borderRadius: 12 },
  recentBody: { flex: 1, minWidth: 0 },
  recentTop: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
});
