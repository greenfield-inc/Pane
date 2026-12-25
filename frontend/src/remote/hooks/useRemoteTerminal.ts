import { isReadOnlyHost, useReadOnlyHost } from '../../stores/readOnlyHostStore';
import { adoptOwnerGrid, OWNER_GRID_CHECK_MS, followTouches, ownerGridChanged, proposeOwnGrid, scrollOverOwnerGrid, typesInto } from '../../utils/ownerTerminalGrid';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type MutableRefObject } from 'react';
import type { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { isDrawableGrid, SCREEN_ANNOUNCE_MS, terminalSizeEventSchema, type TerminalSizeAnswer } from '../../../../shared/types/terminalSize';
import type { ToolPanel } from '../../../../shared/types/panels';
import type { RemotePaneConnectionStatus } from '../../../../shared/types/remoteDaemon';
import type { RemoteRuntimeAdapter } from '../runtime/remoteRuntimeAdapter';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { hydrateRemoteTerminalSnapshot } from '../runtime/terminalSnapshot';
import { readSettledSnapshot, terminalSnapshotText } from '../../../../shared/remoteClient/terminalSnapshot';
import { createTerminalOutputAcknowledger } from '../../utils/terminalRestore';
import { useCaretResting } from '../../services/caretRest';
import { useCommittedRef } from '../../hooks/useCommittedRef';
import { createPaneTerminal } from '../../utils/paneTerminal';
import { rendererKeyboardPlatform, rendererTerminalPlatform } from '../../utils/platformUtils';
import { resolveTerminalActionBindings } from '../../../../shared/utils/keyboardBindings';
import { copyTerminalSelectionInPage } from '../../utils/terminalClipboard';
import { terminalKeyboardSettings } from '../../../../shared/terminal/terminalKeyPolicy';

type OtherScreen = Pick<TerminalSizeAnswer, 'cols' | 'rows' | 'label'>;
interface ClaimWaiter { answered: Promise<void>; settle: () => void }

/** Lets input waiting on this claim go. */
function settleClaim(current: MutableRefObject<ClaimWaiter | null>, waiter: ClaimWaiter): void {
  waiter.settle();
  if (current.current === waiter) current.current = null;
}

interface UseRemoteTerminalOptions {
  /** This tab is the selected one; its terminal is fitted to this screen only while it is. */
  active: boolean;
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

const TERMINAL_VIEWER_ID = getTerminalViewerId();

/** Where the phone's terminal is: loading (a skeleton shows), ready, or stopped by a problem the person should read. */
type RemoteTerminalStatus = { kind: 'loading' } | { kind: 'ready' } | { kind: 'problem'; message: string };

function onPageVisibility(changed: () => void): () => void {
  document.addEventListener('visibilitychange', changed);
  return () => document.removeEventListener('visibilitychange', changed);
}

export function useRemoteTerminal({
  active,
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

  // A locked phone or a tab in the background shows nothing, so it lets another screen have the size.
  const pageVisible = useSyncExternalStore(onPageVisibility, () => document.visibilityState !== 'hidden');
  const shown = active && pageVisible;
  const shownRef = useRef(false);
  /** The screen that sets this terminal's size while it isn't this one. */
  const [sizeOwner, setSizeOwner] = useState<OtherScreen | null>(null);
  const sizeOwnerRef = useRef<OtherScreen | null>(null);
  /** The person just opened or used this terminal here, so the next resize takes its size. */
  const claimSizeRef = useRef(false);
  /** Settles once the size this screen took with a use has been answered: input waits for it, so the program gets it at that size. */
  const claimAnsweredRef = useRef<ClaimWaiter | null>(null);
  /** Claiming resizes on their way to the host. */
  const claimSendingRef = useRef(0);
  /** Counts the size events for this terminal and the resizes sent, so a reply can tell that an event came after its request. */
  const sizeTurnRef = useRef(0);
  /** The last size sent, as `colsxrows`: null until the first goes with the first replay, `''` when one failed and the host's is unknown. */
  const lastReportedRef = useRef<string | null>(null);
  /** The host announces every size, so a watched terminal needn't ask for it. */
  const sizesAnnouncedRef = useRef(false);

  /** Chunks of output drawn so far, so a replay can tell that some arrived while it read the snapshot. */
  const outputSeenRef = useRef(0);

  const readOnly = useReadOnlyHost();
  const notRunningRef = useRef(false);

  /** Draws at another screen's size, or with null gets ready to fit this one. True when the grid changed. */
  const followSizeOwner = useCallback((owner: OtherScreen | null): boolean => {
    sizeOwnerRef.current = owner;
    setSizeOwner(owner);
    scrollOverOwnerGrid(containerRef.current, owner !== null);
    const terminal = terminalRef.current;
    if (!owner || !terminal || (terminal.cols === owner.cols && terminal.rows === owner.rows)) return false;
    terminal.resize(owner.cols, owner.rows);
    return true;
  }, []);

  /** Reports the size that fits this screen. True when the host answered with another screen's, so the content must be replayed. */
  const reportSize = useCallback(async ({ force = false, onlyChanges = false } = {}): Promise<boolean> => {
    const terminal = terminalRef.current;
    const fitAddon = fitAddonRef.current;
    const container = containerRef.current;
    if (!terminal || !fitAddon || !container || container.clientWidth <= 0 || container.clientHeight <= 0 || isReadOnlyHost()) return false;
    // A report says this screen shows the terminal, so one sent after leaving would take the size back.
    if (!shownRef.current) return false;
    const claim = claimSizeRef.current;
    if (claim && sizeOwnerRef.current) followSizeOwner(null);
    const following = sizeOwnerRef.current !== null;
    if (!following) fitAddon.fit();
    const grid = following ? proposeOwnGrid(container, fitAddon, terminal.buffer.active.viewportY === terminal.buffer.active.baseY) : terminal;
    if (!grid || !Number.isInteger(grid.cols) || !Number.isInteger(grid.rows)) return false;
    const key = `${grid.cols}x${grid.rows}`;
    if (onlyChanges && !claim && key === lastReportedRef.current) return false;
    // Spent when sent, so a report made before the host answers doesn't claim again.
    if (claim) claimSizeRef.current = false;
    const waiter = claim ? claimAnsweredRef.current : null;
    if (claim) claimSendingRef.current += 1;
    const turn = ++sizeTurnRef.current;
    // Sent in order, so the last size sent is the one the host has, whenever the answers arrive.
    lastReportedRef.current = key;
    let answer: TerminalSizeAnswer | null;
    try {
      answer = await adapter.resizeTerminal(panel.id, grid.cols, grid.rows, { force, claim, viewerId: TERMINAL_VIEWER_ID });
    } catch (error) {
      // One a dropped connection lost is made again once it is back.
      if (claim) claimSizeRef.current = true;
      // Unknown, not unsent: the next layout change still reports, as it can't match.
      lastReportedRef.current = '';
      throw error;
    } finally {
      if (claim) claimSendingRef.current -= 1;
      if (waiter) settleClaim(claimAnsweredRef, waiter);
    }
    // A size event that came after this request is newer than its reply: the event decides.
    if (!answer || terminalRef.current !== terminal || sizeTurnRef.current !== turn) return false;
    return followSizeOwner(answer.owned ? null : answer);
  }, [adapter, followSizeOwner, panel.id]);

  const deliverInput = useCallback(async (data: string) => {
    if (isReadOnlyHost()) return;
    // Input that took the size reaches the program after the resize, in the order it was typed.
    const claimed = claimAnsweredRef.current;
    if (claimed) await claimed.answered;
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
    else {
      if (!await adapter.checkPanelInitialized(panel.id)) {
        await adapter.initializePanel(panel.id, { sessionId, cols: terminal.cols, rows: terminal.rows });
      }
      if (!owns()) return false;
      // Before the snapshot, so it is drawn at the size this screen shows it at.
      await reportSize();
    }
    if (!owns()) return false;
    // Before the snapshot is read: once a device has said which terminals it shows, the host sends
    // it only those terminals' output, so what this one prints after the snapshot would be lost.
    await adapter.setTerminalVisibility(panel.id, true, TERMINAL_VIEWER_ID);
    if (!owns()) return false;
    let fullScreen = false;
    const hydrated = await hydrateRemoteTerminalSnapshot(terminal, async () => {
      const state = await readSettledSnapshot(() => adapter.getTerminalState(panel.id), () => outputSeenRef.current);
      // The grid that came with the snapshot is the one it was drawn at; the separate lookup above can be older.
      // A replay a newer one replaced leaves the terminal alone.
      const grid = state?.grid;
      if (watching && owns() && isDrawableGrid(grid) && (terminal.cols !== grid.cols || terminal.rows !== grid.rows)) terminal.resize(grid.cols, grid.rows);
      fullScreen = state?.isAlternateScreen === true;
      sizesAnnouncedRef.current = state?.grid !== undefined;
      // Its first output, when someone starts it, replaces this line.
      notRunningRef.current = watching && !state;
      return watching && !state ? '\x1b[90mThis tab is not running.\x1b[0m' : terminalSnapshotText(state);
    }, () => terminalRef.current === terminal && owns());
    // A full-screen app's frame was drawn for the host's size; a forced resize makes the app repaint at this one.
    if (hydrated && fullScreen && !watching && !sizeOwnerRef.current) await reportSize({ force: true });
    // The prompt is at the end of a grid taller than this screen.
    if (hydrated && sizeOwnerRef.current) containerRef.current?.scrollTo({ top: containerRef.current.scrollHeight });
    return hydrated;
  }, [adapter, panel.id, reportSize, sessionId]);

  /** Replays the terminal, and tells the host this screen shows it. A newer replay replaces an older one. */
  const showTerminal = useCallback(async (aborted: () => boolean = () => false) => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    const generation = ++snapshotGenerationRef.current;
    const owns = () => !aborted() && shownRef.current && terminalRef.current === terminal && snapshotGenerationRef.current === generation;
    try {
      if (await hydrateTerminal(terminal, owns) && owns()) setStatus({ kind: 'ready' });
    } catch (error) {
      if (owns()) {
        setStatus({ kind: 'problem', message: error instanceof Error ? error.message : 'Terminal snapshot failed; reconnect to retry.' });
        // Live output still shows behind the message, though a request failed before the host was told of this terminal.
        void adapter.setTerminalVisibility(panel.id, true, TERMINAL_VIEWER_ID).catch(() => {});
      }
    } finally {
      // Input waits on a claim until its resize is answered. One the newest replay never sent lets
      // the input go, so it never waits forever; one on its way is let go by its answer.
      if (snapshotGenerationRef.current === generation && claimSendingRef.current === 0 && claimAnsweredRef.current) {
        settleClaim(claimAnsweredRef, claimAnsweredRef.current);
      }
    }
  }, [adapter, hydrateTerminal, panel.id]);
  const showTerminalRef = useCommittedRef(showTerminal);

  /** The person tapped or typed here while another screen set the size: this one takes it back. */
  const claimTerminalSize = useCallback(() => {
    if (!sizeOwnerRef.current || claimSizeRef.current || isReadOnlyHost()) return;
    claimSizeRef.current = true;
    let settle = () => {};
    const answered = new Promise<void>(resolve => { settle = resolve; });
    claimAnsweredRef.current = { answered, settle };
    void showTerminalRef.current();
  }, [showTerminalRef]);

  const sendInput = useCallback((data: string) => {
    claimTerminalSize();
    return deliverInput(data);
  }, [claimTerminalSize, deliverInput]);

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

      const fitTerminal = () => {
        pendingFitRaf = 0;
        if (disposed || !container.isConnected) return;
        // The first report goes with the first replay.
        if (!shownRef.current || lastReportedRef.current === null) return;
        void reportSize({ onlyChanges: true }).then(followed => { if (followed) return showTerminalRef.current(); }).catch(() => {});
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
        // The terminal's own replies to programs come this way too: only a key is a use (below).
        void deliverInput(data).catch(() => {});
      });
      const keyDisposable = terminal.onKey(({ domEvent }) => { if (typesInto(domEvent)) claimTerminalSize(); });
      // A tap, not a touch: scrolling another screen's terminal leaves its size alone.
      container.addEventListener('click', claimTerminalSize);
      const ignoreTouches = followTouches(container, claimTerminalSize, () => terminal.buffer.active.type === 'alternate');

      const acknowledger = createTerminalOutputAcknowledger((bytes) => {
        if (disposed) return;
        void adapter.ackTerminalOutput(panel.id, bytes, TERMINAL_VIEWER_ID).catch(() => {});
      });

      const unsubscribe = adapter.onEvent(event => {
        if (event.channel === 'terminal:size') {
          const size = decodeOptionalBoundary(event.args[0], terminalSizeEventSchema);
          if (!size || size.panelId !== panel.id) return;
          sizeTurnRef.current += 1;
          if (!shownRef.current) return;
          const mine = size.viewerId === TERMINAL_VIEWER_ID;
          const followed = sizeOwnerRef.current;
          // Its own resize, which has already fitted the grid.
          if (mine && !followed) return;
          if (isReadOnlyHost()) {
            if (terminal.cols === size.cols && terminal.rows === size.rows) return;
          } else if (mine) followSizeOwner(null);
          else if (!followSizeOwner(size) && followed) return;
          void showTerminalRef.current();
          return;
        }
        if (event.channel !== 'terminal:output') return;
        const payload: TerminalOutputPayload | undefined = decodeOptionalBoundary(
          event.args[0],
          terminalOutputPayloadSchema,
        );
        if (!payload || payload.panelId !== panel.id) return;
        outputSeenRef.current += 1;
        if (notRunningRef.current) {
          notRunningRef.current = false;
          terminal.reset();
        }
        terminal.write(payload.output, () => {
          if (disposed) return;
          acknowledger.acknowledge(payload.output);
        });
      });

      teardown = () => {
        if (pendingFitRaf) window.cancelAnimationFrame(pendingFitRaf);
        acknowledger.dispose();
        unsubscribe();
        inputDisposable.dispose();
        keyDisposable.dispose();
        container.removeEventListener('click', claimTerminalSize);
        ignoreTouches();
        resizeObserver.disconnect();
        window.removeEventListener('resize', scheduleFit);
        window.removeEventListener('orientationchange', scheduleFit);
        visualViewport?.removeEventListener('resize', scheduleFit);
        visualViewport?.removeEventListener('scroll', scheduleFit);
        terminal.dispose();
        terminalRef.current = null;
        fitAddonRef.current = null;
        lastReportedRef.current = null;
        if (claimAnsweredRef.current) settleClaim(claimAnsweredRef, claimAnsweredRef.current);
        followSizeOwner(null);
      };

      // Shown before it was built: the effect below had no terminal to fill yet.
      if (shownRef.current) void showTerminalRef.current();
    };

    openRaf = window.requestAnimationFrame(mountTerminal);

    return () => {
      disposed = true;
      snapshotGenerationRef.current += 1;
      if (openRaf) window.cancelAnimationFrame(openRaf);
      teardown?.();
    };
  }, [adapter, panel.id, sendInput, deliverInput, claimTerminalSize, followSizeOwner, reportSize]);

  // Opening the tab, or coming back to it, fits the terminal to this screen; leaving it gives the size
  // back. The host sends a hidden terminal no output, so each return replays it.
  useEffect(() => {
    if (!shown) return;
    shownRef.current = true;
    claimSizeRef.current = true;
    void showTerminalRef.current();
    const announce = window.setInterval(() => {
      void adapter.setTerminalVisibility(panel.id, true, TERMINAL_VIEWER_ID).catch(() => {});
    }, SCREEN_ANNOUNCE_MS);
    return () => {
      shownRef.current = false;
      window.clearInterval(announce);
      void adapter.setTerminalVisibility(panel.id, false, TERMINAL_VIEWER_ID).catch(() => {});
    };
  }, [adapter, panel.id, shown, showTerminalRef]);

  const loading = status.kind === 'loading';
  // The owner's window decides a watched terminal's size. A host from before `terminal:size` says nothing when it changes.
  useEffect(() => {
    if (!readOnly || loading) return;
    const timer = window.setInterval(() => {
      const terminal = terminalRef.current;
      if (!terminal || sizesAnnouncedRef.current || !shownRef.current) return;
      void ownerGridChanged(panel.id, terminal, adapter.terminalSnapshots).then((changed) => {
        if (changed && terminalRef.current === terminal) return showTerminalRef.current();
      }).catch(() => undefined);
    }, OWNER_GRID_CHECK_MS);
    return () => window.clearInterval(timer);
  }, [adapter, loading, panel.id, readOnly, showTerminalRef]);

  useEffect(() => adapter.onRestore(async signal => {
    // A hidden tab is replayed when it is shown.
    if (!terminalRef.current || signal.aborted || !shownRef.current) return;
    setStatus({ kind: 'loading' });
    await showTerminalRef.current(() => signal.aborted);
  }), [adapter, showTerminalRef]);

  const previousConnectionStatusRef = useRef<RemotePaneConnectionStatus>(connectionStatus);
  useEffect(() => {
    const prev = previousConnectionStatusRef.current;
    previousConnectionStatusRef.current = connectionStatus;
    if (connectionStatus !== 'connected' || prev === 'connected' || !terminalRef.current || !shownRef.current) return;
    void adapter.setTerminalVisibility(panel.id, true, TERMINAL_VIEWER_ID).catch(() => {});
  }, [adapter, connectionStatus, panel.id]);

  return {
    containerRef,
    loading,
    problem: status.kind === 'problem' ? status.message : null,
    sizeOwner, claimTerminalSize,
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
