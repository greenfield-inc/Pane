import { useMutation, useQueryClient } from '@tanstack/react-query';
import { File } from 'expo-file-system';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';

import { agentLabel } from '@shared/agents';
import { plainProfileAgent, profileDisplayName } from '@shared/agentProfiles';
import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { AgentFarmProfileList } from '@shared/types/agentFarmProfiles';
import { opensInChat } from '@shared/newSession/firstMessageDelivery';
import { createBlockedReason, recentSessions, sessionCreateInput } from '@shared/newSession/newSession';
import { filterSessionChoices } from '@shared/newSession/sessionChoices';
import { nextOrchestrationSessionName, type OrchestrationSessionListResult, type OrchestrationSessionSummary, type SessionRuntimes } from '@shared/types/orchestrationSession';
import type { RemotePaneConnectionProfile, RemotePwaAffordances } from '@shared/types/remoteDaemon';
import { DEFAULT_SESSION_PROFILE } from '@shared/types/sessionProfile';

import { CREATE_ON_MACHINE, CREATE_TIMEOUT_MS, useMachineCommand, useMachineQuery, useRepeatableCommand } from '@/daemon/machines';
import { useTheme } from '@/theme';
import { ListSection, Skeleton, Text } from '@/ui';
import { showToast } from '@/ui/toast';

import type { ChatDraftImage } from '../chatTab/chatComposer';
import { addToChatDraft } from '../chatTab/chatDraftAdditions';
import { ChatTabSettings } from '../chatTab/ChatTabSettings';
import { noteFirstMessage } from '../chatTab/firstMessage';
import { pickChatImages } from '../chatTab/pickChatImages';
import { Focusable } from '../controller/Focusable';
import { isDemoProfile } from '../demo/demoHost';
import { rowTime } from '../home/homeSessions';
import { useMachinePrefs } from '../machines/machinePrefs';
import type { Machine } from '../machines/machines';
import { Notice } from '../panes/PaneKit';
import { ComposerSheet } from '../composer/ComposerSheet';
import { discardReceived } from '../receive/discard';
import { chatAttachmentsFrom } from '../receive/received';
import { pickFiles, toPickedFile, type PickedFile } from '../upload/pickFiles';
import { sessionsUnavailable } from '../sessions/hooks';
import { sessionViewArgs } from '../sessions/sessionAhead';
import { withAttempt } from './attempt';
import { createSession, sessionRequests } from './createSession';
import { NewComposer } from './NewComposer';
import { modelChoice, variantLabel, type ModelChoice } from './modelChoice';
import { createOnce, savedBehavior, shownProblem, useNewDrafts, type NewPage, type SessionDraft } from './newDrafts';
import { blockAlert, type MachineBlock } from './newMachine';
import { BlockedNote, FieldCard, Greeting, MachineChip, NewLayout, NewNote, OptionsPage, PickChip, PickRow, SwitchRow, useLargeText } from './NewParts';
import { PickerSheet } from './PickerSheet';
import { ProfileAvatar } from './ProfileAvatar';
import { PICTURES_READ, picturesMayCome, profilePicture, type ProfilePictures } from './profilePictures';
import { ALL_AGENTS, machineRead, sessionOptions, startsPinned } from './sessionOptions';

export interface NewSessionProps {
  /** This New's own key in `useNewDrafts`. */
  newKey: string;
  machine: Machine & { profile: RemotePaneConnectionProfile };
  /** Why nothing can be created on the machine now. */
  block: MachineBlock | undefined;
  /** Connects to the machine the phone is on again. */
  onRetry: () => void;
  /** A create runs, from here or from the New before this one. */
  busy: boolean;
  /** A dictation runs: who, where and the pages hold until its words are in. */
  dictating: boolean;
  onDictating: (dictating: boolean) => void;
  /** New is closing and waits for the dictation's words. */
  finishing: boolean;
  /** They are in, or the dictation left a message to read. */
  onFinished: (message: boolean) => void;
  page: NewPage;
  setPage: (page: NewPage) => void;
  onPickMachine: () => void;
  onCreated: (sessionId: string) => void;
  onFailed: (message: string) => void;
  onOpenRecent: (sessionId: string) => void;
  /** The Session Group it starts in. */
  groupId?: string;
  /** The unfolded Duo on its side: the same screen, with room for Recent Sessions in two columns. */
  duo?: boolean;
}

