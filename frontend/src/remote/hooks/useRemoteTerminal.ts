import { isReadOnlyHost, useReadOnlyHost } from '../../stores/readOnlyHostStore';
import { adoptOwnerGrid, OWNER_GRID_CHECK_MS, ownerGridChanged } from '../../utils/ownerTerminalGrid';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { ToolPanel } from '../../../../shared/types/panels';
import type { RemotePaneConnectionStatus } from '../../../../shared/types/remoteDaemon';
import type { RemoteRuntimeAdapter } from '../runtime/remoteRuntimeAdapter';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { hydrateRemoteTerminalSnapshot } from '../runtime/terminalSnapshot';
import { terminalSnapshotText } from '../../../../shared/remoteClient/terminalSnapshot';
import { createTerminalOutputAcknowledger } from '../../utils/terminalRestore';
import { useCaretResting } from '../../services/caretRest';
import { useCommittedRef } from '../../hooks/useCommittedRef';
import { createPaneTerminal } from '../../utils/paneTerminal';
import { rendererKeyboardPlatform, rendererTerminalPlatform } from '../../utils/platformUtils';
import { resolveTerminalActionBindings } from '../../../../shared/utils/keyboardBindings';
import { copyTerminalSelectionInPage } from '../../utils/terminalClipboard';
import { terminalKeyboardSettings } from '../../../../shared/terminal/terminalKeyPolicy';

interface UseRemoteTerminalOptions {
  adapter: RemoteRuntimeAdapter;
  panel: ToolPanel;
  sessionId: string;
  connectionStatus: RemotePaneConnectionStatus;
}

interface TerminalOutputPayload {
  panelId: string;
  output: string;
}

const terminalOutputPayloadSchema = boundary.object({
  panelId: boundary.string,
  output: boundary.string,
});

const VISIBILITY_REFRESH_MS = 60_000;
const TERMINAL_VIEWER_ID = getTerminalViewerId();

/** Where the phone's terminal is: loading (a skeleton shows), ready, or stopped by a problem the person should read. */
type RemoteTerminalStatus = { kind: 'loading' } | { kind: 'ready' } | { kind: 'problem'; message: string };

