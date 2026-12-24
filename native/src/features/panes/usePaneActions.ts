import { useQueryClient } from '@tanstack/react-query';
import { Alert } from 'react-native';

import { ARCHIVE_WOULD_LOSE_WORK } from '@shared/constants/archiveCheck';
import type { NotifySharedState } from '@shared/types/notify';
import type { OrchestrationSessionRecord } from '@shared/types/orchestrationSession';
import type { TodosSnapshot } from '@shared/types/todos';

import { useDaemon } from '@/daemon';
import { sessionApprovalToOpen, sessionTodoScope } from '@/features/approvals/sessionApprovals';
import { openSessionApproval } from '@/features/approvals/SessionApprovalsPill';
import { TODOS_SNAPSHOT } from '@/features/approvals/useSessionTodoScope';
import { useOpenFromHome } from '@/features/layout/wideLayout';
import { useSetSessionPaused, useUpdateSession } from '@/features/sessions/hooks';
import { toastFailure } from '@/ui';

import { useArchivePane, useDeleteArchivedPane, useMarkPaneSeen, useRestorePane, useSetPanePaused, useToggleFavorite } from './hooks';

/**
 * What a Pane or Session row does on the machine the phone is on: open, pin, pause, archive,
 * restore and delete, each saying what went wrong in a toast.
 */
export function usePaneActions() {
  const queryClient = useQueryClient();
  const { profile } = useDaemon();
  const markSeen = useMarkPaneSeen();
  const open = useOpenFromHome();
  const toggleFavorite = useToggleFavorite();
  const archive = useArchivePane();
  const restorePane = useRestorePane();
  const deleteArchivedPane = useDeleteArchivedPane();
  const updateSession = useUpdateSession();
  const setPanePaused = useSetPanePaused();
  const setSessionPaused = useSetSessionPaused();
  const fail = (title: string) => (error: Error) => toastFailure(title, error);
  const showPauseNote = (note: string | undefined) => { if (note) Alert.alert('Chat tabs keep running', note); };

  return {
    openPane(paneId: string) {
      markSeen(paneId);
      open({ pathname: '/pane/[paneId]', params: { paneId } });
    },
    openSession(sessionId: string) {
      open({ pathname: '/session/[sessionId]', params: { sessionId } });
    },
    /**
     * A Session row's waiting count (Home's rows and the rail's badge): the Session, with its newest
     * approval open over it, as the desktop's count opens both. Back from the approval lands in the
     * Session. When what waits is no approval (a Pane at its terminal prompt), only the Session opens.
     * The Session's to-dos' approvals count once this computer's to-dos have been read (a Session
     * screen reads them); until then the newest of the Session's own opens, and the pager it opens
     * on reads them and lists the rest.
     */
    openSessionApprovals(sessionId: string, approvals: NotifySharedState | undefined) {
      open({ pathname: '/session/[sessionId]', params: { sessionId } });
      const todos = sessionTodoScope(queryClient.getQueryData<TodosSnapshot>([profile.id, TODOS_SNAPSHOT]), sessionId);
      const id = sessionApprovalToOpen(approvals, sessionId, todos);
      if (id) openSessionApproval(sessionId, { id, list: 'waiting' });
    },
    togglePanePinned(paneId: string) {
      toggleFavorite(paneId).catch(fail('Couldn’t update pinned panes'));
    },
    archivePane(pane: { id: string; name: string }) {
      const run = (checked: boolean) => archive(pane.id, checked ? { checked } : undefined).catch((error: Error) => {
        if (checked || !('code' in error) || error.code !== ARCHIVE_WOULD_LOSE_WORK) return fail('Couldn’t archive the pane')(error);
        Alert.alert(`Archive “${pane.name}” anyway?`, error.message, [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Archive anyway', style: 'destructive', onPress: () => void run(true) },
        ]);
      });
      Alert.alert(`Archive “${pane.name}”?`, 'Its agents stop and its worktree is removed. Any uncommitted changes in it will be lost, and so will files git ignores, such as .env. You can still find the pane under Archived.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Archive', style: 'destructive', onPress: () => void run(false) },
      ]);
    },
    setPanePaused(paneId: string, paused: boolean) {
      setPanePaused(paneId, paused).then(showPauseNote).catch(fail(paused ? 'Couldn’t pause the pane' : 'Couldn’t resume the pane'));
    },
    restorePane(paneId: string) {
      restorePane(paneId)
        .then(result => { if (result?.note) Alert.alert('The pane is back, but check its branch', result.note); })
        .catch(fail('Couldn’t restore the pane'));
    },
    deletePane(pane: { id: string; label: string }) {
      Alert.alert(`Delete “${pane.label}”?`, 'This removes the pane and its history from the host for good.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: () => deleteArchivedPane(pane.id).catch(fail('Couldn’t delete the pane')) },
      ]);
    },
    toggleSessionPinned(sessionId: string, isPinned: boolean) {
      updateSession(sessionId, { isPinned }).catch(fail('Couldn’t update the Session pin'));
    },
    archiveSession(session: Pick<OrchestrationSessionRecord, 'id' | 'name' | 'triggers'>) {
      Alert.alert(`Archive “${session.name || 'Untitled'}”?`, archiveSessionSays(session.triggers), [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Archive', style: 'destructive', onPress: () => updateSession(session.id, { archived: true }).catch(fail('Couldn’t archive the Session')) },
      ]);
    },
    restoreSession(sessionId: string) {
      updateSession(sessionId, { archived: false }).catch(fail('Couldn’t restore the Session'));
    },
    setSessionPaused(sessionId: string, paused: boolean) {
      setSessionPaused(sessionId, paused).then(showPauseNote).catch(fail(paused ? 'Couldn’t pause the Session' : 'Couldn’t resume the Session'));
    },
  };
}

/** What archiving a Session does, for its question: restoring it later brings back neither its Panes nor its triggers. */
function archiveSessionSays(triggers: OrchestrationSessionRecord['triggers']): string {
  const on = (triggers ?? []).filter(trigger => trigger.enabled && (trigger.nextRunAt || trigger.waiting)).length;
  const pauses = on === 0 ? '' : on === 1 ? ' Its trigger pauses, and stays paused when you restore it.' : ` Its ${on} triggers pause, and stay paused when you restore it.`;
  return `Its agent stops, and its Panes are archived too, except ones with work in progress.${pauses} You can still find it under Archived.`;
}

export type PaneActions = ReturnType<typeof usePaneActions>;
