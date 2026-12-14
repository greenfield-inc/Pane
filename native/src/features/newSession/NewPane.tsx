import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { Alert, StyleSheet, TextInput, View } from 'react-native';

import { DEFAULT_AGENT_ID } from '@shared/agents';
import { AGENT_LAUNCH_PRESETS, type AgentLaunchPresetId } from '@shared/constants/agentLaunchPresets';
import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { CREATE_ON_MACHINE, CREATE_TIMEOUT_MS, useMachineCommand, useMachineQuery } from '@/daemon/machines';
import { useTheme } from '@/theme';
import { Button, Icon, ListSection, Skeleton, Text } from '@/ui';

import type { Machine } from '../machines/machines';
import { buildCreatePaneRequest, createPane, defaultBaseBranch, filterBranches, folderNote, keepShown, paneTarget, shownProject, suggestPaneName, type BranchInfo, type CreatePaneRequest } from '../panes/createPane';
import { Notice } from '../panes/PaneKit';
import type { ProjectWithPanes } from '../panes/paneList';
import { withAttempt } from './attempt';
import { createOnce, useNewDrafts } from './newDrafts';
import { blockAlert, type MachineBlock } from './newMachine';
import { BlockedNote, Greeting, MachineChip, NewLayout, NewNote, OptionsPage, PickRow, SwitchRow, useLargeText } from './NewParts';
import { PickerSheet } from './PickerSheet';
import { ProfileAvatar } from './ProfileAvatar';

const PROJECTS = 'sessions:get-all-with-projects';
const MAX_PANES = 5;

/** What the person has picked for a Pane. A branch belongs to one machine's repository; the rest goes along to another. */
export interface PaneDraft {
  branch?: { machineKey: string; projectId: number; name: string };
  /** As typed. Empty uses the suggestion, which follows the branch. */
  name: string;
  agent: AgentLaunchPresetId;
  pinned: boolean;
  worktree: boolean;
  count: number;
  /** Adds the Pane to the Session that New was opened from. */
  join: boolean;
}

export const newPaneDraft = (): PaneDraft => ({ name: '', agent: DEFAULT_AGENT_ID, pinned: false, worktree: true, count: 1, join: true });

export interface NewPaneProps {
  machine: Machine & { profile: RemotePaneConnectionProfile };
  draft: PaneDraft;
  setDraft: Dispatch<SetStateAction<PaneDraft>>;
  /** The repository shown on each computer. Not part of the draft: looking at another computer isn't an edit. */
  shown: Readonly<Record<string, number>>;
  setShown: Dispatch<SetStateAction<Readonly<Record<string, number>>>>;
  /** Why nothing can be created on the machine now. */
  block: MachineBlock | undefined;
  /** Connects to the machine the phone is on again. */
  onRetry: () => void;
  /** A create runs, from here or from the New before this one. */
  busy: boolean;
  /** The Session New was opened from, on this machine. */
  session?: { id: string; name: string };
  options: boolean;
  onCloseOptions: () => void;
  onPickMachine: () => void;
  onCreated: (paneId: string) => void;
  onFailed: (message: string) => void;
}

