import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import type { NotifyItem, NotifyRemoteCommand, NotifySharedState } from '@shared/types/notify';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { invokeChannel, useDaemon, useDaemonEvent, useInvokeMutation, useInvokeQuery } from '@/daemon';
import { sendToMachine, useMachineCommand } from '@/daemon/machines';
import type { MachineSnapshot } from '@/features/allMachines/allMachinesList';
import { OTHER_MACHINE_SNAPSHOT } from '@/features/allMachines/useOtherMachines';
import { dismissNotifyAlerts } from '@/features/notifications/device';

import { waitingQuestions } from './notifyQuestions';
import { itemOfCard, restoreSentDraft } from './replyDrafts';

const SNAPSHOT = 'notify:remote-snapshot';

/** The host's Notify questions, refetched whenever any screen asks, answers or undoes one. */
export function useNotifyShared() {
  const queryClient = useQueryClient();
  const { profile } = useDaemon();
  const shared = useInvokeQuery<NotifySharedState>(SNAPSHOT);
  useDaemonEvent('notify:shared-changed', () => void queryClient.invalidateQueries({ queryKey: [profile.id, SNAPSHOT] }));
  return shared;
}

/** Finds a card's approval as it is when called, for work that outlives the render it started in. */
export function useItemOfCard(): (card: string) => NotifyItem | undefined {
  const { profile } = useDaemon();
  const items = useNotifyShared().data?.items;
  const latest = useRef(items);
  useEffect(() => { latest.current = items; });
  return card => itemOfCard(profile.id, card, latest.current ?? []);
}

/** Reads an approval's state as it is when called, on another saved `machine`, or (null) the one the phone was on at this render. */
export function useApprovalState(machine: RemotePaneConnectionProfile | null): (itemId: string) => NotifyItem['state'] | undefined {
  const queryClient = useQueryClient();
  const { profile } = useDaemon();
  return itemId => {
    const shared = machine
      ? queryClient.getQueryData<MachineSnapshot>([machine.id, OTHER_MACHINE_SNAPSHOT, machine.baseUrl])?.notify
      : queryClient.getQueryData<NotifySharedState>([profile.id, SNAPSHOT]);
    return shared?.items.find(item => item.id === itemId)?.state;
  };
}

/**
 * Answers, Undo and the rest; the host fills in this phone's name as the sender. Each stays
 * pending until the snapshot refetches, so an Undo shows as pending until the host confirms it,
 * and brings back what this phone had picked and typed.
 */
export function useNotifyCommand(onAccepted?: (command: NotifyRemoteCommand) => void) {
  const { profile } = useDaemon();
  return useInvokeMutation<[NotifyRemoteCommand]>('notify:remote-command', {
    invalidates: [SNAPSHOT],
    onAccepted: ([command]) => {
      if (command.type === 'undo') restoreSentDraft(profile.id, command.id);
      onAccepted?.(command);
    },
  });
}

/**
 * Answers and Undo for another saved machine's question, sent straight to it the way alert
 * buttons answer, so the phone stays on the machine it's on.
 */
export function useMachineNotifyCommand(machine: RemotePaneConnectionProfile | null, onAccepted?: (command: NotifyRemoteCommand) => void) {
  const queryClient = useQueryClient();
  const send = useMachineCommand();
  return useMutation({
    mutationFn: async ([command]: [NotifyRemoteCommand]) => {
      if (!machine) throw new Error('No machine to answer on. Nothing was sent.');
      await send(machine, 'notify:remote-command', [command], `Your answer may have reached ${machine.label}. Check the question before answering again.`);
    },
    onSuccess: (_result, [command]) => onAccepted?.(command),
    // The question leaves All machines once its machine says so.
    onSettled: () => (machine ? queryClient.invalidateQueries({ queryKey: [machine.id] }) : undefined),
  });
}

/**
 * Takes back an answer while its computer still holds it, and brings back what this phone had picked
 * and typed. It goes to the computer the answer went to (`machine`; null: the one the phone was on
 * then): a toast's Undo can be tapped after the phone moved to another computer, which closes the
 * connection the answer was sent over.
 */
export function useUndoAnswer(machine: RemotePaneConnectionProfile | null) {
  const queryClient = useQueryClient();
  const { profile, client } = useDaemon();
  const holder = machine ?? profile;
  return useMutation({
    mutationFn: async (id: string) => {
      const command: NotifyRemoteCommand = { type: 'undo', id };
      if (holder.id === profile.id && client.getState().status === 'connected') await invokeChannel(client, 'notify:remote-command', [command]);
      else await sendToMachine(holder, 'notify:remote-command', [command], `Your Undo may have reached ${holder.label}. Check the approval.`);
      restoreSentDraft(holder.id, id);
    },
    // All machines keeps another machine's approvals in a list of its own: unread, the answered row would leave as if Undo did nothing.
    onSettled: () => Promise.all([SNAPSHOT, OTHER_MACHINE_SNAPSHOT].map(list => queryClient.invalidateQueries({ queryKey: [holder.id, list] }))),
  });
}

/** Removes this host's question alerts once the snapshot shows them answered or gone (D-11's in-app half). */
export function useClearResolvedNotifyAlerts() {
  const { profile } = useDaemon();
  const shared = useNotifyShared();
  useEffect(() => {
    if (!shared.data) return;
    const waiting = new Set(waitingQuestions(shared.data).map(item => item.id));
    void dismissNotifyAlerts(push => push.host === profile.id && !waiting.has(push.notifyId));
  }, [shared.data, profile.id]);
}
