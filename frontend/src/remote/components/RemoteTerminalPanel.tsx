import { useState } from 'react';
import { useReadOnlyHost } from '../../stores/readOnlyHostStore';
import { pausedMarkOf, type ToolPanel } from '../../../../shared/types/panels';
import type {
  RemotePaneConnectionStatus,
  RemotePwaTerminalShortcut,
  RemotePwaVoiceTranscriptionAffordance,
} from '../../../../shared/types/remoteDaemon';
import type { RemoteRuntimeAdapter } from '../runtime/remoteRuntimeAdapter';
import { useRemoteTerminal } from '../hooks/useRemoteTerminal';
import { useRemoteSessionStore } from '../stores/remoteSessionStore';
import { RemotePausedTerminal } from './RemotePausedTerminal';
import { TerminalSizeOwnerLine } from '../../components/terminal/TerminalSizeOwnerLine';
import { RemoteTerminalInputBar } from './RemoteTerminalInputBar';
import { TerminalSkeleton } from '../../components/panels/TerminalSkeleton';
import { LoadingStatus, useSkeletonHold } from '../../components/ui/Skeleton';
import { isTypingTarget } from '../../utils/typingTarget';
import { RemoteTerminalScrollJoystick } from './RemoteTerminalScrollJoystick';

interface RemoteTerminalPanelProps {
  /** This tab is the selected one. */
  active: boolean;
  adapter: RemoteRuntimeAdapter;
  panel: ToolPanel;
  sessionId: string;
  connectionStatus: RemotePaneConnectionStatus;
  shortcuts: RemotePwaTerminalShortcut[];
  voiceTranscription: RemotePwaVoiceTranscriptionAffordance;
  shortcutsLoading?: boolean;
  onRefreshShortcuts: () => void;
}

export function RemoteTerminalPanel(props: RemoteTerminalPanelProps) {
  // A paused tab shows its last screen and never starts: mounting the live terminal would.
  const paused = pausedMarkOf(props.panel);
  if (paused) return <RemotePausedTerminal adapter={props.adapter} panelId={props.panel.id} mark={paused} />;
  return <NativeRemoteTerminalPanel {...props} />;
}

function NativeRemoteTerminalPanel({
  active,
  adapter,
  panel,
  sessionId,
  connectionStatus,
  shortcuts,
  voiceTranscription,
  shortcutsLoading = false,
  onRefreshShortcuts,
}: RemoteTerminalPanelProps) {
  // As this tab opened: signing out clears the store's a moment before the tab closes, after its text was deleted.
  const [computer] = useState(() => useRemoteSessionStore.getState().hostId ?? '');
  const {
    containerRef,
    loading,
    problem,
    focusTerminal,
    sendInput,
    resetTerminal,
    scrollLines,
    scrollToBottom,
    sizeOwner,
    claimTerminalSize,
  } = useRemoteTerminal({
    active,
    adapter,
    panel,
    sessionId,
    connectionStatus,
  });

  const readOnly = useReadOnlyHost();
  const skeleton = useSkeletonHold(loading);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#010409]">
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div ref={containerRef} className={`absolute inset-x-2 bottom-0 top-2 ${readOnly ? 'overflow-auto' : 'overflow-hidden'}`} />
        {skeleton.holding && <div className="absolute inset-0 bg-[#010409]">
          <LoadingStatus label="Opening the terminal" />
          <TerminalSkeleton />
        </div>}
        {sizeOwner && <div className="absolute inset-x-0 bottom-0"><TerminalSizeOwnerLine touch label={sizeOwner.label} onFit={claimTerminalSize} /></div>}
        {problem && (
          <div role="alert" className="pointer-events-none absolute right-3 top-3 rounded-md bg-black/70 px-2 py-1 text-xs text-white">
            {problem}
          </div>
        )}
        <RemoteTerminalScrollJoystick
          disabled={connectionStatus !== 'connected'}
          onScrollLines={scrollLines}
          onScrollToBottom={scrollToBottom}
        />
      </div>
      {!readOnly && <RemoteTerminalInputBar
        shortcuts={shortcuts}
        shortcutsLoading={shortcutsLoading}
        voiceTranscription={voiceTranscription}
        disabled={connectionStatus !== 'connected'}
        computer={computer}
        panelId={panel.id}
        onOpenShortcuts={onRefreshShortcuts}
        onResetTerminal={resetTerminal}
        onTranscribeAudio={(request) => adapter.transcribeVoice(request)}
        onCreateStreamingSocket={() => adapter.createDeepgramStreamingSocket()}
        onGetDeepgramToken={() => adapter.getDeepgramStreamingToken()}
        onFinalizeStreamingAudio={(request) => adapter.finalizeStreamingVoice(request)}
        onSendInput={async (data) => {
          await sendInput(data);
          // Never out of a box the person is typing in: the rest would go straight to the agent.
          window.requestAnimationFrame(() => { if (!isTypingTarget(document.activeElement)) focusTerminal(); });
        }}
      />}
    </div>
  );
}