/** New's Pane side: a repository, a branch, an agent and a name, with the rest behind Options. */
export function NewPane({ machine, block, onRetry, draft, setDraft, shown, setShown, busy, session, options, onCloseOptions, onPickMachine, onCreated, onFailed }: NewPaneProps) {
  const theme = useTheme();
  const large = useLargeText();
  const { colors } = theme;
  const queryClient = useQueryClient();
  const send = useMachineCommand();
  const setMayLeave = useNewDrafts(state => state.setMayLeave);
  const [sheet, setSheet] = useState<'repo' | 'branch' | 'agent' | null>(null);
  const { profile } = machine;
  const patch = (change: Partial<PaneDraft>) => setDraft(current => ({ ...current, ...change }));

  const projects = useMachineQuery<ProjectWithPanes[]>(profile, PROJECTS);
  const projectList = projects.data ?? [];
  const project = shownProject(projectList, shown[machine.key]);
  const shownId = project?.id;
  // Once shown, the repository stays: another one opened on the computer must not move the Pane there.
  useEffect(() => {
    if (shownId !== undefined) setShown(current => keepShown(current, machine.key, shownId));
  }, [machine.key, shownId, setShown]);
  const branches = useMachineQuery<BranchInfo[]>(profile, 'projects:list-branches', [String(project?.id)], { enabled: project !== undefined });
  const branchList = branches.data ?? [];
  const picked = draft.branch?.machineKey === machine.key && draft.branch.projectId === project?.id ? draft.branch.name : undefined;
  const baseBranch = picked ?? defaultBaseBranch(branchList);
  const existingNames = (project?.sessions ?? []).map(pane => pane.name);
  const suggested = baseBranch ? suggestPaneName(baseBranch, existingNames, branchList) : '';
  const name = draft.name.trim() || suggested;
  const joining = session !== undefined && draft.join;
  const agent = AGENT_LAUNCH_PRESETS.find(preset => preset.id === draft.agent);

  const create = useMutation({
    mutationKey: CREATE_ON_MACHINE,
    mutationFn: ({ made }: { made: CreatePaneRequest; draft: PaneDraft; machineKey: string }) => withAttempt(draft, paneTarget(machine.key, project?.id, baseBranch), attempt => (
      createPane({ made, command: send, profile, name: machine.name, attempt, timeoutMs: CREATE_TIMEOUT_MS, onTaken: () => setMayLeave(true) })
    )),
    onSuccess: ({ paneId, problem }) => {
      if (problem) Alert.alert(problem.title, problem.message);
      onCreated(paneId);
    },
    onError: error => onFailed(error.message),
    // Created, refused or unconfirmed: read that machine again, so its lists show whether the Pane exists.
    onSettled: () => {
      setMayLeave(false);
      void queryClient.invalidateQueries({ queryKey: [profile.id] });
    },
  });
  const request = buildCreatePaneRequest({
    projectId: project?.id, name, baseBranch, agent: draft.agent, pinned: draft.pinned, count: draft.count, worktree: draft.worktree, sessionId: joining ? session.id : undefined, existingNames,
  });
  const ready = !block && !busy && !branches.isPending && baseBranch !== undefined;
  const submit = () => {
    if (ready && !('error' in request)) createOnce(() => create.mutateAsync({ made: request, draft, machineKey: machine.key }));
  };

  if (options) {
    return (
      <OptionsPage testID="new-pane-options" title="Pane options" onBack={onCloseOptions}>
        <View style={styles.gap}>
          <ListSection footer={joining ? `A Pane added to ${session.name} is listed under it, so it can’t start pinned.` : undefined}>
            {joining ? null : <SwitchRow testID="new-pane-pinned" title="Start pinned" detail="Show this Pane in the pinned section immediately." value={draft.pinned} onChange={pinned => patch({ pinned })} />}
            <SwitchRow testID="new-pane-worktree" title="Use worktree" detail="Run in an isolated git worktree. Turn off to run directly in the project folder, which switches to the base branch." value={draft.worktree} onChange={worktree => patch({ worktree, count: worktree ? draft.count : 1 })} />
            {draft.worktree ? (
              <View style={[styles.count, large && styles.countLarge]} accessible accessibilityRole="adjustable" accessibilityLabel="Panes" accessibilityValue={{ text: String(draft.count) }}
                accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
                onAccessibilityAction={event => patch({ count: stepped(draft.count, event.nativeEvent.actionName === 'increment' ? 1 : -1) })}>
                <Text variant="rowTitle" style={large ? styles.ownLine : styles.fill}>Panes</Text>
                <Button testID="new-pane-fewer" variant="secondary" title="−" accessibilityLabel="One fewer" disabled={draft.count <= 1} onPress={() => patch({ count: stepped(draft.count, -1) })} />
                <Text testID="new-pane-count" variant="headline" style={styles.number}>{draft.count}</Text>
                <Button testID="new-pane-more" variant="secondary" title="+" accessibilityLabel="One more" disabled={draft.count >= MAX_PANES} onPress={() => patch({ count: stepped(draft.count, 1) })} />
              </View>
            ) : null}
          </ListSection>
        </View>
      </OptionsPage>
    );
  }

  const form = projects.isError ? (
    <Notice testID="new-pane-error" danger message={projects.error.message} action={{ title: 'Try again', onPress: () => void projects.refetch() }} />
  ) : projects.isPending ? (
    <View testID="new-pane-loading" accessible accessibilityLabel={`Reading ${machine.name}'s repositories`} style={styles.bones}><Skeleton height={58} /><Skeleton height={58} /><Skeleton height={58} /><Skeleton height={58} /></View>
  ) : projectList.length === 0 ? (
    <Notice testID="new-pane-no-repos" message={`${machine.name} has no repositories yet. Add one in Pane on ${machine.name}, then come back.`} />
  ) : (
    <>
      <ListSection footer={branches.isError ? undefined : 'Remote branches will track their remote for git pull and push.'}>
        <PickRow testID="new-pane-repo" title="Repository" value={project?.name ?? ''} disabled={busy} onPress={() => setSheet('repo')} leading={<Icon ios="folder" android="folder" size={18} />} />
        <PickRow testID="new-pane-branch" title="Base branch" value={baseBranch ?? (branches.isPending ? 'Reading…' : 'None')} disabled={busy || branchList.length === 0} onPress={() => setSheet('branch')} leading={<Icon ios="arrow.triangle.branch" android="call_split" size={18} />} />
        <PickRow testID="new-pane-agent" title="Agent" value={agent?.title ?? ''} disabled={busy} onPress={() => setSheet('agent')} leading={<Icon ios="sparkles" android="auto_awesome" size={18} />} />
        <View style={[styles.nameRow, large && styles.nameRowLarge]}>
          <Text variant="rowTitle">Name</Text>
          <TextInput testID="new-pane-name" accessibilityLabel="Pane name" value={draft.name} editable={!busy} placeholder={suggested || 'pane-name'} placeholderTextColor={colors.textMuted} selectionColor={colors.accent}
            autoCapitalize="none" autoCorrect={false} returnKeyType="done" onChangeText={next => patch({ name: next })} onSubmitEditing={submit}
            style={[theme.typography.rowTitle, large ? styles.nameInputLarge : styles.nameInput, { lineHeight: undefined, color: colors.text }]} />
        </View>
      </ListSection>
      {branches.isError ? <Text testID="new-pane-branch-error" variant="footnote" tone="danger" style={styles.error}>{branches.error.message}</Text> : null}
      {session ? (
        <View style={styles.gap}>
          <ListSection><SwitchRow testID="new-pane-join" title={`Add to ${session.name}`} detail="List this Pane under the Session." value={draft.join} onChange={join => patch({ join })} /></ListSection>
        </View>
      ) : null}
    </>
  );

  // A failure belongs to the computer and the picks it happened with; one that may have gone through stays in view.
  const problem = create.error && create.variables?.machineKey === machine.key && (create.variables.draft === draft || create.error instanceof RemoteUnconfirmedResultError) ? create.error.message : undefined;
  return (
    <>
      <NewLayout testID="new-pane-sheet" alert={problem ?? blockAlert(machine, block)} picks={<MachineChip machine={machine} disabled={busy} onPress={onPickMachine} />} notes={[
        project && baseBranch && !draft.worktree ? <NewNote key="folder" info testID="new-pane-folder-note" message={folderNote(project.name, baseBranch, branchList)} /> : null,
        problem ? <NewNote key="error" danger message={problem} /> : null,
        block ? <BlockedNote key="blocked" block={block} onRetry={onRetry} /> : 'error' in request && project && baseBranch ? <NewNote key="request" message={request.error} /> : null,
      ]} action={
        <Button testID="new-pane-create" pill title={busy ? 'Creating…' : draft.count > 1 ? `Create ${draft.count} Panes` : 'Create Pane'} loading={busy} disabled={!ready || 'error' in request} onPress={submit} />
      }>
        <Greeting>Start a new Pane</Greeting>
        <View style={styles.gap}>{form}</View>
      </NewLayout>
      <PickerSheet testID="new-pane-repo-sheet" title="Repository" visible={sheet === 'repo'} onClose={() => setSheet(null)} selected={String(project?.id)}
        options={projectList.map(candidate => ({ key: String(candidate.id), title: candidate.name }))}
        search={{ placeholder: 'Search repositories', match: (option, query) => option.title.toLowerCase().includes(query) }}
        onPick={id => setShown(current => keepShown(current, machine.key, Number(id)))} />
      <PickerSheet testID="new-pane-branch-sheet" title="Base branch" visible={sheet === 'branch'} onClose={() => setSheet(null)} selected={baseBranch}
        options={filterBranches(branchList, '').map(branch => ({ key: branch.name, title: branch.name, group: branch.isRemote ? 'Remote branches' : 'Local branches', detail: branch.isCurrent ? 'Current' : branch.hasWorktree ? 'Has a worktree' : undefined }))}
        search={{ placeholder: 'Search branches', match: (option, query) => option.title.toLowerCase().includes(query) }}
        onPick={branch => { if (project) patch({ branch: { machineKey: machine.key, projectId: project.id, name: branch } }); }} />
      <PickerSheet testID="new-pane-agent-sheet" title="Agent" visible={sheet === 'agent'} onClose={() => setSheet(null)} selected={draft.agent}
        options={AGENT_LAUNCH_PRESETS.map(preset => ({ key: preset.id, title: preset.title, detail: preset.command, leading: <ProfileAvatar agent={preset.id} size={36} /> }))}
        onPick={id => patch({ agent: AGENT_LAUNCH_PRESETS.find(preset => preset.id === id)?.id ?? draft.agent })} />
    </>
  );
}

const stepped = (count: number, by: number) => Math.min(MAX_PANES, Math.max(1, count + by));

const styles = StyleSheet.create({
  fill: { flex: 1 },
  gap: { paddingTop: 16 },
  bones: { gap: 8 },
  error: { paddingHorizontal: 4, paddingTop: 6 },
  nameRow: { minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16 },
  nameInput: { flex: 1, minHeight: 44, paddingVertical: 8, textAlign: 'right' },
  count: { minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 8 },
  ownLine: { width: '100%' },
  countLarge: { flexWrap: 'wrap' },
  nameRowLarge: { flexDirection: 'column', alignItems: 'stretch', gap: 0, paddingVertical: 8 },
  nameInputLarge: { minHeight: 44, paddingVertical: 8 },
  number: { minWidth: 24, textAlign: 'center', fontVariant: ['tabular-nums'] },
});