export function useRemoteTerminal({
  adapter,
  panel,
  sessionId,
  connectionStatus,
}: UseRemoteTerminalOptions) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const caretResting = useCaretResting();
  const caretRestingRef = useCommittedRef(caretResting);
  const snapshotGenerationRef = useRef(0);
  const fitAddonRef = useRef<FitAddon | null>(null);
  // Loading shows a terminal skeleton; only a problem gets words.
  const [status, setStatus] = useState<RemoteTerminalStatus>({ kind: 'loading' });
  const connectedRef = useRef(connectionStatus === 'connected');
  useEffect(() => {
    connectedRef.current = connectionStatus === 'connected';
  }, [connectionStatus]);

  const focusTerminal = () => {
    terminalRef.current?.focus();
  };

  const readOnly = useReadOnlyHost();
  const notRunningRef = useRef(false);
  const sendInput = useCallback(async (data: string) => {
    if (isReadOnlyHost()) return;
    try {
      await adapter.sendTerminalInput(panel.id, data);
    } catch (error) {
      setStatus({ kind: 'problem', message: error instanceof Error ? error.message : 'Failed to send input' });
      throw error;
    }
  }, [adapter, panel.id]);

  const isCliPanelRef = useCommittedRef(decodeOptionalBoundary(
    panel.state?.customState,
    boundary.object({ isCliPanel: boundary.optional(boundary.boolean) }),
  )?.isCliPanel === true);

  const resetTerminal = () => {
    terminalRef.current?.clear();
    terminalRef.current?.focus();
    if (!isReadOnlyHost()) void adapter.clearTerminalScrollback(panel.id).catch(error => {
      setStatus({ kind: 'problem', message: error instanceof Error ? error.message : 'Failed to reset terminal' });
    });
  };

  const resetTerminalRef = useCommittedRef(resetTerminal);

  const scrollLines = useCallback((amount: number) => {
    terminalRef.current?.scrollLines(amount);
  }, []);

  const scrollToBottom = useCallback(() => {
    terminalRef.current?.scrollToBottom();
  }, []);

  const hydrateTerminal = useCallback(async (terminal: Terminal, owns: () => boolean) => {
    // Every attach, a reconnect included, starts a shell nobody has started since the computer restarted.
    // A read-only viewer starts nothing, and draws at the owner's size.
    const watching = isReadOnlyHost();
    if (watching) await adoptOwnerGrid(panel.id, terminal, adapter.terminalSnapshots);
    else if (!await adapter.checkPanelInitialized(panel.id)) {
      await adapter.initializePanel(panel.id, { sessionId, cols: terminal.cols, rows: terminal.rows });
    }
    if (!owns()) return false;
    // Before the snapshot is read: once a device has said which terminals it shows, the host sends
    // it only those terminals' output, so what this one prints after the snapshot would be lost.
    await adapter.setTerminalVisibility(panel.id, true, TERMINAL_VIEWER_ID);
    if (!owns()) return false;
    let fullScreen = false;
    const hydrated = await hydrateRemoteTerminalSnapshot(terminal, async () => {
      const state = await adapter.getTerminalState(panel.id);
      fullScreen = state?.isAlternateScreen === true;
      // Its first output, when someone starts it, replaces this line.
      notRunningRef.current = watching && !state;
      return watching && !state ? '\x1b[90mThis tab is not running.\x1b[0m' : terminalSnapshotText(state);
    }, () => terminalRef.current === terminal && owns());
    // A full-screen app's frame was drawn for the host's size; a forced resize makes the app repaint at this one.
    if (hydrated && fullScreen && !watching) await adapter.resizeTerminal(panel.id, terminal.cols, terminal.rows, { force: true });
    return hydrated;
  }, [adapter, panel.id, sessionId]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (terminal) terminal.options.cursorBlink = !caretResting;
  }, [caretResting]);

  // Keys and query answers stop here while the host takes none, and no cursor invites them.
  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    terminal.options.disableStdin = readOnly;
    terminal.options.cursorInactiveStyle = readOnly ? 'none' : 'outline';
    terminal.options.theme = terminalTheme(readOnly);
  }, [readOnly]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    let openRaf = 0;
    let pendingFitRaf = 0;
    let teardown: (() => void) | null = null;

    setStatus({ kind: 'loading' });

    // Defer xterm creation + initial DOM mount by one animation frame so tapping
    // a pane in the mobile drawer paints the closed drawer + skeleton first.
    const mountTerminal = () => {
      openRaf = 0;
      if (disposed || !container.isConnected) return;

      // The shared builder: the same keyboard options and key policy as the
      // desktop terminal. This web app has no settings transport and no hotkey
      // registry, so the keys and keyboard settings are the defaults, and no key
      // is a Pane command.
      const bindings = resolveTerminalActionBindings({}, rendererKeyboardPlatform());
      const terminal: Terminal = createPaneTerminal({
        convertEol: true,
        disableStdin: isReadOnlyHost(),
        cursorBlink: !caretRestingRef.current,
        fontFamily: 'Menlo, Monaco, Consolas, "Liberation Mono", monospace',
        fontSize: 13,
        scrollback: 10_000,
        // Static AA floor: the remote PWA is browser-served with no AppConfig transport,
        // so the desktop high-contrast setting cannot be plumbed here.
        minimumContrastRatio: 4.5,
        cursorInactiveStyle: isReadOnlyHost() ? 'none' : 'outline',
        theme: terminalTheme(isReadOnlyHost()),
      }, terminalKeyboardSettings(undefined, rendererTerminalPlatform()), {
        platform: rendererTerminalPlatform(),
        registry: null,
        bindings: () => bindings,
        state: () => ({
          shortcutsEnabled: true,
          isTuiActive: terminal.buffer.active.type === 'alternate',
          isCliPanel: isCliPanelRef.current,
          findOpen: false,
        }),
        copySelection: text => {
          copyTerminalSelectionInPage(text, {
            clipboard: navigator.clipboard,
            execCopy: () => document.execCommand('copy'),
          });
        },
        // The browser's own paste event reaches xterm, which pastes the text
        // (bracketed when the program asked): reading the clipboard from a web
        // page would ask for permission, and is not offered over plain http.
        paste: () => false,
        clear: () => resetTerminalRef.current(),
        sendInput: data => {
          if (connectedRef.current) void sendInput(data).catch(() => {});
        },
      });
      const fitAddon = new FitAddon();
      terminal.loadAddon(fitAddon);
      terminal.open(container);
      fitAddon.fit();

      terminalRef.current = terminal;
      fitAddonRef.current = fitAddon;

      let lastFittedWidth = container.clientWidth;
      let lastFittedHeight = container.clientHeight;
      let lastSentCols = terminal.cols;
      let lastSentRows = terminal.rows;

      const fitTerminal = () => {
        pendingFitRaf = 0;
        if (disposed || !container.isConnected) return;
        const width = container.clientWidth;
        const height = container.clientHeight;
        if (width <= 0 || height <= 0) return;
        if (isReadOnlyHost()) return;
        if (width !== lastFittedWidth || height !== lastFittedHeight) {
          lastFittedWidth = width;
          lastFittedHeight = height;
          fitAddon.fit();
        }
        if (terminal.cols !== lastSentCols || terminal.rows !== lastSentRows) {
          lastSentCols = terminal.cols;
          lastSentRows = terminal.rows;
          void adapter.resizeTerminal(panel.id, terminal.cols, terminal.rows).catch(() => {});
        }
      };

      const scheduleFit = () => {
        if (pendingFitRaf) return;
        pendingFitRaf = window.requestAnimationFrame(fitTerminal);
      };

      const resizeObserver = new ResizeObserver(scheduleFit);
      resizeObserver.observe(container);

      const visualViewport = window.visualViewport;
      window.addEventListener('resize', scheduleFit);
      window.addEventListener('orientationchange', scheduleFit);
      visualViewport?.addEventListener('resize', scheduleFit);
      visualViewport?.addEventListener('scroll', scheduleFit);

      const inputDisposable = terminal.onData(data => {
        // Keys typed while the terminal is dimmed are dropped, as the input bar is disabled then.
        if (!connectedRef.current) return;
        void sendInput(data).catch(() => {});
      });

      const acknowledger = createTerminalOutputAcknowledger((bytes) => {
        if (disposed) return;
        void adapter.ackTerminalOutput(panel.id, bytes, TERMINAL_VIEWER_ID).catch(() => {});
      });

      const unsubscribe = adapter.onEvent(event => {
        if (event.channel !== 'terminal:output') return;
        const payload: TerminalOutputPayload | undefined = decodeOptionalBoundary(
          event.args[0],
          terminalOutputPayloadSchema,
        );
        if (!payload || payload.panelId !== panel.id) return;
        if (notRunningRef.current) {
          notRunningRef.current = false;
          terminal.reset();
        }
        terminal.write(payload.output, () => {
          if (disposed) return;
          acknowledger.acknowledge(payload.output);
        });
      });

      const visibilityTimer = window.setInterval(() => {
        void adapter.setTerminalVisibility(panel.id, true, TERMINAL_VIEWER_ID).catch(() => {});
      }, VISIBILITY_REFRESH_MS);

      teardown = () => {
        if (pendingFitRaf) window.cancelAnimationFrame(pendingFitRaf);
        acknowledger.dispose();
        window.clearInterval(visibilityTimer);
        unsubscribe();
        inputDisposable.dispose();
        resizeObserver.disconnect();
        window.removeEventListener('resize', scheduleFit);
        window.removeEventListener('orientationchange', scheduleFit);
        visualViewport?.removeEventListener('resize', scheduleFit);
        visualViewport?.removeEventListener('scroll', scheduleFit);
        void adapter.setTerminalVisibility(panel.id, false, TERMINAL_VIEWER_ID).catch(() => {});
        terminal.dispose();
        terminalRef.current = null;
        fitAddonRef.current = null;
      };

      const initialize = async () => {
        const generation = ++snapshotGenerationRef.current;
        const owns = () => !disposed && snapshotGenerationRef.current === generation;
        try {
          if (!await hydrateTerminal(terminal, owns)) return;
          if (!owns()) return;
          fitTerminal();
          if (owns()) {
            setStatus({ kind: 'ready' });
          }
        } catch (error) {
          if (owns()) {
            setStatus({ kind: 'problem', message: error instanceof Error ? error.message : 'Terminal failed to initialize' });
          }
        }
      };

      void initialize();
    };

    openRaf = window.requestAnimationFrame(mountTerminal);

    return () => {
      disposed = true;
      snapshotGenerationRef.current += 1;
      if (openRaf) window.cancelAnimationFrame(openRaf);
      teardown?.();
    };
  }, [adapter, panel.id, sessionId, sendInput, hydrateTerminal]);

  const loading = status.kind === 'loading';
  // The owner's window decides a watched terminal's size, and says nothing when it changes.
  useEffect(() => {
    if (!readOnly || loading) return;
    const timer = window.setInterval(() => {
      const terminal = terminalRef.current;
      if (!terminal) return;
      void ownerGridChanged(panel.id, terminal, adapter.terminalSnapshots).then((changed) => {
        if (!changed || terminalRef.current !== terminal) return;
        const generation = ++snapshotGenerationRef.current;
        return hydrateTerminal(terminal, () => terminalRef.current === terminal && snapshotGenerationRef.current === generation);
      }).catch(() => undefined);
    }, OWNER_GRID_CHECK_MS);
    return () => window.clearInterval(timer);
  }, [adapter, hydrateTerminal, loading, panel.id, readOnly]);

  useEffect(() => adapter.onRestore(async signal => {
    const terminal = terminalRef.current;
    if (!terminal || signal.aborted) return;
    const generation = ++snapshotGenerationRef.current;
    const owns = () => !signal.aborted && terminalRef.current === terminal && snapshotGenerationRef.current === generation;
    setStatus({ kind: 'loading' });
    try {
      if (!await hydrateTerminal(terminal, owns)) return;
      if (owns()) setStatus({ kind: 'ready' });
    } catch (error) {
      if (owns()) setStatus({ kind: 'problem', message: error instanceof Error ? error.message : 'Terminal snapshot failed; reconnect to retry.' });
    }
  }), [adapter, panel.id, hydrateTerminal]);

  const previousConnectionStatusRef = useRef<RemotePaneConnectionStatus>(connectionStatus);
  useEffect(() => {
    const prev = previousConnectionStatusRef.current;
    previousConnectionStatusRef.current = connectionStatus;
    if (connectionStatus !== 'connected' || prev === 'connected' || !terminalRef.current) return;
    void adapter.setTerminalVisibility(panel.id, true, TERMINAL_VIEWER_ID).catch(() => {});
  }, [adapter, connectionStatus, panel.id]);

  return {
    containerRef,
    loading,
    problem: status.kind === 'problem' ? status.message : null,
    focusTerminal, sendInput, resetTerminal, scrollLines, scrollToBottom,
  };
}

/** While watching, the cursor takes the background's colour, since xterm can't turn a focused one off. */
function terminalTheme(readOnly: boolean) {
  const background = '#010409';
  const foreground = '#e6edf3';
  return { background, foreground, cursor: readOnly ? background : '#58a6ff', cursorAccent: readOnly ? foreground : background, selectionBackground: '#264f78' };
}

function getTerminalViewerId(): string {
  const storageKey = 'pane.remotePwa.terminalViewerId';
  const existing = window.sessionStorage.getItem(storageKey);
  if (existing) {
    return existing;
  }

  const id = window.crypto?.randomUUID?.() ?? `remote-pwa-terminal-${Date.now().toString(36)}`;
  window.sessionStorage.setItem(storageKey, id);
  return id;
}
