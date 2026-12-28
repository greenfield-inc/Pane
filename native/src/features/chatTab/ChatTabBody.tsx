import { router, useIsFocused } from 'expo-router';
import { use, useCallback, useEffect, useState } from 'react';
import { BackHandler, StyleSheet, View } from 'react-native';

import { COMPOSER_MENU_TEXT } from '@shared/composerMentions';
import { workerLines } from '@shared/chatTabPresentation';
import { paneApprovalLine } from '@shared/notifyTabLines';
import type { ChatPanelState } from '@shared/types/chatTab';
import type { OrchestrationSessionOverview } from '@shared/types/orchestrationSession';
import type { NotifyItem } from '@shared/types/notify';
import type { ToolPanel } from '@shared/types/panels';
import type { SessionFile } from '@shared/types/sessionFiles';

import { invokeChannel, useDaemon, useDaemonEvent, useInvokeQuery, useReadOnlyHost } from '@/daemon';
import { useTheme } from '@/theme';
import { EmptyState, Icon, Text, toastFailure } from '@/ui';

import { useOwnsBack } from '../app/backOwner';
import { openOnce } from '../app/openOnce';
import { AnswerCard } from '../approvals/AnswerCard';
import { approvalLinkTarget } from '../approvals/approvals';
import { approvalMark } from '../approvals/heldRows';
import { chatApprovals } from '../approvals/sessionApprovalRows';
import { SessionWaitingLine } from '../approvals/SessionWaitingLine';
import { openSessionApproval } from '../approvals/SessionApprovalsPill';
import { TapGuard, useTapGuard } from '../approvals/tapGuard';
import { useSessionTodoScope } from '../approvals/useSessionTodoScope';
import { decodeFolder, parentOf, posixPath } from '../files/files';
import { FileViewer } from '../files/FileViewer';
import { FloatTop } from '../layout/floating';
import { useNotifyShared } from '../notify/hooks';
import { ChatFiles } from '../sessionFiles/ChatFiles';
import { useSessionFiles } from '../sessionFiles/hooks';
import type { useUploads } from '../upload/useUploads';
import { ChatTabScreen } from './ChatTabScreen';

/** Brings a device tab forward in the phone's tab strip. */
const openDevice = (panelId: string) => router.setParams({ panelId });

/** Opens a worker's Pane; one function for every render, so the chat's memoized rows skip. */
const openWorker = (paneId: string) => openOnce({ pathname: '/pane/[paneId]', params: { paneId } });

/** The Session's workers from Pane's own overview, refreshed when their states change. */
function useSessionWorkers(sessionId: string | undefined) {
  const overview = useInvokeQuery<OrchestrationSessionOverview>('orchestration-sessions:overview', [{ sessionId: sessionId ?? '' }], { enabled: !!sessionId });
  useDaemonEvent('orchestration-sessions:overview-updated', () => { if (sessionId) void overview.refetch(); });
  if (!overview.data) return undefined;
  const attached = new Map(overview.data.session.associations.map(association => [association.paneId, association.attachedAt]));
  return workerLines(overview.data.panes, attached);
}

/**
 * A chat tab in the phone's tab strip. The Session orchestrator's chat
 * lists its workers, each opening its Pane (D-18, D-19), and shows the Session's
 * approvals where they were asked, each opening in full.
 */