/** New's Session side: the message is the main thing, who and where sit above it, and the rest is behind Options. */
export function NewSession({ newKey, machine, block, onRetry, busy, dictating, onDictating, finishing, onFinished, page, setPage, onPickMachine, onCreated, onFailed, onOpenRecent, groupId, duo = false }: NewSessionProps) {
  const queryClient = useQueryClient();
  const send = useMachineCommand();
  const { profile } = machine;
  const repeatable = useRepeatableCommand(profile);
  const { newTo, setNewTo, newChoices, setNewModel, setNewVariant } = useMachinePrefs();
  const drafts = useNewDrafts();
  const { session: draft, patchSession: patch, reading, countReading, sendAsked, sendTaken, dictated, began, sent } = drafts;
  const [sheet, setSheet] = useState<'to' | 'launch' | 'runtime' | 'model' | null>(null);
  const [attachProblem, setAttachProblem] = useState<string>();
  /** How far the files of a Session just made have got, and what stops waiting for them. */
  const [copying, setCopying] = useState<string>();
  const leaveFiles = useRef<AbortController>(null);
  const takesFiles = !isDemoProfile(profile);

  const sessions = useMachineQuery<OrchestrationSessionListResult<OrchestrationSessionSummary>>(profile, 'orchestration-sessions:list', [], { retry: false });
  const affordances = useMachineQuery<RemotePwaAffordances>(profile, 'remote:pwa-affordances', [], { staleTime: 5 * 60_000 });
  const profiles = useMachineQuery<AgentFarmProfileList>(profile, 'chat-tab:profiles', [], { retry: false, staleTime: 60_000 });
  // Pictures and pins only add to what shows: a computer too old to have them leaves initials, its own order and Start pinned off.
  const pictures = useMachineQuery<ProfilePictures>(profile, 'profiles:photos', [], {
    ...PICTURES_READ,
    refetchOnWindowFocus: ({ state }) => picturesMayCome(state.error), refetchOnReconnect: ({ state }) => picturesMayCome(state.error),
    enabled: !!profiles.data?.profiles.length,
  }).data;
  const pinned = startsPinned(draft.pinned, affordances.data);
  const runtimes = useMachineQuery<SessionRuntimes>(profile, 'orchestration-sessions:runtimes', [], { retry: false, staleTime: 60_000 });

  const distributions = runtimes.data?.distributions ?? [];
  const wslDistribution = draft.wsl?.machineKey === machine.key && distributions.includes(draft.wsl.distribution) ? draft.wsl.distribution : '';
  const savedCommands = affordances.data?.customCommands;
  // A command saved on another computer stays there; one typed here goes along.
  const launchCommand = draft.launch && (!draft.launch.saved || !savedCommands || savedCommands.some(saved => saved.command === draft.launch?.command)) ? draft.launch.command : null;
  const hasText = draft.text.trim().length > 0;
  const hasImages = draft.images.length > 0;
  const hasFiles = draft.files.length > 0;
  const { choices, to, profilesNote, profilesFailed, launch, target } = sessionOptions({
    machine: { name: machine.name, agents: affordances.data?.sessionAgents ?? ALL_AGENTS, profiles: machineRead(profiles), runtimes: machineRead(runtimes), pins: affordances.data?.pinnedProfiles },
    toKey: draft.toKey ?? newTo, wslDistribution, launchCommand, hasMessage: hasText || hasImages || hasFiles,
  });
  const blocked = createBlockedReason({ machineUnavailable: block?.message, readingImages: reading > 0, hasImages, hasFiles, hasText, to, launch, target });
  const defaultName = nextOrchestrationSessionName(sessions.data?.sessions ?? []);
  const model: ModelChoice = to
    ? modelChoice({ to, profiles: profiles.data?.profiles ?? [], runtimes: machineRead(runtimes), inChat: opensInChat(target), machineName: machine.name, remembered: newChoices })
    : { kind: 'none', input: {} };

  const create = useMutation({
    mutationKey: CREATE_ON_MACHINE,
    mutationFn: async ({ draft: made }: { draft: SessionDraft; machineKey: string }) => {
      const { text } = made;
      if (!to) throw new Error(`${machine.name} has no agent that can run a Session. Install one there, then try again.`);
      const leave = new AbortController();
      leaveFiles.current = leave;
      const result = await withAttempt(made, machine.key, attempt => {
        const { upload, ...requests } = sessionRequests({ command: send, ...repeatable, profile, name: machine.name, attempt, before: sessions.data?.sessions.map(session => session.id), timeoutMs: CREATE_TIMEOUT_MS, onCopying: setCopying, leave: leave.signal });
        return createSession({
          input: { ...sessionCreateInput({ to, startPinned: pinned, goal: made.goal, launch, profile: made.behavior, wslDistribution: wslDistribution || undefined }), ...model.input, ...(groupId && { groupId }) },
          name: made.name, defaultName, text, images: made.images, files: made.files, keepDraft: addToChatDraft, ...requests,
          upload: async (paneId, file) => {
            const path = await upload(paneId, file);
            discardReceived(file.uri);
            return path;
          },
          // Every file is there by now: nothing is left to stop waiting for.
          send: (panelId, request) => { setCopying(undefined); return requests.send(panelId, request); },
        });
      });
      // Until the chat has it, the new Session shows the message instead of an empty conversation.
      if (text.trim() && !result.notSent && result.view.panel.type === 'chat') noteFirstMessage(result.view.panel.id, text.trim());
      return { ...result, toKey: to.key };
    },
    onSuccess: ({ view, notSent, toKey }, { draft: made }) => {
      // The Session opens without another fetch on the machine the phone is on.
      if (machine.current) queryClient.setQueryData([profile.id, 'orchestration-sessions:get', ...sessionViewArgs(view.session.id)], view);
      setNewTo(toKey);
      sent(made);
      if (notSent) Alert.alert('First message not sent', notSent);
      onCreated(view.session.id);
    },
    onError: (error, { draft: made, machineKey }) => {
      drafts.failed({ machineKey, draft: made, message: error.message, unconfirmed: error instanceof RemoteUnconfirmedResultError });
      onFailed(error.message);
    },
    // Created, refused or unconfirmed: read that machine again, so its lists show whether the Session exists.
    // Not waited for: on a dropped connection the read can take minutes, and the failure shows first.
    onSettled: () => {
      setCopying(undefined);
      void queryClient.invalidateQueries({ queryKey: [profile.id] });
    },
  });
  const submit = () => {
    if (busy || blocked || !to) return;
    setAttachProblem(undefined);
    createOnce(() => {
      began();
      return create.mutateAsync({ draft, machineKey: machine.key });
    });
  };
  // A dictation that sends itself: its words are in the draft drawn here, with the launch they call for.
  const sendDictated = useEffectEvent(() => {
    sendTaken();
    submit();
  });
  useEffect(() => {
    if (sendAsked === newKey) sendDictated();
  }, [sendAsked, newKey]);

  const attach = async (read: () => Promise<{ images: ChatDraftImage[]; files?: PickedFile[]; problem?: string }>) => {
    countReading(1);
    setAttachProblem(undefined);
    try {
      const { images, files = [], problem } = await read();
      // Nothing picked leaves the same draft: a create still waiting for its answer keeps its request id.
      if (images.length || files.length) patch(current => ({ images: [...current.images, ...images], files: [...current.files, ...files] }));
      setAttachProblem(problem);
    } catch (error) {
      setAttachProblem(`${error instanceof Error ? error.message : 'The files couldn’t be read.'} Nothing was attached.`);
    } finally {
      countReading(-1);
    }
  };
  /** A Session's chat takes images inside the message; the rest is copied to its computer. */
  const sorted = (picked: readonly PickedFile[]) => chatAttachmentsFrom(picked, { images: true, files: takesFiles }, uri => new File(uri).base64());

  if (sessionsUnavailable(sessions.error)) {
    return (
      <NewLayout picks={<MachineChip machine={machine} disabled={false} onPress={onPickMachine} />}>
        <Greeting>What should we work on?</Greeting>
        <Notice testID="new-session-unavailable" message={`${machine.name} runs an older Pane without Sessions. Update Pane there, or start a Pane instead.`} />
      </NewLayout>
    );
  }

  if (page === 'behavior') {
    return <BehaviorPage initial={draft.behavior ?? DEFAULT_SESSION_PROFILE} onBack={() => setPage('options')} onSave={behavior => { patch({ behavior: savedBehavior(behavior) }); setPage('options'); }} />;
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
          {/* A profile brings its own launch: nothing to pick, so no arrow. */}
          <PickRow testID="new-session-launch" title="Launch command" value={to?.profileRef ? 'From the profile' : launchCommand === null ? 'Agent default' : savedName ?? launchCommand} onPress={to?.profileRef ? undefined : () => setSheet('launch')} />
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
                onChangeText={command => patch({ launch: command ? { command, saved: false } : null })} placeholder="claude --model sonnet" code="command" returnKeyType="done"
                onSubmitEditing={() => setSheet(null)} hint={`Runs on ${machine.name}. Pane resumes chat Sessions by itself.`} />
            </View>
          )} />
      </OptionsPage>
    );
  }

  const recents = recentSessions(sessions.data?.sessions ?? [], duo ? 4 : undefined);
  const problem = shownProblem(drafts, machine.key) ?? attachProblem;
  const holding = busy || dictating;
  const picks = (
    <>
      <MachineChip machine={machine} disabled={holding} onPress={onPickMachine} />
      <PickChip testID="new-session-to" label="Start with" name={to?.label ?? 'Pick an agent'} disabled={holding} onPress={() => setSheet('to')}
        leading={<ProfileAvatar profileRef={to?.profileRef} agent={to?.agent} title={to?.profileRef ? to.label : undefined} picture={profilePicture(pictures, to?.profileRef)} size={24} />} />
    </>
  );
  return (
    <>
      <NewLayout testID="new-session-sheet" held={dictating} alert={problem ?? blockAlert(machine, block)} picks={picks} notes={[
        problem ? <NewNote key="problem" danger message={problem} /> : null,
        copying ? <NewNote key="copying" info testID="new-copying" message={copying} action={{ title: 'Open Session', onPress: () => leaveFiles.current?.abort() }} /> : null,
        profilesFailed && !block ? <NewNote key="profiles" info testID="new-profiles-failed" message={profilesFailed} action={{ title: 'Try again', onPress: () => void profiles.refetch() }} /> : null,
        block ? <BlockedNote key="blocked" block={block} onRetry={onRetry} /> : blocked ? <NewNote key="waiting" message={blocked} /> : null,
      ]} action={(
        <NewComposer
          text={draft.text} onText={text => patch({ text })} onDictating={onDictating} finishing={finishing} onFinished={onFinished}
          onDictated={(insert, send) => dictated(newKey, insert, send)}
          images={draft.images} onRemoveImage={key => patch(current => ({ images: current.images.filter(image => image.key !== key) }))}
          files={draft.files} onRemoveFile={file => { discardReceived(file.uri); patch(current => ({ files: current.files.filter(kept => kept !== file) })); }}
          readingImages={reading > 0} takesFiles={takesFiles}
          onAttach={source => void attach(takesFiles ? async () => sorted(await pickFiles(source)) : pickChatImages)}
          onReceive={({ files, error }) => (files.length ? void attach(async () => {
            const received = await sorted(files.map(file => toPickedFile(file.uri, file.name, file.mimeType)));
            return { ...received, problem: received.problem ?? error };
          }) : setAttachProblem(error))}
          pinned={pinned} onPinned={next => patch({ pinned: next })}
          model={model.kind === 'none' ? undefined : model.label}
          opensModel={model.kind === 'variants' || (model.kind === 'agent' && !!model.controls)}
          onModel={model.kind === 'fixed' || model.kind === 'none' || holding ? undefined
            : model.kind === 'agent' && model.note ? () => showToast({ message: model.note ?? '' }) : () => setSheet('model')}
          busy={busy} blocked={!!blocked || !to} onSubmit={submit} />
      )}>
        <Greeting>What should we work on?</Greeting>
        {recents.length > 0 ? (
          <>
            <Text variant="sectionLabel" tone="muted" accessibilityRole="header" style={styles.recentLabel}>Recent Sessions</Text>
            <View style={duo ? styles.recentGrid : null}>
              {recents.map(session => (
                <View key={session.id} style={duo ? styles.recentCell : null}>
                  <RecentRow session={session} picture={profilePicture(pictures, session.agentProfile?.ref)} disabled={holding} onPress={() => onOpenRecent(session.id)} />
                </View>
              ))}
            </View>
          </>
        ) : sessions.isPending ? (
          <View accessible accessibilityLabel="Reading recent Sessions" style={styles.bones}><Skeleton height={44} /><Skeleton height={44} /><Skeleton height={44} /></View>
        ) : null}
      </NewLayout>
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
        footer={profilesNote ?? profilesFailed ?? undefined} />
      {model.kind === 'variants' && to?.profileRef ? (
        <PickerSheet testID="new-session-variant-sheet" title={to.label} visible={sheet === 'model'} onClose={() => setSheet(null)}
          options={model.variants.map(variant => ({ key: variant.name, title: variantLabel(variant), detail: variant.name, group: 'Variant' }))}
          selected={model.selected} onPick={variant => setNewVariant(to.profileRef ?? '', variant)}
          footer="Each variant sets the agent and model this profile runs." />
      ) : null}
      {model.kind === 'agent' && model.controls && to ? (
        <ComposerSheet visible={sheet === 'model'} onClose={() => setSheet(null)} testID="new-session-model-sheet">
          <Text variant="headline" accessibilityRole="header" style={styles.sheetTitle}>{`${to.label} settings`}</Text>
          <ChatTabSettings arranged={model.controls} disabled={false}
            configure={(id, value) => setNewModel(to.agent, id === model.controls?.model?.id ? { model: value } : { effort: value })} />
          <Text testID="new-session-model-note" variant="footnote" tone="muted" style={styles.sheetNote}>You can change these in the Session’s chat later.</Text>
        </ComposerSheet>
      ) : null}
    </>
  );
}

const GROUPS = { agents: 'Agents', profiles: 'Profiles', other: 'Other agents' } as const;

function RecentRow({ session, picture, disabled, onPress }: { session: OrchestrationSessionSummary; picture?: string; disabled: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  const large = useLargeText();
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
          <View style={large ? null : styles.recentTop}>
            <Text variant="headline" numberOfLines={large ? 0 : 1} style={large ? null : styles.fill}>{session.name}</Text>
            <Text variant="rowDetail" tone="muted">{time}</Text>
          </View>
          <Text variant="subhead" tone="secondary" numberOfLines={large ? 2 : 1}>{detail}</Text>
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
  sheetTitle: { textAlign: 'center', paddingHorizontal: 16, paddingBottom: 10 },
  sheetNote: { paddingHorizontal: 20, paddingVertical: 10 },
  bones: { gap: 12, paddingTop: 48 },
  recentLabel: { paddingTop: 24, paddingBottom: 4, paddingHorizontal: 4 },
  recent: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingHorizontal: 4, paddingVertical: 8, borderRadius: 12 },
  recentBody: { flex: 1, minWidth: 0 },
  recentGrid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12 },
  recentCell: { width: '48%', flexGrow: 1 },
  recentTop: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
});