export function ChatTabBody({ panel, panels, title, uploads }: {
  panel: ToolPanel;
  panels: readonly ToolPanel[];
  /** The Pane's or Session's name. */
  title: string;
  /** The Pane screen's uploads, which keep going while another tab is shown. */
  uploads: ReturnType<typeof useUploads>;
}) {
  // SAFETY: the panel type 'chat' carries ChatPanelState as its custom state.
  const state = panel.state.customState as ChatPanelState | undefined;
  const sessionId = state?.orchestrationSessionId;
  const readOnly = useReadOnlyHost();
  const { client, profile } = useDaemon();
  const workers = useSessionWorkers(sessionId);
  const shared = useNotifyShared();
  const todos = useSessionTodoScope(sessionId ?? '');
  const approvals = sessionId ? chatApprovals(shared.data, sessionId, panel.id, todos) : [];
  const settled = useTapGuard(approvals.map(approvalMark).join());
  const records = shared.data?.items;
  const paneLine = useCallback((text: string) => paneApprovalLine(text, panel.id, records ?? []), [panel.id, records]);
  const renderApproval = useCallback((item: NotifyItem) => (sessionId ? <AnswerCard item={item} sessionId={sessionId} inChat /> : null), [sessionId]);
  const openApproval = useCallback((itemId: string) => {
    if (!sessionId || !shared.data) return;
    const target = approvalLinkTarget(shared.data, itemId, Date.now());
    if (target) openSessionApproval(sessionId, target);
    else toastFailure('Couldn’t open the approval', `${profile.label} doesn’t list it on Approvals any more.`);
  }, [sessionId, shared.data, profile.label]);
  const { files } = useSessionFiles(sessionId);
  const renderFiles = useCallback((added: readonly SessionFile[], more: number) => (sessionId ? <ChatFiles sessionId={sessionId} files={added} more={more} /> : null), [sessionId]);
  const diffId = panels.find(candidate => candidate.type === 'diff')?.id;
  const viewDiff = useCallback(() => router.setParams({ panelId: diffId }), [diffId]);
  const theme = useTheme();
  const floatTop = use(FloatTop);
  const [file, setFile] = useState<{ path: string; size?: number }>();
  const close = useCallback(() => setFile(undefined), []);
  // Only on the screen in front: a file left open on a screen underneath never takes that screen's Back.
  const screenFocused = useIsFocused();
  const viewerTakesBack = !!file && screenFocused;
  useEffect(() => {
    if (!viewerTakesBack) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => { close(); return true; });
    return () => back.remove();
  }, [viewerTakesBack, close]);
  // Back closes the file even on the app's first screen, so Android must not take the gesture then.
  useOwnsBack(viewerTakesBack);
  const paneId = panel.sessionId;
  const cwd = state?.cwd;
  const openFile = useCallback(async (reference: string) => {
    try {
      const pane = await invokeChannel<{ worktreePath?: string }>(client, 'sessions:get', [paneId]);
      const path = underPane(reference, cwd, pane.worktreePath);
      const entry = path === undefined ? undefined : decodeFolder(await client.invoke('file:list', [{ sessionId: paneId, path: parentOf(path) }])).find(item => item.path === path);
      if (!entry) return COMPOSER_MENU_TEXT.fileGone;
      if (!entry.isDirectory) setFile({ path: entry.path, size: entry.size });
      return undefined;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return /ENOENT|no such file|not found|Invalid path|outside/i.test(reason) ? COMPOSER_MENU_TEXT.fileGone : reason;
    }
  }, [client, paneId, cwd]);
  // The chat stays mounted under the file, so its draft, images and reading place are kept.
  return <TapGuard value={settled}><View style={styles.fill}>
    <View style={styles.fill} accessibilityElementsHidden={!!file} importantForAccessibility={file ? 'no-hide-descendants' : 'auto'}>
      <ChatTabScreen key={panel.id} panelId={panel.id} paneId={paneId} uploads={uploads} workers={workers}
        session={!!sessionId}
        placeholder={sessionId && title ? messagePlaceholder(title) : undefined}
        paneLine={paneLine}
        approvals={approvals}
        renderApproval={renderApproval}
        waitingLine={sessionId ? <SessionWaitingLine approvals={approvals} onOpen={openApproval} /> : undefined}
        files={files}
        renderFiles={renderFiles}
        offline={sessionId ? <OfflineNotice machine={profile.label} /> : undefined}
        empty={sessionId ? <EmptyState testID="chat-empty" icon={<Icon ios="bubble.left" android="chat_bubble" size={34} />} title="Start the conversation" message="Ask for what you want done. Approvals show up here too." /> : undefined}
        onOpenFile={readOnly ? undefined : openFile}
        onOpenWorker={openWorker}
        onOpenApproval={sessionId ? openApproval : undefined}
        onOpenDevice={readOnly ? undefined : openDevice}
        onViewDiff={diffId ? viewDiff : undefined} />
    </View>
    {file && <View style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background, paddingTop: floatTop }]}>
      <FileViewer key={file.path} sessionId={paneId} path={file.path} size={file.size} back={{ label: 'Chat', onPress: close }} />
    </View>}
  </View></TapGuard>;
}

/** One line of the box: a long name is cut, since a placeholder wraps. */
function messagePlaceholder(name: string): string {
  return `Message ${name.length > 24 ? `${name.slice(0, 23).trimEnd()}…` : name}`;
}

/** In the message box's place while the computer can't be reached; what was typed is still there after. */
function OfflineNotice({ machine }: { machine: string }) {
  const theme = useTheme();
  return <View testID="chat-offline" style={[styles.offline, { borderRadius: theme.radius.card, backgroundColor: theme.colors.skeleton }]}>
    <Icon ios="desktopcomputer" android="desktop_windows" size={18} color={theme.colors.textSecondary} />
    <Text variant="subhead" tone="secondary" style={styles.offlineText}><Text variant="subhead" style={styles.bold}>{`${machine} is offline. `}</Text>You can write to this Session when it’s back online.</Text>
  </View>;
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  offline: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 12 },
  offlineText: { flex: 1 },
  bold: { fontWeight: '600' },
});

/** A path under the tab's folder, as one under its Pane's; undefined when it leaves the Pane. */
function underPane(reference: string, cwd: string | undefined, pane: string | undefined): string | undefined {
  const path = posixPath(reference);
  const folder = posixPath(cwd ?? '').replace(/\/+$/, '');
  const root = posixPath(pane ?? '').replace(/\/+$/, '');
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return undefined;
  // A tab runs in its Pane's folder, or in one below it.
  const prefix = folder && root && folder.startsWith(`${root}/`) ? folder.slice(root.length + 1).split('/') : [];
  const parts: string[] = [];
  for (const part of [...prefix, ...path.split('/')]) {
    if (part === '..') { if (!parts.length) return undefined; parts.pop(); }
    else if (part && part !== '.') parts.push(part);
  }
  return parts.length ? parts.join('/') : undefined;
}
