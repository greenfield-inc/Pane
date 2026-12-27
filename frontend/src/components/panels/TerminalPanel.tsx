import React, { useRef, useEffect, useLayoutEffect, useState, useCallback } from 'react';
import { API } from '../../utils/api';
import { ipcErrorCode, ipcErrorMessage } from '../../utils/ipcErrorMessage';
import { AccountSignedOutCard } from './AccountSignedOutCard';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { WebglAddon } from '@xterm/addon-webgl';
import type { WebLinksAddon } from '@xterm/addon-web-links';
import type { SerializeAddon } from '@xterm/addon-serialize';
import { useSession } from '../../contexts/SessionContext';
import { useTheme } from '../../contexts/ThemeContext';
import { TerminalPanelProps } from '../../types/panelComponents';
import { renderLog, devLog } from '../../utils/console';
import { getTerminalTheme, buildTerminalFontFamily, getMinimumContrastRatio, DEFAULT_TERMINAL_FONT_FAMILY } from '../../utils/terminalTheme';
import { isAltGrAtSign } from '../../../../shared/terminal/terminalKeyPolicy';
import { applyPaneTerminalKeyboard, createPaneTerminal } from '../../utils/paneTerminal';
import { desktopTerminalHost, useDesktopTerminalKeyboard } from '../../utils/paneTerminalDesktop';
import {
  appPasteRequest, clipboardContentFromEvent, pasteFromApp, pasteIntoTerminal, pasteTextIntoTerminal, type TerminalPasteTarget,
} from '../../utils/terminalPaste';
import { copyTerminalText, decodeOsc52Write } from '../../utils/terminalClipboard';
import { sendTerminalInput } from '../../utils/terminalInput';
import { noteSendConfirmed, terminalKeyBytes, useControllerTarget } from '../../controller/controllerTargets';
import { isReadOnlyHost, useReadOnlyHost } from '../../stores/readOnlyHostStore';
import { adoptOwnerGrid, OWNER_GRID_CHECK_MS, ownerGridChanged, proposeOwnGrid, scrollOverOwnerGrid, typesInto } from '../../utils/ownerTerminalGrid';
import { readSettledSnapshot } from '../../../../shared/remoteClient/terminalSnapshot';
import { registerRemoteTerminalRestore } from '../../utils/remoteRestoration';
import { terminalTiming } from '../../utils/terminalTiming';
import { acknowledgeTerminalOutput } from '../../utils/terminalAck';
import { FileEdit, FolderOpen } from 'lucide-react';
import { hoverTerminalLink, openTerminalLink, useTerminalLinks } from '../terminal/hooks/useTerminalLinks';
import { openPaneLink } from '../terminal/openPaneLink';
import { PANE_LINK_REGEX } from '../terminal/paneLink';
import { TerminalLinkTooltip } from '../terminal/TerminalLinkTooltip';
import { TerminalPopover, PopoverButton } from '../terminal/TerminalPopover';
import { SelectionPopover } from '../terminal/SelectionPopover';
import { useScrollSurface } from '../../hooks/useScrollSurface';
import { SearchAddon } from '@xterm/addon-search';
import { FindBar } from '../find/FindBar';
import { reportFindResult, useFindBar, type FindAdapter } from '../find/findController';
import { usePanelFind } from '../find/usePanelFind';
import { createTerminalFindAdapter, HIGHLIGHT_LIMIT } from '../terminal/terminalFindAdapter';
import { boundary, decodeOptionalBoundary } from '../../../../shared/validation/boundaryDecoder';
import { DEFAULT_TERMINAL_FONT_SIZE } from '../../../../shared/types/appearance';
import { loadTerminalCapabilities, type LoadedTerminalCapabilities } from '../../utils/terminalCapabilities';
import {
  createTerminalOutputAcknowledger, selectTerminalBracketedPasteMode, selectTerminalRestoreContent,
} from '../../utils/terminalRestore';
import { TerminalInterceptor } from '../../services/terminalInterceptor/TerminalInterceptor';
import { createAtTerminalHandler } from '../../services/terminalInterceptor/handlers/atTerminalHandler';
import { InterceptorDropdown } from '../terminal/InterceptorDropdown';
import { InterceptorToast } from '../terminal/InterceptorToast';
import { HostUploadList } from '../terminal/HostUploadList';
import { TerminalDictationLine, TerminalDictationMic, usePanelDictation } from '../dictation/DictationMic';
import { attachTerminalPaste, uploadToTerminal, useHostUploads } from '../../hooks/useHostUploads';
import { usePanelStore } from '../../stores/panelStore';
import { areKeyboardShortcutsEnabled, useConfigStore } from '../../stores/configStore';
import { keepsFocusOnActivation } from './terminalActivationFocus';
import type { InterceptorState, TerminalSuggestion } from '../../services/terminalInterceptor/types';
import { markPaneTerminalShown, markPanelOutput, startSendPrompt } from '../../utils/journeyTimings';
import { isDrawableGrid, SCREEN_ANNOUNCE_MS, terminalSizeAnswerSchema, type TerminalResizeOptions, type TerminalSizeEvent } from '../../../../shared/types/terminalSize';
import { TerminalSizeOwnerLine } from '../terminal/TerminalSizeOwnerLine';
import { onTerminalReflow } from '../../utils/terminalReflow';
import { createMaskOwnership } from '../../utils/maskOwnership';
import { markTerminalRevealed, wasTerminalRevealed } from '../../utils/revealedTerminals';
import { forgetTerminalPlace, keepTerminalPlace, lineOfPlace, placeOf, terminalPlace } from '../../utils/terminalPlaces';
import { TerminalSkeleton } from './TerminalSkeleton';
import { noteTerminalCell } from '../../utils/terminalCellSize';
import { REVEAL_MS, useSkeletonHold } from '../ui/Skeleton';
import { leaveLink } from '../links/linkPopoverState';
import { flushSync } from 'react-dom';
import '@xterm/xterm/css/xterm.css';

interface DropdownPosition {
  x: number;
  y: number;
}

// Hold the mask this long past ready so the terminal underneath finishes
// painting, and the activation's delayed refresh starts, before it is revealed.
const TERMINAL_OVERLAY_LINGER_MS = 150;
const TERMINAL_LOADING_TIMEOUT_MS = 30_000;

// The hover toolbar's buttons: a 24px target around a 16px chip.
const TERMINAL_TOOLBAR_BUTTON = 'group/toolbar-button flex h-6 w-6 items-center justify-center rounded text-text-tertiary hover:text-text-secondary transition-colors';
const TERMINAL_TOOLBAR_CHIP = 'rounded bg-surface-secondary/60 p-0.5 group-hover/toolbar-button:bg-surface-tertiary/80 transition-colors';

// Type for terminal state restoration
interface TerminalRestoreState {
  scrollbackBuffer: string | string[];
  alternateScreenBuffer?: string;
  isAlternateScreen?: boolean;
  serializedBuffer?: string;
  cursorX?: number;
  cursorY?: number;
}

/** The theme's colours; while watching, the cursor takes the background's, since xterm can't turn a focused one off. */
function shownTerminalTheme(): ReturnType<typeof getTerminalTheme> {
  const theme = getTerminalTheme();
  return isReadOnlyHost() ? { ...theme, cursor: theme.background, cursorAccent: theme.foreground } : theme;
}

const WEBGL_APP_BLUR_DETACH_DELAY_MS = 10_000;
const REFOCUS_DELAYED_REFRESH_MS = 300;
const TERMINAL_ACTIVATION_MASK_AFTER_PAINT_MS = 200;
const TERMINAL_VISIBILITY_REFRESH_MS = 60_000;
const SNAPSHOT_MIN_INTERVAL_MS = 10_000;
const MIN_VIABLE_RECT_PX = 100; // below this the container is hidden or mid-layout (Allotment minSize is 120)
// Chromium keeps at most this many live WebGL contexts per renderer process
// (Blink's kMaxGLActiveContexts) and drops the oldest past it.
const CHROMIUM_MAX_ACTIVE_WEBGL_CONTEXTS = 16;
// Hidden tabs keep at most half, leaving the rest for visible terminals (splits,
// the dock terminal) and any other WebGL canvas.
const MAX_KEPT_HIDDEN_WEBGL_RENDERERS = CHROMIUM_MAX_ACTIVE_WEBGL_CONTEXTS / 2;
// Panel id → release callback for each hidden terminal keeping its WebGL
// renderer, in the order they were hidden (oldest first).
const keptHiddenWebglRenderers = new Map<string, () => void>();

function keepHiddenWebglRenderer(panelId: string, release: () => void): void {
  keptHiddenWebglRenderers.delete(panelId);
  keptHiddenWebglRenderers.set(panelId, release);
  for (const [oldestId, releaseOldest] of keptHiddenWebglRenderers) {
    if (keptHiddenWebglRenderers.size <= MAX_KEPT_HIDDEN_WEBGL_RENDERERS) break;
    keptHiddenWebglRenderers.delete(oldestId);
    releaseOldest();
  }
}

/** Focus is in this terminal's find bar (FindBar marks itself with data-find-bar). */
function findBarHasFocus(panelId: string): boolean {
  return !!document.activeElement?.closest(`[data-find-bar="${CSS.escape(panelId)}"]`);
}
const MIN_PTY_COLS = 20;        // mirrors main-process floor
const MIN_PTY_ROWS = 5;
const NEAR_BOTTOM_THRESHOLD_ROWS = 3;
const terminalPasteImageResultSchema = boundary.object({
  filePath: boundary.string,
  imageNumber: boundary.number,
});

const TERMINAL_VISIBILITY_VIEWER_ID = getTerminalVisibilityViewerId();

function getTerminalVisibilityViewerId(): string {
  const storageKey = 'pane-terminal-visibility-viewer-id';
  try {
    const existing = window.sessionStorage.getItem(storageKey);
    if (existing) return existing;

    const next = globalThis.crypto?.randomUUID?.()
      ?? `viewer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    window.sessionStorage.setItem(storageKey, next);
    return next;
  } catch {
    return `viewer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
}

function waitForNextPaint(): Promise<void> {
  return new Promise(resolve => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });
}

/**
 * Terminal panel lifecycle — the invariants below keep hidden terminals cheap
 * and correct; break one and you get mangled buffers or replay storms.
 *
 * MOUNT (possibly hidden): keep-alive terminal tabs mount even when inactive
 * (PanelGroupView renders them behind display:none). The PTY spawns at the
 * backend default (80×30) when the container has no measurable size, and the
 * mount-time fit() is SKIPPED for containers below MIN_VIABLE_RECT_PX —
 * FitAddon has no cols floor, so fitting a 0×0 container would shrink the
 * grid to a few columns and background PTY output would parse into a
 * garbage-width buffer that xterm reflow cannot repair. A skipped mount fit
 * arms `needsFullActivationRefreshRef` so the first activation rebuilds the
 * buffer at the settled width. The same width guard applies to every other
 * grid-resizing path (resizePtyToFit, post-restore fit, font-change fit).
 *
 * HIDDEN (performance mode): the panel keeps reporting visible to main
 * (`effectiveVisible` is hard-coded true), so PTY output keeps streaming and
 * the xterm buffer stays live while display:none. Battery saver instead
 * reports hidden — main stops renderer delivery — so its buffer genuinely
 * goes stale while inactive.
 *
 * ACTIVATION (tab shown and window focused — `activationVisible`): initial
 * construction, remounts/session switches, battery saver, and manual Refresh
 * run the full masked reset+replay from
 * `terminal:getState` (`handleRefreshTerminal`). A narrowly eligible same-
 * session hot activation may instead preserve the continuously updated mounted
 * xterm and perform fit/reconcile/refresh: masked when fitting would change the
 * grid (container or cell size changed while hidden), unmasked when it would not
 * (there is then no refit to hide). This is intentionally gated:
 * two shipped attempts to broadly lighten activation — a fit+repaint activation
 * (v2.4.11) and keep-alive WebGL contexts with an atlas clear (v2.4.14) —
 * produced ghosted rows and garbage-glyph atlas corruption (xterm terminals
 * with the same font/theme SHARE a texture atlas; clearing it from one terminal
 * poisons the others). Performance mode keeps both WebGL and the continuously
 * fed xterm buffer valid through a window blur of any duration, so refocus takes
 * the light silent `repaintTerminal` path. A delayed backstop re-runs the chosen
 * depth once (REFOCUS_DELAYED_REFRESH_MS).
 *
 * WEBGL: one context per visible terminal, plus one per hidden hot-eligible
 * terminal in performance mode, which keeps its renderer so re-showing it needs
 * no new context (whose first frame flashed blank). At most
 * MAX_KEPT_HIDDEN_WEBGL_RENDERERS are kept; past that the oldest hidden one is
 * released and its next activation stays masked. Other panel hides detach
 * immediately. A context the browser reclaims takes the existing context-loss
 * DOM fallback. Performance mode keeps it attached through app blur; battery saver
 * detaches it after WEBGL_APP_BLUR_DETACH_DELAY_MS and takes its existing full
 * recovery because output was gated. Re-attach paints via a refresh deferred
 * past the next frame — same-task refreshes can hit an uncomposited canvas.
 * Context loss keeps its existing DOM-renderer fallback. Never call
 * `clearTextureAtlas()` here: the atlas is shared across terminals.
 *
 * SIZE: several screens can show one terminal, and main keeps which one sets its
 * size: the one the person last used (`terminalSizeOwners.ts`). `resizePtyToFit`
 * always reports this window's fitted size; only a claim takes the terminal, and
 * the person makes one by activating the tab, clicking or typing here. While
 * another screen owns it, this grid is drawn at that screen's size, a line at the
 * bottom says so, and every change of size is a masked full refresh. Never claim
 * from an observer, a timer or a reconnect: the terminal would jump back from the
 * phone in the person's hand.
 *
 * PERSISTENCE: main owns the raw scrollback log plus a headless emulator that
 * renders every PTY byte; the renderer serializes a formatting-preserving
 * snapshot on hide (throttled to SNAPSHOT_MIN_INTERVAL_MS) and on unmount,
 * used only for app-restart restore. Live normal-buffer restores replay main's
 * rendered emulator serialization (duplicate-free by construction); the raw
 * append log remains for snapshot/scrollback readers.
 *
 * UNMOUNT (session switch / panel close): serialize a final snapshot, then
 * dispose WebGL, addons, and the xterm instance. Remounts restore from
 * `terminal:getState` (capped payload) and replay once into a fresh xterm.
 * One left scrolled up is put back on the rows it showed as that replay ends,
 * under the same mask, and each later replay keeps the rows on screen
 * (terminalPlaces.ts).
 * This differs intentionally from terminal clients that retain every renderer
 * and its DOM node for every session: Pane bounds renderer memory, listeners,
 * WebGL resources, and duplicate output parsing to the mounted top-level Pane
 * session. Tool tabs inside that session are still kept mounted as described
 * above. The main-process PTY and headless emulator remain authoritative, so
 * background agents keep running and local-control screen reads remain correct
 * without a renderer per session. The tradeoff is that remounting exposes
 * foreground-TUI redraw assumptions hidden by retained-DOM designs. Restoring
 * cells recreates terminal state but cannot make the application recompute its
 * layout, which is why the alternate-screen activation path finishes with a
 * forced resize: main toggles the PTY rows once (renderer grid untouched) so
 * the app gets a real SIGWINCH and repaints. The normal-buffer path deliberately does
 * NOT force one: the emulator serialization is already the exact current
 * screen, and forced width transitions made normal-buffer TUIs (Claude Code)
 * re-render their transcript tail — duplicating scrollback on every
 * activation once content overflowed the viewport.
 */
const TerminalPanel: React.FC<TerminalPanelProps> = React.memo(({ panel, isActive, autoFocus = true }) => {
  renderLog('[TerminalPanel] Component rendering, panel:', panel.id, 'isActive:', isActive);
  
  // All hooks must be called at the top level, before any conditional returns
  const terminalRef = useRef<HTMLDivElement>(null);
  const xtermRef = useRef<Terminal | null>(null);
  // Async initialization must publish the instance reactively so terminal hooks subscribe immediately.
  const [terminalInstance, setTerminalInstance] = useState<Terminal | null>(null);
  const [terminalFontObservation, setTerminalFontObservation] = useState<string>();
  const fitAddonRef = useRef<FitAddon | null>(null);
  const webglAddonRef = useRef<WebglAddon | null>(null);
  const webLinksAddonRef = useRef<WebLinksAddon | null>(null);
  const paneLinksAddonRef = useRef<WebLinksAddon | null>(null);
  const serializeAddonRef = useRef<SerializeAddon | null>(null);
  // Restored output still being parsed. OSC 52 copies in it are history, not new copies.
  const pendingReplayWritesRef = useRef(0);
  // Unicode 11 widths and the inline-image protocols, shared with every other
  // renderer of the same PTY. See `terminalCapabilities`.
  const capabilitiesRef = useRef<LoadedTerminalCapabilities | null>(null);
  const isActiveRef = useRef(isActive);
  const pasteFilesRef = useRef<((files: File[]) => void) | null>(null);
  /** Pastes text into this terminal as a paste event's text is (terminalPaste.ts). */
  const pasteTextRef = useRef<((text: string) => void) | null>(null);
  const hostUploads = useHostUploads(panel.id);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const isNearBottomRef = useRef(true); // Track if user is scrolled near the bottom
  const [showScrollDown, setShowScrollDown] = useState(false); // Show jump-to-bottom pill
  const tuiActiveRef = useRef(false);
  const findOpen = useFindBar(panel.id).open;
  const findOpenRef = useRef(findOpen);
  useLayoutEffect(() => {
    findOpenRef.current = findOpen;
  }, [findOpen]);
  // The find target's root: focus or clicks anywhere in this terminal route Cmd/Ctrl+F here.
  const findRootRef = useRef<HTMLDivElement | null>(null);
  const scrollLineRemainderRef = useRef(0);
  const [isInitialized, setIsInitialized] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  // Every task that covers the terminal holds its own claim on the mask; the
  // mask lifts when the last one lets go, so a late task never uncovers a newer one.
  const [refreshMask] = useState(() => createMaskOwnership(setIsRefreshing));
  const [initError, setInitError] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [initAttempt, setInitAttempt] = useState(0);
  const [interceptorState, setInterceptorState] = useState<InterceptorState | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [windowFocused, setWindowFocused] = useState(true);
  const interceptorRef = useRef<TerminalInterceptor | null>(null);
  const skipNextInterceptRef = useRef(false); // set by AltGr @ detection
  const terminalPowerMode = useConfigStore((state) => state.config?.terminalPowerMode ?? 'performance');
  const keyboardShortcutsEnabled = useConfigStore((state) => areKeyboardShortcutsEnabled(state.config));
  const keyboardShortcutsEnabledRef = useRef(keyboardShortcutsEnabled);
  const terminalKeyboard = useDesktopTerminalKeyboard();
  const terminalKeyboardRef = useRef(terminalKeyboard);
  const useBatterySaverTerminalVisibility = terminalPowerMode === 'batterySaver';
  const panelVisible = isActive;
  const effectiveVisible = useBatterySaverTerminalVisibility ? panelVisible && windowFocused : true;
  // Drives the shared activation refresh: fires on tab activation and window
  // refocus in both power modes (effectiveVisible is hard-coded true in
  // performance mode, so it cannot serve this role).
  const activationVisible = panelVisible && windowFocused;
  // What had focus when the terminal was last shown: its activation can end after the person moved on.
  const focusWhenShownRef = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (activationVisible) focusWhenShownRef.current = document.activeElement;
  }, [activationVisible]);
  // True when the next activation needs the full reset+replay path: initial
  // mount/remount, an ineligible panel hide/show, or battery saver gating PTY
  // output while inactive. Performance-mode app blur never arms this flag:
  // both the renderer and buffer remain valid and refocus silently repaints.
  // This full refresh on activation is LOAD-BEARING for paint correctness: two
  // attempts to replace it with a light repaint (v2.4.11) and with keep-alive
  // WebGL contexts (v2.4.14) shipped ghosted rows and texture-atlas corruption.
  // Do not remove it from the retained triggers without an offline repro of
  // the renderer-swap artifacts.
  const needsFullActivationRefreshRef = useRef(true);
  // Fast activation is only safe after this exact mounted xterm has completed a
  // full refresh and has remained on the ungated performance-mode output path.
  // A fresh mount starts false so it cannot skip its initial reset/replay.
  const hotActivationEligibleRef = useRef(false);
  const hotActivationPendingRef = useRef(false);
  // The WebGL renderer kept while hidden is gone (released for the cap, or its
  // context was lost), so the next activation attaches a new context and must
  // stay masked.
  const keptWebglReleasedRef = useRef(false);
  const [webglAllowed, setWebglAllowed] = useState(panelVisible);
  const blurDetachTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Read CLI state from persisted panel state (handles remount case)
  const terminalState = decodeOptionalBoundary(panel.state?.customState, boundary.object({
    isCliPanel: boundary.optional(boundary.boolean),
    isCliReady: boundary.optional(boundary.boolean),
  }));
  const isCliPanel = !!terminalState?.isCliPanel;
  const [isCliReady, setIsCliReady] = useState(!!terminalState?.isCliReady);
  const isRemoteMode = useConfigStore((state) => state.config?.remoteDaemon?.client.mode === 'remote');
  const readOnly = useReadOnlyHost();
  /** The screen that sets this terminal's size while it isn't this window; null when it is. */
  const [sizeOwner, setSizeOwner] = useState<Pick<TerminalSizeEvent, 'cols' | 'rows' | 'label'> | null>(null);
  const sizeOwnerRef = useRef(sizeOwner);
  /** The person just used this terminal here, so the next resize takes its size. */
  const claimSizeRef = useRef(false);
  /** The host announces every size, so a watched terminal needn't ask for it. */
  const sizesAnnouncedRef = useRef(false);
  /** A watched tab that isn't running shows one line saying so. */
  const notRunningRef = useRef(false);
  const isCliPanelRef = useRef(isCliPanel);
  // The toolbar's mic; its words show on the bottom line, then are pasted at the prompt (the controller target below).
  const dictation = usePanelDictation(panel.id, false);
  /** Input that Pane sends itself, past the terminal's own: the @ picker still has to know what is on the line. */
  const sendOwnInput = useCallback((data: string) => {
    interceptorRef.current?.noteSentByPane(data);
    sendTerminalInput(panel.id, data);
  }, [panel.id]);
  // Dictation, Send (Y), a game controller's key pad and jump to bottom (frontend/src/controller).
  useControllerTarget(terminalRef, {
    panelId: panel.id,
    kind: 'terminal',
    insertText: text => {
      // Its Pane has left the screen, and this screen's terminal with it: the words go to the agent's input line all the same.
      if (!pasteTextRef.current) {
        sendTerminalInput(panel.id, text);
        return;
      }
      claimTerminalSize();
      pasteTextRef.current(text);
    },
    send: () => {
      claimTerminalSize();
      sendOwnInput('\r');
      noteSendConfirmed(panel.id);
    },
    sendsOnStop: () => isCliPanel,
    jumpToBottom: () => xtermRef.current?.scrollToBottom(),
    pressKey: key => {
      claimTerminalSize();
      sendOwnInput(terminalKeyBytes(key, xtermRef.current?.modes.applicationCursorKeysMode ?? false));
    },
  });

  // ptyId for the current PTY behind this panel, delivered via
  // `terminal:ptyReady` when spawned through the ptyHost UtilityProcess.
  // Null under the legacy `pty.spawn` path. Re-fires with a new value on
  // auto-reattach after a supervisor restart. A ref so the ack-flush closure
  // (captured inside the init effect) reads the current value.
  const currentPtyIdRef = useRef<string | null>(null);

  // Sync isCliReady from panel prop when it changes (e.g. backend persisted isCliReady
  // before this component subscribed to the IPC event, or panel state was updated externally)
  useEffect(() => {
    isCliPanelRef.current = isCliPanel;
  }, [isCliPanel]);

  useEffect(() => {
    keyboardShortcutsEnabledRef.current = keyboardShortcutsEnabled;
  }, [keyboardShortcutsEnabled]);

  // xterm reads its keyboard options per key event, so a changed setting
  // takes effect on the live terminal with no restart.
  useEffect(() => {
    terminalKeyboardRef.current = terminalKeyboard;
    const terminal = xtermRef.current;
    if (!terminal) return;
    applyPaneTerminalKeyboard(terminal, terminalKeyboard);
  }, [terminalKeyboard]);

  // A read-only host takes no input: keys, pastes and query answers stop here, and no cursor invites them.
  useEffect(() => {
    const terminal = xtermRef.current;
    if (!terminal) return;
    terminal.options.disableStdin = readOnly;
    terminal.options.cursorInactiveStyle = readOnly ? 'none' : 'outline';
    terminal.options.theme = shownTerminalTheme();
  }, [readOnly]);

  const terminalScrollSurfaceRef = useScrollSurface<HTMLDivElement>({
    id: `terminal:${panel.id}`,
    sessionId: panel.sessionId,
    enabled: isActive,
    priority: autoFocus ? 100 : 20,
    scrollByLines: (lines) => {
      const terminal = xtermRef.current;
      if (!terminal) return;
      if (
        scrollLineRemainderRef.current !== 0
        && Math.sign(scrollLineRemainderRef.current) !== Math.sign(lines)
      ) {
        scrollLineRemainderRef.current = 0;
      }
      const total = scrollLineRemainderRef.current + lines;
      const wholeLines = total > 0 ? Math.floor(total) : Math.ceil(total);
      scrollLineRemainderRef.current = total - wholeLines;
      if (wholeLines !== 0) terminal.scrollLines(wholeLines);
    },
    scrollPage: direction => xtermRef.current?.scrollPages(direction),
    focus: () => xtermRef.current?.focus(),
  });

  useEffect(() => {
    if (terminalState?.isCliReady && !isCliReady) {
      setIsCliReady(true);
    }
  }, [terminalState?.isCliReady, isCliReady]);

  // Loading-mask visibility: show immediately when any loading state is
  // active, hide only after a short linger so the terminal underneath has
  // finished painting before the mask lifts.
  const overlayActive = !isInitialized || isRefreshing || (isCliPanel && !isCliReady && !readOnly);
  useEffect(() => {
    if (!overlayActive) {
      setInitError(null);
      return;
    }
    const timeout = setTimeout(() => {
      // Keep a reported failure: it says why loading stopped and what to do next.
      setInitError(current => current ?? 'Terminal loading timed out. Check the host connection and retry.');
    }, TERMINAL_LOADING_TIMEOUT_MS);
    return () => clearTimeout(timeout);
  }, [overlayActive, initAttempt]);
  const [overlayVisible, setOverlayVisible] = useState(true);
  // Until a terminal is first revealed, its mask carries the loading skeleton
  // (held so it never blinks). A terminal this window revealed before, in this
  // mount or an earlier one, is cached content: its masks stay plain. A retry,
  // or a dock instance reused for another panel, loads afresh.
  const loadKey = `${panel.id}:${initAttempt}`;
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const revealed = revealedKey === loadKey || (initAttempt === 0 && wasTerminalRevealed(panel.id));
  const firstLoad = useSkeletonHold(overlayActive && !revealed, panel.sessionId);
  const maskHeld = overlayActive || firstLoad.holding;
  // A skeleton the person saw stays up until the mask lifts, then fades out
  // over the painted terminal; a fast load just appears.
  const skeletonSeen = firstLoad.seen;
  const [maskFading, setMaskFading] = useState(false);
  // When the terminal became ready: a skeleton's hold counts toward the linger.
  const readyAt = useRef(0);
  useEffect(() => {
    if (!overlayActive) readyAt.current = performance.now();
  }, [overlayActive]);
  useEffect(() => {
    if (maskHeld) {
      setOverlayVisible(true);
      setMaskFading(false);
      return;
    }
    let fadeTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      setMaskFading(false);
      setOverlayVisible(false);
      setRevealedKey(loadKey);
      markTerminalRevealed(panel.id, panel.sessionId);
      const terminal = xtermRef.current;
      const screen = terminalRef.current?.querySelector('.xterm-screen');
      if (terminal && screen) noteTerminalCell(terminal, screen);
      markPaneTerminalShown(panel.sessionId);
    };
    const lift = () => {
      // Only a first load's skeleton fades, and only where animations run; a refit's plain mask just lifts.
      const still = matchMedia('(prefers-reduced-motion: reduce)').matches
        || document.documentElement.classList.contains('window-blurred')
        || document.documentElement.classList.contains('window-hidden');
      if (revealed || !skeletonSeen || still) { finish(); return; }
      setMaskFading(true);
      fadeTimer = setTimeout(finish, REVEAL_MS);
    };
    // The mask lingers past ready (a skeleton's hold counts toward it), so the
    // activation's delayed full refresh starts behind it, then lifts or fades.
    const linger = Math.max(0, readyAt.current + TERMINAL_OVERLAY_LINGER_MS - performance.now());
    const lingerTimer = setTimeout(lift, linger);
    return () => { clearTimeout(lingerTimer); clearTimeout(fadeTimer); };
  }, [maskHeld, loadKey, skeletonSeen, revealed, panel.id, panel.sessionId]);

  // Listen for cliReady event (only for CLI panels that aren't already ready)
  useEffect(() => {
    if (!isCliPanel || isCliReady) return;
    const cleanup = window.electronAPI.events.onTerminalCliReady((data) => {
      if (data.panelId === panel.id) {
        setIsCliReady(true);
      }
    });
    return cleanup;
  }, [panel.id, isCliPanel, isCliReady]);

  // Listen for the ptyHost ptyId assignment. The main process fires this
  // once per spawn when the `usePtyHost` setting is on; fires again on auto-reattach
  // after a supervisor restart with a new ptyId. A remote host's ptyHost is not
  // behind this window's port, so remote terminals keep acking over `terminal:ack`.
  useEffect(() => {
    const cleanup = window.electronAPI.events.onTerminalPtyReady((data) => {
      if (data.panelId === panel.id) {
        currentPtyIdRef.current = isRemoteMode ? null : data.ptyId;
      }
    });
    return cleanup;
  }, [panel.id, isRemoteMode]);

  // Get session data from context using the safe hook
  const sessionContext = useSession();
  const sessionId = sessionContext?.sessionId;
  const workingDirectory = sessionContext?.workingDirectory;
  const { themeRevision, highContrast } = useTheme();
  
  if (sessionContext) {
    devLog.debug('[TerminalPanel] Session context:', sessionContext);
  } else {
    devLog.error('[TerminalPanel] No session context available');
  }

  // Keep isActiveRef in sync with isActive prop
  useEffect(() => {
    isActiveRef.current = panelVisible;
  }, [panelVisible]);

  useEffect(() => {
    let disposed = false;
    window.electronAPI.window?.isFocused?.()
      .then((focused) => {
        if (!disposed) setWindowFocused(focused);
      })
      .catch(() => {
        // Default to focused if the focus query is unavailable.
      });

    const cleanup = window.electronAPI.events.onWindowFocusChanged((focused) => {
      setWindowFocused(focused);
    });

    return () => {
      disposed = true;
      cleanup();
    };
  }, []);

  const forwardToMainLog = useCallback((level: 'info' | 'warn', message: string) => {
    try {
      window.electronAPI.invoke('console:log', {
        level,
        args: [message],
        timestamp: new Date().toISOString(),
        source: 'renderer',
        toMainLog: true,
      });
    } catch {
      // IPC failure shouldn't break terminal lifecycle work.
    }
  }, []);

  const loadWebglRenderer = useCallback(async (terminal: Terminal, isDisposed: () => boolean, reason = 'visible') => {
    if (webglAddonRef.current) return;
    try {
      const { WebglAddon: WebglAddonImpl } = await import('@xterm/addon-webgl');
      if (isDisposed() || webglAddonRef.current) return;
      const addon = new WebglAddonImpl();
      addon.onContextLoss(() => {
        console.warn('[TerminalPanel] WebGL context lost for panel', panel.id, ', falling back to DOM renderer');
        forwardToMainLog('warn', `[TerminalPanel] WebGL context lost for panel ${panel.id}, falling back to DOM renderer`);
        try { addon.dispose(); } catch { /* already disposed */ }
        webglAddonRef.current = null;
        if (!isActiveRef.current) {
          keptWebglReleasedRef.current = true;
          keptHiddenWebglRenderers.delete(panel.id);
        }
        // Defense-in-depth: force a redraw on the restored DOM renderer.
        const fallbackTerminal = xtermRef.current;
        if (fallbackTerminal && fallbackTerminal.rows > 0) {
          fallbackTerminal.refresh(0, fallbackTerminal.rows - 1);
        }
      });
      terminal.loadAddon(addon);
      webglAddonRef.current = addon;
      // xterm's activate() only swaps the renderer via setRenderer with no full
      // row refresh, so force a redraw on the freshly attached WebGL renderer —
      // deferred past the next paint: refreshing in the same task can hit an
      // uncomposited canvas on blur→refocus reattach.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (webglAddonRef.current !== addon) return;
        if (terminal.rows > 0) terminal.refresh(0, terminal.rows - 1);
      }));
      devLog.debug('[TerminalPanel] WebGL renderer loaded for panel', panel.id);
      forwardToMainLog('info', `[TerminalPanel] WebGL renderer loaded for panel ${panel.id} reason=${reason}`);
    } catch (e) {
      console.warn('[TerminalPanel] WebGL renderer failed for panel', panel.id, ', using DOM renderer:', e);
      forwardToMainLog('warn', `[TerminalPanel] WebGL renderer failed for panel ${panel.id}, using DOM renderer: ${e instanceof Error ? e.message : String(e)}`);
      webglAddonRef.current = null;
    }
  }, [forwardToMainLog, panel.id]);

  const disposeWebglRenderer = useCallback((reason = 'hidden') => {
    if (!webglAddonRef.current) return;
    try { webglAddonRef.current.dispose(); } catch { /* ignore */ }
    webglAddonRef.current = null;
    forwardToMainLog('info', `[TerminalPanel] WebGL renderer detached for panel ${panel.id} reason=${reason}`);
  }, [forwardToMainLog, panel.id]);

  // Replaces the old 30 s snapshot interval: fire once on active-to-inactive
  // transitions (tab switches / panel hides), throttled so rapid tab flips
  // don't do a full buffer walk + IPC each time. The dispose-time snapshot in
  // the terminal init effect stays as a backstop for full unmount.
  const wasActiveRef = useRef(panelVisible);
  const lastSnapshotAtRef = useRef(0);
  useEffect(() => {
    const wasActive = wasActiveRef.current;
    wasActiveRef.current = panelVisible;
    if (wasActive && !panelVisible && serializeAddonRef.current && !isReadOnlyHost()) {
      if (Date.now() - lastSnapshotAtRef.current < SNAPSHOT_MIN_INTERVAL_MS) return;
      try {
        const serialized = serializeAddonRef.current.serialize();
        window.electronAPI.invoke('terminal:saveSnapshot', panel.id, serialized);
        lastSnapshotAtRef.current = Date.now();
      } catch {
        // xterm buffer in a bad state — not worth surfacing
      }
    }
  }, [panelVisible, panel.id]);

  // Tell main when this panel's visibility changes so PTY output cadence
  // can drop to 250 ms while hidden and snap back to 32 ms when shown.
  // Gate on isInitialized so panels that mount inactive (hidden background
  // sessions) actually deliver the signal — main's no-op-on-missing guard
  // would drop it otherwise. isInitialized in deps ensures re-fire with the
  // current isActive the moment the PTY exists.
  useEffect(() => {
    if (!isInitialized) return;
    window.electronAPI.invoke('terminal:setVisibility', panel.id, effectiveVisible, TERMINAL_VISIBILITY_VIEWER_ID);

    if (!effectiveVisible) {
      hotActivationEligibleRef.current = false;
      hotActivationPendingRef.current = false;
      return;
    }
    const refreshTimer = setInterval(() => {
      window.electronAPI.invoke('terminal:setVisibility', panel.id, true, TERMINAL_VISIBILITY_VIEWER_ID);
    }, isRemoteMode ? SCREEN_ANNOUNCE_MS : TERMINAL_VISIBILITY_REFRESH_MS);

    return () => clearInterval(refreshTimer);
  }, [effectiveVisible, panel.id, isInitialized, isRemoteMode]);

  // WebGL policy: a hide that will take a hot activation keeps WebGL (up to
  // MAX_KEPT_HIDDEN_WEBGL_RENDERERS); other hides detach immediately. App blur
  // keeps WebGL attached in performance mode; battery saver detaches after the delay because its
  // gated output already requires full recovery on refocus.
  useEffect(() => {
    if (blurDetachTimerRef.current) {
      clearTimeout(blurDetachTimerRef.current);
      blurDetachTimerRef.current = null;
    }

    if (!panelVisible) {
      // Capture eligibility before deciding whether to keep WebGL. The xterm
      // remains mounted and performance mode continues delivering output while
      // this panel is hidden.
      hotActivationPendingRef.current = hotActivationEligibleRef.current && !useBatterySaverTerminalVisibility;
      if (!hotActivationPendingRef.current) {
        needsFullActivationRefreshRef.current = true;
      }
      // A hot-eligible panel keeps its WebGL renderer while hidden: xterm pauses
      // rendering for a display:none terminal, and showing it again then needs no
      // new context, whose first frame would otherwise flash blank (#1290).
      if (hotActivationPendingRef.current) {
        // Register only on the hide itself: a re-run while hidden (app blur or
        // refocus) must not move this tab to newest or re-register a released one.
        if (keptWebglReleasedRef.current || keptHiddenWebglRenderers.has(panel.id)) return;
        keepHiddenWebglRenderer(panel.id, () => {
          keptWebglReleasedRef.current = true;
          disposeWebglRenderer('hidden-renderer-cap');
        });
        return;
      }
      keptHiddenWebglRenderers.delete(panel.id);
      setWebglAllowed(false);
      disposeWebglRenderer('panel-hidden');
      return;
    }

    if (windowFocused) {
      setWebglAllowed(true);
      return;
    }

    setWebglAllowed(true);
    if (!useBatterySaverTerminalVisibility) return;

    // Battery saver retains the delayed resource-saving detach. Its visibility
    // gate and activation effect already arm full recovery, so do not mutate the
    // full/hot activation refs here.
    blurDetachTimerRef.current = setTimeout(() => {
      blurDetachTimerRef.current = null;
      setWebglAllowed(false);
      disposeWebglRenderer('app-blur-timeout');
    }, WEBGL_APP_BLUR_DETACH_DELAY_MS);

    return () => {
      if (blurDetachTimerRef.current) {
        clearTimeout(blurDetachTimerRef.current);
        blurDetachTimerRef.current = null;
      }
    };
  }, [panelVisible, windowFocused, useBatterySaverTerminalVisibility, disposeWebglRenderer, panel.id]);

  // A shown tab leaves the kept set in the layout phase, before any passive
  // effect in the same commit: a tab hidden by this switch registers its keep
  // there and could otherwise evict the tab now on screen.
  useLayoutEffect(() => {
    if (panelVisible) keptHiddenWebglRenderers.delete(panel.id);
  }, [panelVisible, panel.id]);

  useEffect(() => () => {
    keptHiddenWebglRenderers.delete(panel.id);
  }, [panel.id]);

  useEffect(() => {
    if (!isInitialized || !xtermRef.current) return;
    if (!webglAllowed) {
      disposeWebglRenderer(panelVisible ? 'webgl-not-allowed' : 'panel-hidden');
      return;
    }
    // Hidden with WebGL still allowed: the policy effect kept this renderer.
    if (!panelVisible) return;

    let disposed = false;
    // short-app-blur means the renderer attached while the window was blurred
    // (for example, mount or context-loss recovery), not that blur is time-limited.
    void loadWebglRenderer(xtermRef.current, () => disposed, windowFocused ? 'visible' : 'short-app-blur');
    return () => {
      disposed = true;
    };
  }, [webglAllowed, panelVisible, windowFocused, isInitialized, disposeWebglRenderer, loadWebglRenderer]);

  const handleClipboardError = useCallback(() => {
    console.error('[TerminalPanel] Failed to copy selection to clipboard');
    setToastMessage('Failed to copy terminal text');
  }, []);

  // Terminal link handling hook
  const {
    onMouseMove,
    tooltip,
    filePopover,
    selectionPopover,
    handleOpenInEditor,
    handleOpenInBrowser,
    handleShowInExplorer,
    pathContext,
    closeFilePopover,
    closeSelectionPopover,
  } = useTerminalLinks(terminalInstance, {
    workingDirectory: workingDirectory || '',
    sessionId: sessionId || panel.sessionId,
    onCopyError: handleClipboardError,
    // Find selects each match; that is not a selection to offer copying.
    suppressSelectionPopover: () => findOpenRef.current,
  });

  // Pane find (Cmd/Ctrl+F): highlights from @xterm/addon-search, the bar
  // and key routing from components/find. The addon re-searches on new output
  // and after the activation replay, so highlights and the count stay current.
  const [findAdapter, setFindAdapter] = useState<FindAdapter | null>(null);
  useEffect(() => {
    if (!terminalInstance) return;
    const searchAddon = new SearchAddon({ highlightLimit: HIGHLIGHT_LIMIT });
    terminalInstance.loadAddon(searchAddon);
    const adapter = createTerminalFindAdapter({
      terminal: terminalInstance,
      search: searchAddon,
      report: (result) => reportFindResult(panel.id, result),
    });
    setFindAdapter(adapter);
    return () => {
      setFindAdapter(null);
      adapter.dispose();
      searchAddon.dispose();
    };
  }, [terminalInstance, panel.id]);
  usePanelFind(panel.id, findRootRef, findAdapter);
  const setTerminalSurfaceRef = useCallback((element: HTMLDivElement | null) => {
    findRootRef.current = element;
    terminalScrollSurfaceRef(element);
  }, [terminalScrollSurfaceRef]);

  /** Chunks of output drawn so far, so a refresh can tell that some arrived while it read the snapshot. */
  const outputSeenRef = useRef(0);

  // On screen, focused or not: a window on another monitor shows a phone's takeover too.
  const panelVisibleRef = useRef(panelVisible);
  useLayoutEffect(() => {
    panelVisibleRef.current = panelVisible;
  }, [panelVisible]);

  /**
   * Mask claims taken for a size change, each let go once its replay has painted (`redrawAtNewSize`).
   * Taken before the grid changes, so the overlay covers the refit, not only the replay after it.
   */
  const sizeChangeMasksRef = useRef<Array<() => void>>([]);
  const maskSizeChange = useCallback(() => {
    if (!panelVisibleRef.current) return;
    flushSync(() => {
      sizeChangeMasksRef.current.push(refreshMask.acquire());
      setOverlayVisible(true);
    });
  }, [refreshMask]);
  const unmaskSizeChanges = useCallback(() => {
    for (const release of sizeChangeMasksRef.current.splice(0)) release();
  }, []);

  /**
   * Draws at another screen's size, or with null gets ready to fit this window again. True when the
   * grid changed, and then the caller replays it (`redrawAtNewSize`), which lifts the mask taken here.
   */
  const followSizeOwner = useCallback((owner: Pick<TerminalSizeEvent, 'cols' | 'rows' | 'label'> | null): boolean => {
    sizeOwnerRef.current = owner;
    setSizeOwner(owner);
    scrollOverOwnerGrid(terminalRef.current, owner !== null);
    const terminal = xtermRef.current;
    if (!owner || !terminal || (terminal.cols === owner.cols && terminal.rows === owner.rows)) return false;
    if (!refreshMask.held) maskSizeChange();
    terminal.resize(owner.cols, owner.rows);
    return true;
  }, [maskSizeChange, refreshMask]);

  /**
   * Reports this window's fitted size, and fits the grid unless another screen sets the size.
   * True when the grid changed to another screen's size, so what it shows must be replayed.
   */
  const resizePtyToFit = useCallback(async (force = false): Promise<boolean> => {
    if (!fitAddonRef.current || !terminalRef.current) return false;
    // Guard before fit(): the renderer grid is the damage point, not just the IPC.
    // Width only: wrap junk is a cols problem, and a stacked pane at Allotment's
    // 120px minSize minus tab-bar chrome leaves a legitimately <100px-tall container.
    const rect = terminalRef.current.getBoundingClientRect();
    if (rect.width < MIN_VIABLE_RECT_PX) return false;
    const terminal = xtermRef.current;
    const prevCols = terminal?.cols;
    const prevRows = terminal?.rows;
    if (isReadOnlyHost()) {
      if (terminal && await adoptOwnerGrid(panel.id, terminal) && terminal.rows > 0) terminal.refresh(0, terminal.rows - 1);
      return false;
    }
    const claim = claimSizeRef.current;
    claimSizeRef.current = false;
    if (claim && sizeOwnerRef.current) followSizeOwner(null);
    if (!sizeOwnerRef.current) fitAddonRef.current.fit();
    const dimensions = sizeOwnerRef.current
      ? proposeOwnGrid(terminalRef.current, fitAddonRef.current, isNearBottomRef.current)
      : fitAddonRef.current.proposeDimensions();
    if (
      !dimensions ||
      !Number.isInteger(dimensions.cols) || !Number.isInteger(dimensions.rows) ||
      dimensions.cols < MIN_PTY_COLS || dimensions.rows < MIN_PTY_ROWS
    ) {
      return false;
    }

    // A dims change invalidates the renderer's cached rows; repaint the whole
    // grid so WebGL never shows cells from the previous geometry.
    if (terminal && (terminal.cols !== prevCols || terminal.rows !== prevRows) && terminal.rows > 0) {
      terminal.refresh(0, terminal.rows - 1);
    }

    // The renderer grid always stays at the fitted size. A forced redraw is a
    // main-side concern: main toggles the PTY through a one-row transition so
    // the foreground app receives a real SIGWINCH, and its intermediate frame
    // is overwritten by the final repaint. Doing the round trip here as well
    // used to stack up to four SIGWINCHes per activation.
    const options: TerminalResizeOptions = { force, claim, viewerId: TERMINAL_VISIBILITY_VIEWER_ID };
    const answer = decodeOptionalBoundary(
      await window.electronAPI.invoke('terminal:resize', panel.id, dimensions.cols, dimensions.rows, options),
      terminalSizeAnswerSchema,
    );
    // An older host answers nothing: there, every resize is applied.
    if (!answer || xtermRef.current !== terminal) return false;
    return followSizeOwner(answer.owned ? null : answer);
  }, [panel.id, followSizeOwner]);

  // The terminal instance lives for the lifetime of a panel. Event handlers installed
  // during initialization read changing session/config values through this ref so those
  // changes do not tear down and recreate xterm or its PTY connection.
  const terminalRuntimeRef = useRef({
    handleClipboardError,
    highContrast,
    isRemoteMode,
    panelSessionId: panel.sessionId,
    resizePtyToFit,
    sessionId,
    workingDirectory,
  });
  useEffect(() => {
    terminalRuntimeRef.current = {
      handleClipboardError,
      highContrast,
      isRemoteMode,
      panelSessionId: panel.sessionId,
      resizePtyToFit,
      sessionId,
      workingDirectory,
    };
  }, [handleClipboardError, highContrast, isRemoteMode, panel.sessionId, resizePtyToFit, sessionId, workingDirectory]);

  // Full-depth refresh: normal buffers reset+replay main's rendered emulator
  // serialization at the settled width; alternate buffers preserve their live
  // model and end with a forced PTY resize so the fullscreen app redraws. The
  // normal-buffer path must NOT force a PTY resize: the serialized snapshot is
  // already the exact current screen, and a forced width transition makes
  // normal-buffer TUIs (Claude Code) re-render their transcript tail — when
  // that content overflows the viewport the re-render scrolls, appending a
  // duplicate copy to scrollback on every activation. Runs on initial
  // construction, remount/session switch, battery-saver activation, and manual
  // Refresh. Eligible same-session hot
  // activations use reconcileMountedTerminal instead and never enter this
  // function.
  const refreshTerminalNow = useCallback(async () => {
    const terminal = xtermRef.current;
    if (!terminal) return;
    // Entry guard: never reset+replay into a tiny/unsettled container (width only,
    // matching resizePtyToFit: height-constrained panes are legitimate layouts)
    const rect = terminalRef.current?.getBoundingClientRect();
    if (!rect || rect.width < MIN_VIABLE_RECT_PX) return;
    try {
      const scrollSnapshot = (() => {
        const buffer = terminal.buffer.active;
        const distanceFromBottom = Math.max(0, buffer.baseY - buffer.viewportY);
        return {
          distanceFromBottom,
          wasNearBottom: isNearBottomRef.current || distanceFromBottom <= NEAR_BOTTOM_THRESHOLD_ROWS,
        };
      })();
      // Where it was left, for the first replay after it was taken away; else the rows on screen now.
      // Lines that come in while this replay runs move its end, and not these rows.
      const left = terminalPlace(panel.id) ?? (scrollSnapshot.wasNearBottom ? undefined : placeOf(terminal));
      const restoreScrollPosition = () => {
        forgetTerminalPlace(panel.id);
        if (left && terminal.buffer.active.type === 'normal') {
          terminal.scrollToLine(lineOfPlace(terminal, left));
          isNearBottomRef.current = false;
          setShowScrollDown(true);
          return;
        }
        if (scrollSnapshot.wasNearBottom) {
          terminal.scrollToBottom();
          isNearBottomRef.current = true;
          setShowScrollDown(false);
          // The prompt is at the end of a grid taller than this window.
          if (sizeOwnerRef.current) terminalRef.current?.scrollTo({ top: terminalRef.current.scrollHeight });
          return;
        }

        const targetLine = Math.max(0, terminal.buffer.active.baseY - scrollSnapshot.distanceFromBottom);
        terminal.scrollToLine(targetLine);
        isNearBottomRef.current = false;
        setShowScrollDown(true);
      };

      // Fit BEFORE requesting state so the emulator serializes at the settled
      // width — resizing after getState would replay a stale-width snapshot,
      // and the normal-buffer path has no forced app redraw left to repair it.
      await resizePtyToFit();
      // Switching sessions can dispose this xterm while a resize reply is pending.
      if (xtermRef.current !== terminal) return;
      const state = await readSettledSnapshot(() => window.electronAPI.invoke('terminal:getState', panel.id), () => outputSeenRef.current);
      if (xtermRef.current !== terminal) return;
      const watching = isReadOnlyHost();
      sizesAnnouncedRef.current = state?.grid !== undefined;
      // A watching window draws the snapshot at the size it was drawn at, which the host sends with it.
      const grid = state?.grid;
      if (watching && isDrawableGrid(grid) && (terminal.cols !== grid.cols || terminal.rows !== grid.rows)) {
        terminal.resize(grid.cols, grid.rows);
      }
      if (isRemoteMode && !state && !watching) throw new Error('The host did not return this terminal snapshot.');
      setRefreshError(null);
      // A viewer that doesn't set the size can't ask the app to redraw, so its screen is replayed like a normal buffer's.
      const replayScreen = watching || sizeOwnerRef.current !== null;
      if (state?.isAlternateScreen && !replayScreen) {
        const restore = selectTerminalRestoreContent(state);
        if (terminal.buffer.active.type !== 'alternate' && restore && restore.source !== 'scrollback') {
          // The program's full-screen frame was never replayed into this
          // terminal (it still shows the normal buffer): replay the snapshot,
          // which also restores the modes it set, bracketed paste among them.
          terminal.reset();
          pendingReplayWritesRef.current += 1;
          await new Promise<void>((resolve) => {
            terminal.write(restore.content, () => {
              pendingReplayWritesRef.current -= 1;
              resolve();
            });
          });
          if (xtermRef.current !== terminal) return;
        } else {
          // The refresh must not leave the terminal disagreeing with the
          // program about bracketed paste: a paste would lose its markers.
          const bracketedPaste = selectTerminalBracketedPasteMode(state);
          if (bracketedPaste !== undefined && bracketedPaste !== terminal.modes.bracketedPasteMode) {
            await new Promise<void>((resolve) => {
              terminal.write(bracketedPaste ? '\x1b[?2004h' : '\x1b[?2004l', resolve);
            });
            if (xtermRef.current !== terminal) return;
          }
        }
        // Renderer refresh alone cannot repair an application frame that was
        // restored before the visible grid settled. Ask main for a forced resize
        // (single PTY row nudge) so the foreground app receives a real resize
        // notification and repaints at the settled grid.
        await resizePtyToFit(true);
        if (xtermRef.current !== terminal) return;
        if (terminal.rows > 0) {
          terminal.refresh(0, terminal.rows - 1);
        }
        restoreScrollPosition();
        return;
      }

      terminal.reset();
      const finishRefresh = async () => {
        restoreScrollPosition();
        // The old post-replay fit() invalidated WebGL via a dims change; after reordering
        // that fit is a same-size no-op, so an explicit refresh is needed for WebGL redraw
        if (terminal.rows > 0) terminal.refresh(0, terminal.rows - 1);
      };

      if (watching || state?.isAlternateScreen) {
        // Its first output, when someone starts it, replaces the line.
        notRunningRef.current = watching && !state;
        const content = state ? selectTerminalRestoreContent(state)?.content : '\x1b[90mThis tab is not running.\x1b[0m';
        if (content) await new Promise<void>((resolve) => { pendingReplayWritesRef.current += 1; terminal.write(content, () => { pendingReplayWritesRef.current -= 1; resolve(); }); });
      } else if (state?.scrollbackBuffer) {
        const content = Array.isArray(state.scrollbackBuffer)
          ? state.scrollbackBuffer.join('\n')
          : state.scrollbackBuffer;
        if (content) {
          pendingReplayWritesRef.current += 1;
          await new Promise<void>((resolve, reject) => {
            terminal.write(content, () => {
              pendingReplayWritesRef.current -= 1;
              void finishRefresh().then(resolve, reject);
            });
          });
          return;
        }
      }
      await finishRefresh();
    } catch (e) {
      setRefreshError(e instanceof Error ? e.message : 'The terminal snapshot could not be restored.');
      console.warn('[TerminalPanel] Failed to refresh terminal:', e);
    }
  }, [panel.id, resizePtyToFit, isRemoteMode]);

  // One replay at a time, whoever asks (activation, Refresh, a size change): two at once would
  // reset and write the same screen over each other. Each replay draws every size change made
  // before it ended, so it lifts their masks; the next replay takes its own before a frame paints.
  const refreshQueueRef = useRef<Promise<void>>(Promise.resolve());
  const runRefresh = useCallback((refresh: () => Promise<void>): Promise<void> => {
    const run = refreshQueueRef.current.then(refresh).finally(unmaskSizeChanges);
    refreshQueueRef.current = run.catch(() => {});
    return run;
  }, [unmaskSizeChanges]);

  const handleRefreshTerminal = useCallback(() => runRefresh(refreshTerminalNow), [runRefresh, refreshTerminalNow]);

  const handleManualRefresh = useCallback(() => runRefresh(async () => {
    const releaseMask = refreshMask.acquire();
    try {
      await refreshTerminalNow();
      await waitForNextPaint();
      await new Promise(resolve => setTimeout(resolve, TERMINAL_ACTIVATION_MASK_AFTER_PAINT_MS));
    } finally {
      releaseMask();
    }
  }), [runRefresh, refreshTerminalNow, refreshMask]);

  /** Replays the terminal at its new size behind the mask. */
  const redrawAtNewSize = useCallback(() => {
    void handleManualRefresh().catch(() => {});
  }, [handleManualRefresh]);

  const redrawAtNewSizeRef = useRef(redrawAtNewSize);
  useEffect(() => {
    redrawAtNewSizeRef.current = redrawAtNewSize;
  }, [redrawAtNewSize]);

  /** The person clicked or typed here while another screen set the size: this window takes it back. */
  const claimTerminalSize = useCallback(() => {
    if (!sizeOwnerRef.current || claimSizeRef.current || isReadOnlyHost()) return;
    claimSizeRef.current = true;
    redrawAtNewSize();
  }, [redrawAtNewSize]);

  useEffect(() => {
    if (!terminalInstance) return;
    const typed = terminalInstance.onKey(({ domEvent }) => { if (typesInto(domEvent)) claimTerminalSize(); });
    return () => typed.dispose();
  }, [terminalInstance, claimTerminalSize]);

  useEffect(() => window.electronAPI.events.onTerminalSize(size => {
    const terminal = xtermRef.current;
    if (size.panelId !== panel.id || !terminal) return;
    if (isReadOnlyHost()) {
      if (terminal.cols === size.cols && terminal.rows === size.rows) return;
      maskSizeChange();
      terminal.resize(size.cols, size.rows);
    } else {
      const mine = size.viewerId === TERMINAL_VISIBILITY_VIEWER_ID;
      const was = sizeOwnerRef.current;
      // Its own resize, which has already fitted the grid.
      if (mine && !was) return;
      // Covered from here: fitting this window again changes the grid too.
      if (mine) maskSizeChange();
      // Output keeps arriving while the tab is hidden, so the grid changes now either way.
      const changed = followSizeOwner(size);
      if (mine) followSizeOwner(null);
      else if (!changed && was) return;
    }
    // Replayed now wherever it is on screen; one out of sight replays when it is shown.
    if (panelVisible) {
      redrawAtNewSize();
      return;
    }
    needsFullActivationRefreshRef.current = true;
    hotActivationEligibleRef.current = false;
  }), [panel.id, panelVisible, followSizeOwner, redrawAtNewSize]);

  // Main restarted this tab's process in place (a failed Switch to chat, Resume). The old process took
  // this viewer's registration with it, so main holds the new launch's output as hidden until the tab
  // registers again. Register first, then rebuild from main's snapshot behind the loading overlay: now
  // when it is showing, otherwise at its next activation.
  useEffect(() => window.electronAPI.events.onTerminalRelaunched(data => {
    if (data.panelId !== panel.id) return;
    needsFullActivationRefreshRef.current = true;
    if (!effectiveVisible) return;
    void window.electronAPI.invoke('terminal:setVisibility', panel.id, true, TERMINAL_VISIBILITY_VIEWER_ID)
      .then(() => { if (activationVisible) return handleManualRefresh(); })
      .catch(error => console.warn('[TerminalPanel] Could not redraw the relaunched terminal:', error));
  }), [panel.id, effectiveVisible, activationVisible, handleManualRefresh]);

  useEffect(() => registerRemoteTerminalRestore(panel.id, async () => {
    if (!isRemoteMode) return;
    needsFullActivationRefreshRef.current = true;
    if (!activationVisible) return;
    await handleManualRefresh();
  }), [panel.id, isRemoteMode, activationVisible, handleManualRefresh]);

  // The owner's window decides a watched terminal's size. A host from before `terminal:size` says nothing when it changes: check while shown.
  useEffect(() => {
    if (!readOnly || !activationVisible || !isInitialized) return;
    const timer = setInterval(() => {
      const terminal = xtermRef.current;
      if (terminal && !sizesAnnouncedRef.current) void ownerGridChanged(panel.id, terminal).then((changed) => { if (changed && xtermRef.current === terminal) return handleManualRefresh(); });
    }, OWNER_GRID_CHECK_MS);
    return () => clearInterval(timer);
  }, [readOnly, activationVisible, isInitialized, panel.id, handleManualRefresh]);

  // Light repaint for pure-refocus activations (buffer is live, only pixels are
  // stale). Pattern: the theme effect's guarded refresh minus its unconditional
  // scrollToBottom. Snapshot/restore scroll around the fit, mirroring
  // handleRefreshTerminal's alt-screen path: fit() is a no-op when dims are
  // unchanged, but a refocus coinciding with a window resize reflows the buffer
  // and would otherwise shift a scrolled-up shell.
  const reconcileMountedTerminal = useCallback(async (): Promise<void> => {
    const terminal = xtermRef.current;
    if (!terminal) return;
    const buffer = terminal.buffer.active;
    const distanceFromBottom = Math.max(0, buffer.baseY - buffer.viewportY);
    const wasNearBottom = isNearBottomRef.current || distanceFromBottom <= NEAR_BOTTOM_THRESHOLD_ROWS;

    const followed = await resizePtyToFit();
    // A refocus refresh may finish after switching to another session's terminal.
    if (xtermRef.current !== terminal) return;
    if (followed) redrawAtNewSize();
    if (terminal.rows > 0) terminal.refresh(0, terminal.rows - 1);

    if (wasNearBottom) {
      terminal.scrollToBottom();
      isNearBottomRef.current = true;
      setShowScrollDown(false);
    } else {
      terminal.scrollToLine(Math.max(0, terminal.buffer.active.baseY - distanceFromBottom));
      isNearBottomRef.current = false;
      setShowScrollDown(true);
    }
  }, [resizePtyToFit, redrawAtNewSize]);

  const repaintTerminal = useCallback(() => {
    void reconcileMountedTerminal();
  }, [reconcileMountedTerminal]);

  // Maximize and restore resize this terminal in one step: refit behind the
  // loading overlay instead of the debounced, unmasked resize (P4).
  useEffect(() => onTerminalReflow(() => {
    if (!isActiveRef.current || !xtermRef.current) return;
    // The layout change that follows comes from a store and renders at once,
    // so the overlay must be on screen first, not a frame later. This refit
    // lets go of only its own claim, and a failed refit still lets go.
    let releaseMask = () => {};
    flushSync(() => {
      releaseMask = refreshMask.acquire();
      setOverlayVisible(true);
    });
    void (async () => {
      try {
        // Let the new layout (Allotment shows or hides panes) settle first.
        await waitForNextPaint();
        await waitForNextPaint();
        await resizePtyToFit();
        repaintTerminal();
        await waitForNextPaint();
      } catch (error) {
        console.warn('[TerminalPanel] Refit after maximize or restore failed:', error);
      } finally {
        releaseMask();
      }
    })();
  }), [resizePtyToFit, repaintTerminal, refreshMask]);

  const getDropdownPosition = useCallback((): DropdownPosition => {
    const container = terminalRef.current;
    const terminal = xtermRef.current;
    if (!container) return { x: 0, y: 0 };
    const rect = container.getBoundingClientRect();

    // Position near the cursor row. The dropdown's viewport clamping will
    // flip it above the cursor line if there isn't enough room below.
    if (terminal) {
      const cursorY = terminal.buffer.active.cursorY;
      const totalRows = terminal.rows;
      // Approximate row height from container height
      const rowHeight = rect.height / totalRows;
      return {
        x: rect.left + 16,
        y: rect.top + cursorY * rowHeight,
      };
    }

    // Fallback: bottom of terminal
    return {
      x: rect.left + 16,
      y: rect.bottom - 40,
    };
  }, []);

  // Initialize terminal only once when component first mounts
  // Keep it alive even when switching sessions
  // The initializer guards every post-await state update with `disposed`; its returned
  // resource cleanup is awaited by the synchronous effect teardown. React Doctor's
  // nested-function scan cannot follow that deferred cleanup contract.
  // react-doctor-disable-next-line react-doctor/effect-needs-cleanup, react-doctor/no-set-state-after-await-in-effect
  useEffect(() => {
    devLog.debug('[TerminalPanel] Initialization useEffect running, terminalRef:', terminalRef.current);

    if (!terminalRef.current) {
      devLog.debug('[TerminalPanel] Missing terminal ref, skipping initialization');
      return;
    }
    setInitError(null);
    setSignedOut(false);
    setIsInitialized(false);
    needsFullActivationRefreshRef.current = true;

    let terminal: Terminal | null = null;
    let fitAddon: FitAddon | null = null;
    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;
    let toastClearTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleToastClear = (delayMs: number) => {
      if (toastClearTimer) clearTimeout(toastClearTimer);
      toastClearTimer = setTimeout(() => {
        toastClearTimer = null;
        if (!disposed) setToastMessage(null);
      }, delayMs);
    };

    const initializeTerminal = async () => {
      try {
        devLog.debug('[TerminalPanel] Starting initialization for panel:', panel.id);

        // A retry can follow a missed one-shot cliReady event. Read the host's
        // persisted readiness instead of waiting for that event to fire again.
        if (initAttempt > 0 && isCliPanelRef.current) {
          const result = await window.electronAPI.panels.getSessionPanels(panel.sessionId);
          if (disposed) return;
          if (!result.success) throw new Error(result.error || 'Could not reload terminal state');
          const current = result.data?.find(candidate => candidate.id === panel.id);
          const readiness = decodeOptionalBoundary(current?.state.customState, boundary.object({
            isCliReady: boundary.optional(boundary.boolean),
          }));
          if (readiness?.isCliReady) setIsCliReady(true);
        }

        // Check if already initialized on backend
        const initialized = await window.electronAPI.invoke('panels:checkInitialized', panel.id);
        devLog.debug('[TerminalPanel] Panel already initialized?', initialized);

        // Store terminal state for THIS panel only (not in global variable)
        let terminalStateForThisPanel: TerminalRestoreState | null = null;

        if (!initialized && !isReadOnlyHost()) {
          // Initialize backend PTY process
          devLog.debug('[TerminalPanel] Initializing backend PTY process...');
          // Use workingDirectory and sessionId if available, but don't require them: main
          // starts the shell in the Pane's folder when none is sent.
          // Use actual container dimensions for PTY spawn (falls back to 80x30 on backend)
          const containerRect = terminalRef.current?.getBoundingClientRect();
          const estimatedCols = containerRect ? Math.floor(containerRect.width / 8) : undefined; // rough char width estimate
          const estimatedRows = containerRect ? Math.floor(containerRect.height / 17) : undefined; // rough char height estimate
          await window.electronAPI.invoke('panels:initialize', panel.id, {
            cwd: terminalRuntimeRef.current.workingDirectory || undefined,
            sessionId: terminalRuntimeRef.current.sessionId || terminalRuntimeRef.current.panelSessionId,
            cols: estimatedCols && estimatedCols >= 20 ? estimatedCols : undefined,
            rows: estimatedRows && estimatedRows >= 5 ? estimatedRows : undefined,
          });
          devLog.debug('[TerminalPanel] Backend PTY process initialized');
        } else if (initialized) {
          // Terminal is already initialized, get its state to restore scrollback
          devLog.debug('[TerminalPanel] Restoring terminal state from backend...');
          const terminalState = await window.electronAPI.invoke('terminal:getState', panel.id);
          if (terminalState && selectTerminalRestoreContent(terminalState)) {
            // We'll restore this to the terminal after it's created
            devLog.debug('[TerminalPanel] Found terminal restore state');
            // Store for restoration after terminal is created - LOCAL to this initialization
            terminalStateForThisPanel = terminalState;
          }
        }

        // FIX: Check if component was unmounted during async operation
        if (disposed) return;

        // Read terminal font config
        let terminalFontFamily = DEFAULT_TERMINAL_FONT_FAMILY;
        let terminalFontSize = DEFAULT_TERMINAL_FONT_SIZE;
        try {
          const configResult = await window.electronAPI.config.get();
          if (configResult?.data) {
            terminalFontFamily = configResult.data.terminalFontFamily || DEFAULT_TERMINAL_FONT_FAMILY;
            terminalFontSize = configResult.data.terminalFontSize || DEFAULT_TERMINAL_FONT_SIZE;
          }
        } catch {
          // Config read failed — use defaults
        }

        // FIX: Check if component was unmounted during async config read
        if (disposed) return;

        // Create XTerm instance
        devLog.debug('[TerminalPanel] Creating XTerm instance...');
        const initialFontFamily = buildTerminalFontFamily(terminalFontFamily);
        // Pasting, from the paste key and from a browser paste event alike (terminalPaste.ts).
        const pasteTarget: TerminalPasteTarget = {
          paste: text => terminal?.paste(text),
          sendInput: sendOwnInput,
          pasteFiles: files => pasteFilesRef.current?.(files),
          saveClipboardImage: async () => decodeOptionalBoundary(await window.electronAPI.invoke(
            'terminal:clipboard-paste-image',
            terminalRuntimeRef.current.sessionId || terminalRuntimeRef.current.panelSessionId
          ), terminalPasteImageResultSchema)?.filePath ?? null,
          isRemoteMode: () => terminalRuntimeRef.current.isRemoteMode,
          isCliPanel: () => isCliPanelRef.current,
          // The alternate screen counts before the main process has reported a full-screen program.
          isTuiActive: () => tuiActiveRef.current || terminal?.buffer.active.type === 'alternate',
          isBracketedPaste: () => terminal?.modes.bracketedPasteMode ?? false,
          isReadOnly: isReadOnlyHost,
          isLive: () => !disposed && terminal !== null,
          notify: message => {
            setToastMessage(message);
            scheduleToastClear(2500);
          },
        };

        // Keys go through the shared terminal key policy before xterm encodes them.
        terminal = createPaneTerminal({
          fontSize: terminalFontSize,
          fontFamily: initialFontFamily,
          theme: shownTerminalTheme(),
          scrollback: 2500,
          cursorBlink: false,
          cursorStyle: 'block',
          cursorWidth: 1,
          cursorInactiveStyle: isReadOnlyHost() ? 'none' : 'outline',
          allowTransparency: false,
          disableStdin: isReadOnlyHost(),
          scrollOnUserInput: true,
          scrollSensitivity: 1,
          altClickMovesCursor: true,
          drawBoldTextInBrightColors: true,
          rescaleOverlappingGlyphs: true,
          minimumContrastRatio: getMinimumContrastRatio(terminalRuntimeRef.current.highContrast),
          // OSC 8 hyperlinks: a click opens the page (Cmd/Ctrl-click in the other place), and
          // resting on one shows the link popover.
          linkHandler: {
            activate: (event, uri) => {
              if (uri.startsWith('pane://')) {
                void openPaneLink(uri).catch(error => console.error('[TerminalPanel] Failed to open Pane link:', error));
                return;
              }
              if (terminal) openTerminalLink(uri, panel.sessionId, event, terminal);
            },
            hover: (event, uri) => {
              if (!uri.startsWith('pane://')) hoverTerminalLink(uri, panel.sessionId, event);
            },
            leave: () => leaveLink(),
          },
        }, terminalKeyboardRef.current, {
          ...desktopTerminalHost(),
          state: () => ({
            shortcutsEnabled: keyboardShortcutsEnabledRef.current,
            isTuiActive: tuiActiveRef.current,
            isCliPanel: isCliPanelRef.current,
            findOpen: findOpenRef.current,
          }),
          copySelection: text => {
            void copyTerminalText(text).catch(() => {
              terminalRuntimeRef.current.handleClipboardError();
            });
          },
          paste: () => pasteFromApp(appPasteRequest(), pasteTarget.notify),
          clear: () => {
            xtermRef.current?.clear();
            if (!isReadOnlyHost()) window.electronAPI
              .invoke('terminal:clearScrollback', panel.id)
              .catch((error) => {
                console.warn('[TerminalPanel] Failed to persist scrollback clear:', error);
              });
          },
          sendInput: sendOwnInput,
          onDecision: (event, decision) => {
            // AltGr typing "@" (German AltGr+Q) is text: the @ picker skips this keystroke.
            if (event.type === 'keydown' && decision.owner === 'program' && isAltGrAtSign(event)) skipNextInterceptRef.current = true;
          },
        });
        setTerminalFontObservation(initialFontFamily);
        devLog.debug('[TerminalPanel] XTerm instance created:', !!terminal);

        fitAddon = new FitAddon();
        terminal.loadAddon(fitAddon);
        devLog.debug('[TerminalPanel] FitAddon loaded');

        // OSC 52 lets programs in the terminal (Claude Code, tmux, vim over ssh) copy
        // text. This renderer runs on the machine the user is at, so the text lands on
        // that clipboard even when the program runs on a remote host.
        // A disposed terminal never runs its replay callbacks, so start the count fresh.
        pendingReplayWritesRef.current = 0;
        terminal.parser.registerOscHandler(52, (data) => {
          const text = decodeOsc52Write(data);
          // Only while the user is in this window: output arriving in the background
          // cannot silently replace what they copied elsewhere.
          if (text && pendingReplayWritesRef.current === 0 && document.hasFocus()) {
            void copyTerminalText(text).catch(() => {
              terminalRuntimeRef.current.handleClipboardError();
            });
          }
          return true;
        });

        // FIX: Additional check before DOM manipulation
        if (terminalRef.current && !disposed) {
          devLog.debug('[TerminalPanel] Opening terminal in DOM element:', terminalRef.current);
          terminal.open(terminalRef.current);
          // Teardown must own this renderer even if a font/addon request never
          // settles; Retry reuses the container while abandoning this attempt.
          xtermRef.current = terminal;
          fitAddonRef.current = fitAddon;
          devLog.debug('[TerminalPanel] Terminal opened in DOM');
          // xterm takes keys from here on, but the input handler is attached
          // only after the awaits below. Hold early keys for it instead of
          // emitting them to no listener.
          const earlyInput: string[] = [];
          const earlyInputDisposable = terminal.onData(data => earlyInput.push(data));

          // Wait for fonts to load before fitting so xterm measures correct cell dimensions
          await Promise.all([
            document.fonts.load(`${terminalFontSize}px "${terminalFontFamily}"`).catch(() => {}),
            document.fonts.load(`${terminalFontSize}px "Symbols Nerd Font Mono"`).catch(() => {}),
          ]);
          if (disposed) return;
          // Never fit against a hidden/mid-layout container (display:none keep-alive
          // tabs measure 0×0): FitAddon resizes the grid with no floor, and background
          // PTY output then parses into a garbage-width buffer that reflow can't fix.
          // Keeping xterm's default grid matches the PTY's default cols; the one-time
          // full activation refresh rebuilds anything that still parsed mismatched.
          if (isReadOnlyHost()) {
            await adoptOwnerGrid(panel.id, terminal);
            if (disposed) return;
          } else if ((terminalRef.current?.getBoundingClientRect().width ?? 0) >= MIN_VIABLE_RECT_PX) {
            fitAddon.fit();
            devLog.debug('[TerminalPanel] FitAddon fitted');
          } else {
            needsFullActivationRefreshRef.current = true;
            devLog.debug('[TerminalPanel] Skipped mount fit (hidden container); armed full activation refresh');
          }
          terminal.options.theme = shownTerminalTheme();

          // Load WebLinksAddon for clickable URLs
          try {
            const { WebLinksAddon: WebLinksAddonImpl } = await import('@xterm/addon-web-links');
            if (!disposed) {
              const isMac = navigator.platform.toUpperCase().includes('MAC');
              // A click opens the URL (Cmd/Ctrl-click in the other place); resting on it shows the link popover.
              const webLinksAddon = new WebLinksAddonImpl((event, uri) => {
                if (terminal) openTerminalLink(uri, panel.sessionId, event, terminal);
              }, {
                hover: (event, uri) => hoverTerminalLink(uri, panel.sessionId, event),
                leave: () => leaveLink(),
              });
              terminal.loadAddon(webLinksAddon);
              webLinksAddonRef.current = webLinksAddon;
              const paneLinksAddon = new WebLinksAddonImpl((event, uri) => {
                if (isMac ? event.metaKey : event.ctrlKey) {
                  void openPaneLink(uri).catch(error => console.error('[TerminalPanel] Failed to open Pane link:', error));
                }
              }, { urlRegex: PANE_LINK_REGEX });
              terminal.loadAddon(paneLinksAddon);
              paneLinksAddonRef.current = paneLinksAddon;
              devLog.debug('[TerminalPanel] WebLinksAddon loaded for panel', panel.id);
            }
          } catch (e) {
            console.warn('[TerminalPanel] WebLinksAddon failed to load for panel', panel.id, ':', e);
            webLinksAddonRef.current = null;
          }

          // Load SerializeAddon for terminal snapshot persistence
          try {
            const { SerializeAddon: SerializeAddonImpl } = await import('@xterm/addon-serialize');
            if (!disposed) {
              const serializeAddon = new SerializeAddonImpl();
              terminal.loadAddon(serializeAddon);
              serializeAddonRef.current = serializeAddon;
              devLog.debug('[TerminalPanel] SerializeAddon loaded for panel', panel.id);
            }
          } catch (e) {
            console.warn('[TerminalPanel] SerializeAddon failed to load for panel', panel.id, ':', e);
            serializeAddonRef.current = null;
          }

          // Unicode 11 cell widths and the inline-image protocols, from the
          // same helper Mission Control tiles use: the agent cannot tell its
          // renderers apart, so they must not differ on either.
          const capabilities = await loadTerminalCapabilities(terminal, {
            label: `panel ${panel.id}`,
            images: true,
            isStale: () => disposed,
          });

          if (disposed) {
            capabilities.dispose();
            return;
          }
          capabilitiesRef.current = capabilities;
          setTerminalInstance(terminal);

          // Track scroll position with direction-based sticky behaviour.
          // Also snap to true bottom when the user scrolls close enough — xterm's mouse
          // wheel sometimes stops 1-2 lines short of baseY, leaving the prompt just
          // out of view. Snapping within a small threshold fixes the "can't reach input" feel.
          const terminalInstance = terminal;
          const SNAP_THRESHOLD = NEAR_BOTTOM_THRESHOLD_ROWS; // lines — for the "can't reach input" snap fix
          let prevDistFromBottom = 0;
          const scrollDisposable = terminalInstance.onScroll(() => {
            const buf = terminalInstance.buffer.active;
            const dist = buf.baseY - buf.viewportY;

            if (dist === 0) {
              // User is at the very bottom — enable sticky
              isNearBottomRef.current = true;
              setShowScrollDown(false);
            } else if (dist > prevDistFromBottom) {
              // User scrolled UP — they want to read history, disable sticky
              isNearBottomRef.current = false;
              setShowScrollDown(true);
            }
            // If scrolling down but not at bottom yet, leave sticky as-is
            // Note: programmatic writes may shift baseY and fire onScroll with changed dist.
            // The direction heuristic is not perfect for those events, but is correct
            // for the primary case (user mouse-wheel / trackpad scrolls).

            prevDistFromBottom = dist;

            // Snap: if user scrolled to within a few lines of bottom, go all the way
            // (fixes mouse wheel stopping 1-2 lines short of actual bottom)
            // Only snap if sticky is already engaged — don't re-engage for a user
            // who scrolled up and is scrolling back down manually.
            if (isNearBottomRef.current && dist > 0 && dist <= SNAP_THRESHOLD) {
              terminalInstance.scrollToBottom();
            }
          });

          const acknowledger = createTerminalOutputAcknowledger(bytes => {
            acknowledgeTerminalOutput(
              panel.id, bytes, currentPtyIdRef.current, terminalRuntimeRef.current.isRemoteMode, TERMINAL_VISIBILITY_VIEWER_ID,
            );
          });
          let pendingRenderStarted: number | undefined;
          const timingRenderDisposable = terminalTiming ? terminal.onRender(() => {
            if (pendingRenderStarted === undefined) return;
            terminalTiming?.record('outputRender', performance.now() - pendingRenderStarted);
            pendingRenderStarted = undefined;
          }) : undefined;

          // Snapshot persistence: see the active-to-inactive effect below and
          // the dispose-time snapshot in this effect's cleanup. The previous
          // 30 s interval was removed to stop hidden panels from doing a full
          // buffer walk + IPC payload once per half-minute for no visible gain.

          // Restore the active buffer for this panel. Full-screen TUIs render in
          // xterm's alternate buffer, so normal shell scrollback is not a valid
          // representation while alternate-screen mode is active.
          if (terminalStateForThisPanel) {
            const restore = selectTerminalRestoreContent(terminalStateForThisPanel);
            if (restore) {
              devLog.debug('[TerminalPanel] Restoring', restore.content.length, 'chars from', restore.source);
              pendingReplayWritesRef.current += 1;
              terminal.write(restore.content, () => {
                pendingReplayWritesRef.current -= 1;
              });
            }
            // Force WebGL renderer to redraw after buffer content changes.
            // Without this, macOS WebGL canvas shows stale/stuttered content until
            // a resize event (minimize/fullscreen) forces invalidation.
            // Same hidden-container guard as the mount fit: a 0-width fit would
            // mangle the grid.
            if (!isReadOnlyHost() && (terminalRef.current?.getBoundingClientRect().width ?? 0) >= MIN_VIABLE_RECT_PX) {
              if (!sizeOwnerRef.current) fitAddon.fit();
            }
          }

          // A browser paste event: the paste key (which asks the main process to paste;
          // see the host's `paste` above), right-click and Edit menu Paste, voice typing,
          // text another app injects. Attached on the container in CAPTURE phase so it
          // runs BEFORE xterm's textarea handler: a copied screenshot carries a
          // text/plain "[Image]" beside the bitmap, and xterm would paste that text.
          const handlePaste = (e: ClipboardEvent) => {
            // Read the content now: it is gone once the event has been handled.
            const content = clipboardContentFromEvent(e);
            e.stopPropagation();
            e.preventDefault();
            void pasteIntoTerminal(content, pasteTarget);
          };
          // Attach on the container in CAPTURE phase — fires before xterm's textarea
          // listener so we control whether an image or text is pasted.
          terminalRef.current.addEventListener('paste', handlePaste, { capture: true });

          // Handle drag-and-drop of files onto the terminal.
          //
          // Quirk: the old code only preventDefault'd when dataTransfer.types
          // contained exactly 'Files'. Chromium restricts access to types during
          // dragover on some platforms/versions, so that check could silently fail
          // mid-drag and the subsequent drop event would never reach us. We always
          // preventDefault on dragover now — harmless if the drop isn't a file,
          // and critical for letting the drop event fire when it is.
          const handleDragOver = (e: DragEvent) => {
            if (!e.dataTransfer) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = isReadOnlyHost() ? 'none' : 'copy';
          };
          // Save files on the terminal's host and paste each resolved path. Shared by
          // drag-and-drop, image paste and the upload button's file picker. The copies run
          // in resumable chunks with progress over the terminal, and keep going while
          // another Pane is shown: what lands meanwhile is pasted when this terminal is back.
          const pasteFiles = (files: File[]) => {
            if (!files.length || disposed || !terminal || isReadOnlyHost()) return;
            void uploadToTerminal(panel.id, files, {
              invoke: (channel, args) => window.electronAPI.invoke(channel, ...args),
              sessionId: terminalRuntimeRef.current.sessionId || terminalRuntimeRef.current.panelSessionId,
            });
          };
          const detachUploadPaste = attachTerminalPaste(panel.id, text => {
            if (!disposed && terminal) pasteTextIntoTerminal(text, pasteTarget);
          });
          pasteFilesRef.current = pasteFiles;
          pasteTextRef.current = text => pasteTextIntoTerminal(text, pasteTarget);
          const handleDrop = (e: DragEvent) => {
            e.preventDefault();
            pasteFiles(Array.from(e.dataTransfer?.files ?? []));
          };
          terminalRef.current.addEventListener('dragover', handleDragOver);
          terminalRef.current.addEventListener('drop', handleDrop);

          // Let the WebGL renderer finish painting before removing the loader overlay.
          // Without this, the loader disappears and the user briefly sees stale/blank
          // content before the fit() render completes (visible as a stutter on macOS).
          await waitForNextPaint();
          if (disposed) return;
          hotActivationEligibleRef.current = false;
          hotActivationPendingRef.current = false;
          setIsInitialized(true);
          devLog.debug('[TerminalPanel] Terminal initialization complete, isInitialized set to true');

          // Core write-and-ack: consume a raw output chunk for this panel.
          const writeAndAck = (output: string) => {
            if (!terminal || disposed) return;
            if (notRunningRef.current) {
              notRunningRef.current = false;
              terminal.reset();
            }
            const writeStarted = terminalTiming ? performance.now() : 0;
            terminal.write(output, () => {
              if (disposed) return;
              if (terminalTiming) {
                terminalTiming.record('outputParse', performance.now() - writeStarted);
                pendingRenderStarted ??= writeStarted;
              }
              markPanelOutput(panel.id);
              // Ack AFTER xterm has parsed the data — proper backpressure
              acknowledger.acknowledge(output);
              // Read scroll position LIVE after parsing, not before write —
              // avoids stale shouldSnap=true yanking user back to bottom
              // xterm's scrollToBottom refreshes every viewport row even for a
              // zero-distance scroll. Preserve its dirty-row repaint for CLI
              // typing echoes that already leave the viewport at the bottom.
              if (
                isNearBottomRef.current && terminal
                && terminal.buffer.active.viewportY !== terminal.buffer.active.baseY
              ) {
                terminal.scrollToBottom();
              }
            });
          };

          // `terminal:output` is the single byte source for every panel,
          // ptyHost or not.
          const outputHandler = (data: import('../../../../shared/types/panels').TerminalOutputEvent) => {
            if ('panelId' in data && data.panelId === panel.id) {
              outputSeenRef.current += 1;
              writeAndAck(data.output);
            }
            // Ignore session terminal output, which has no panelId.
          };
          const unsubscribeOutput = window.electronAPI.events.onTerminalOutput(outputHandler);
          devLog.debug('[TerminalPanel] Subscribed to terminal output events for panel:', panel.id);

          // Detect full-screen TUI apps (vim, htop, etc.) via alternate screen buffer.
          // This is universal — all well-behaved TUI apps enter alternate screen via
          // \x1b[?1049h and leave via \x1b[?1049l. No hardcoded app list needed.
          const unsubscribeAltScreen = window.electronAPI.events.onTerminalAlternateScreen((data: { panelId: string; active: boolean }) => {
            if (data.panelId === panel.id) {
              tuiActiveRef.current = data.active;
            }
          });

          // Initialize TUI mode for already-running programs (e.g. vim was
          // left open and the panel remounted).
          window.electronAPI.invoke('terminal:getAltScreenState', panel.id)
            .then((info: { isAlternateScreen: boolean } | null) => {
              if (disposed || !info) return;
              tuiActiveRef.current = info.isAlternateScreen;
            })
            .catch(() => { /* terminal may not exist yet — ignore */ });

          // Handle terminal process exit
          const unsubscribeExited = window.electronAPI.events.onTerminalExited((data: { sessionId: string; panelId: string; exitCode: number; signal: number | null }) => {
            if (data.panelId === panel.id) {
              // Reset TUI passthrough so Pane shortcuts work again on the dead terminal
              tuiActiveRef.current = false;
              if (terminal && !disposed) {
                // Detect crash signals: SIGABRT(6), SIGBUS(7), SIGSEGV(11)
                const crashSignals = new Map([[6, 'SIGABRT'], [7, 'SIGBUS'], [11, 'SIGSEGV']]);
                const crashSignalName = data.signal ? crashSignals.get(data.signal) : null;

                if (crashSignalName) {
                  terminal.write(`\r\n\x1b[91m[Process crashed: ${crashSignalName}]\x1b[0m\r\n`);
                  terminal.write(`\x1b[33m  Your system may be under memory pressure — check RAM usage.\x1b[0m\r\n`);
                } else {
                  terminal.write(`\r\n\x1b[90m[Process exited with code ${data.exitCode}]\x1b[0m\r\n`);
                }
              }
            }
          });

          // Subscribe to live terminal font updates from Settings
          const unsubscribeFontUpdate = window.electronAPI.events.onTerminalFontUpdated((data: { terminalFontFamily: string; terminalFontSize: number }) => {
            if (!terminal || disposed) return;
            const userFont = data.terminalFontFamily || DEFAULT_TERMINAL_FONT_FAMILY;
            const newFontFamily = buildTerminalFontFamily(userFont);
            const newFontSize = data.terminalFontSize || DEFAULT_TERMINAL_FONT_SIZE;
            if (terminal.options.fontFamily !== newFontFamily || terminal.options.fontSize !== newFontSize) {
              // Wait for the new font to load before applying, so xterm measures correct cell dimensions
              Promise.all([
                document.fonts.load(`${newFontSize}px "${userFont}"`).catch(() => {}),
                document.fonts.load(`${newFontSize}px "Symbols Nerd Font Mono"`).catch(() => {}),
              ]).then(() => {
                if (!terminal || disposed) return;
                terminal.options.fontFamily = newFontFamily;
                setTerminalFontObservation(newFontFamily);
                terminal.options.fontSize = newFontSize;
                // Hidden-container guard (see mount fit): defer to the activation fit
                if (fitAddon && !isReadOnlyHost() && !sizeOwnerRef.current && (terminalRef.current?.getBoundingClientRect().width ?? 0) >= MIN_VIABLE_RECT_PX) {
                  fitAddon.fit();
                }
              });
            }
          });

          // Create interceptor for @ mentions and future trigger handlers
          const interceptor = new TerminalInterceptor({
            onStateChange: (state) => setInterceptorState(state.active ? state : null),
            onFlush: (data) => sendTerminalInput(panel.id, data),
            characterBeforeCursor: () => {
              const buffer = terminal?.buffer.active;
              const line = buffer?.getLine(buffer.baseY + buffer.cursorY)?.translateToString(false, 0, buffer.cursorX);
              return line?.at(-1) ?? '';
            },
          });
          interceptorRef.current = interceptor;

          // Register @ handler for terminal scrollback copy
          const effectiveSessionId = terminalRuntimeRef.current.sessionId || terminalRuntimeRef.current.panelSessionId;

          const getTerminals = async (): Promise<TerminalSuggestion[]> => {
            const allPanels = usePanelStore.getState().getSessionPanels(effectiveSessionId);
            const terminalPanels = allPanels.filter(p => p.type === 'terminal' && p.id !== panel.id);
            const suggestions = await Promise.all(terminalPanels.map(async (p) => {
              const resp = await window.electronAPI.invoke('terminal:getScrollbackClean', p.id, 20);
              let preview: string[] = ['(no output)'];
              if (resp?.success && resp.data?.content) {
                // Clean preview: filter blank lines, trim whitespace, take last 3
                preview = resp.data.content
                  .split('\n')
                  .map((l: string) => l.trim())
                  .filter((l: string) => l.length > 0)
                  .slice(-3);
                if (preview.length === 0) preview = ['(no output)'];
              }
              return { panelId: p.id, title: p.title, preview };
            }));
            return suggestions;
          };

          const handleCopy = async (targetPanelId: string, lines: number, mode: 'raw' | 'embed') => {
            try {
              if (mode === 'embed') {
                // Embed mode: save to file, insert path reference
                const response = await window.electronAPI.invoke(
                  'terminal:save-scrollback',
                  targetPanelId,
                  effectiveSessionId,
                  lines,
                );
                if (response?.success && response.data && terminal && !disposed) {
                  terminal.paste(response.data.filePath);
                  setToastMessage(`Embedded ${response.data.lineCount} lines from ${response.data.panelTitle}`);
                } else {
                  setToastMessage('Failed — no scrollback available');
                }
              } else {
                // Raw mode: paste clean text directly into terminal
                const response = await window.electronAPI.invoke(
                  'terminal:getScrollbackClean',
                  targetPanelId,
                  lines,
                );
                if (response?.success && response.data && terminal && !disposed) {
                  pasteTextIntoTerminal(response.data.content, pasteTarget);
                  setToastMessage(`Pasted ${response.data.lineCount} lines from ${response.data.panelTitle}`);
                } else {
                  setToastMessage('Failed — no scrollback available');
                }
              }
            } catch {
              setToastMessage('Failed to paste scrollback');
            }
            scheduleToastClear(2000);
          };

          interceptor.registerHandler('@', createAtTerminalHandler({
            sessionId: effectiveSessionId,
            currentPanelId: panel.id,
            getTerminals,
            hasOtherTerminals: () => {
              const allPanels = usePanelStore.getState().getSessionPanels(effectiveSessionId);
              return allPanels.filter(p => p.type === 'terminal' && p.id !== panel.id).length > 0;
            },
            isEnabled: () => useConfigStore.getState().config?.terminalReferencesEnabled !== false,
            onCopy: handleCopy,
            onStateChange: () => interceptor.notifyStateChange(),
            onForceCancel: () => interceptor.forceCancel(),
            getPreference: (key: string) => API.preferences.get(key).catch(() => null),
            setPreference: (key: string, value: string) => {
              void API.preferences.set(key, value).catch(error => console.error('[TerminalPanel] Failed to save preference:', error));
            },
          }));

          // Handle terminal input — route through interceptor first
          const handleInput = (data: string) => {
            if (data === '\r' && isCliPanelRef.current) startSendPrompt(panel.id);
            // Skip interception for AltGr-produced @ (e.g. German keyboard)
            if (skipNextInterceptRef.current) {
              skipNextInterceptRef.current = false;
              sendTerminalInput(panel.id, data);
              return;
            }
            const result = interceptor.handleInput(data);
            if (!result.consumed) {
              sendTerminalInput(panel.id, data);
            }
          };
          earlyInputDisposable.dispose();
          earlyInput.forEach(handleInput);
          const inputDisposable = terminal.onData(handleInput);

          // Handle resize — delegates to the guarded resizePtyToFit (single resize path)
          // Debounce so fit() only fires after transitions settle (300ms sidebar animations)
          let resizeTimer: ReturnType<typeof setTimeout> | null = null;
          const debouncedResize = () => {
            if (resizeTimer) clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
              if (disposed) return;
              void terminalRuntimeRef.current.resizePtyToFit().then(followed => { if (followed && !disposed) redrawAtNewSizeRef.current(); });
            }, 150);
          };

          resizeObserver = new ResizeObserver(() => {
            if (isActiveRef.current) {  // Only resize when panel is active
              debouncedResize();
            }
          });

          resizeObserver.observe(terminalRef.current);

          // FIX: Return comprehensive cleanup function
          const terminalElement = terminalRef.current;
          return () => {
            disposed = true;
            interceptor.dispose();
            interceptorRef.current = null;
            acknowledger.dispose();
            resizeObserver?.disconnect();
            resizeObserver = null;
            if (resizeTimer) clearTimeout(resizeTimer);
            unsubscribeOutput();
            unsubscribeAltScreen();
            unsubscribeExited();
            unsubscribeFontUpdate();
            inputDisposable.dispose();
            timingRenderDisposable?.dispose();
            scrollDisposable.dispose();
            terminalElement?.removeEventListener('paste', handlePaste, { capture: true });
            terminalElement?.removeEventListener('dragover', handleDragOver);
            terminalElement?.removeEventListener('drop', handleDrop);
            if (pasteFilesRef.current === pasteFiles) {
              pasteFilesRef.current = null;
              pasteTextRef.current = null;
            }
            detachUploadPaste();
          };
        }
      } catch (error) {
        console.error('Failed to initialize terminal:', error);
        if (!disposed) {
          setSignedOut(ipcErrorCode(error) === 'ACCOUNT_SIGNED_OUT');
          setInitError(ipcErrorMessage(error, 'Unknown error'));
        }
      }
    };

    const cleanupPromise = initializeTerminal();

    // Only dispose when component is actually unmounting (panel deleted)
    // Not when just switching tabs
    return () => {
      disposed = true;
      if (toastClearTimer) clearTimeout(toastClearTimer);
      resizeObserver?.disconnect();
      resizeObserver = null;
      hotActivationEligibleRef.current = false;
      hotActivationPendingRef.current = false;

      // Synchronously push hidden cadence so backgrounded-session unmount
      // and unmount-during-init both reliably reach main. The inner cleanup
      // below is deferred via cleanupPromise.then(...) and may never run if
      // unmount happens before init resolves.
      window.electronAPI.invoke('terminal:setVisibility', panel.id, false, TERMINAL_VISIBILITY_VIEWER_ID);

      // Clean up async initialization
      cleanupPromise.then(cleanupFn => cleanupFn?.());

      // Dispose WebGL addon
      if (webglAddonRef.current) {
        try { webglAddonRef.current.dispose(); } catch { /* ignore */ }
        webglAddonRef.current = null;
      }

      // Dispose WebLinks addon
      if (webLinksAddonRef.current) {
        try { webLinksAddonRef.current.dispose(); } catch { /* ignore */ }
        webLinksAddonRef.current = null;
      }
      if (paneLinksAddonRef.current) {
        try { paneLinksAddonRef.current.dispose(); } catch { /* ignore */ }
        paneLinksAddonRef.current = null;
      }

      // A few rows short of the end is at the end, here as everywhere else.
      if (xtermRef.current && !isNearBottomRef.current) keepTerminalPlace(panel.id, xtermRef.current);

      // Save serialized terminal snapshot before disposing
      if (serializeAddonRef.current && xtermRef.current && !isReadOnlyHost()) {
        try {
          const serialized = serializeAddonRef.current.serialize();
          window.electronAPI.invoke('terminal:saveSnapshot', panel.id, serialized);
        } catch (e) {
          console.warn('[TerminalPanel] Failed to save serialized snapshot:', e);
        }
      }

      // Dispose SerializeAddon
      if (serializeAddonRef.current) {
        try { serializeAddonRef.current.dispose(); } catch { /* ignore */ }
        serializeAddonRef.current = null;
      }

      // Dispose the shared capability addons (Unicode 11, images)
      capabilitiesRef.current?.dispose();
      capabilitiesRef.current = null;

      // Dispose XTerm instance only on final unmount
      if (xtermRef.current) {
        const terminalToDispose = xtermRef.current;
        try {
          devLog.debug('[TerminalPanel] Disposing terminal for panel:', panel.id);
          terminalToDispose.dispose();
        } catch (e) {
          console.warn('Error disposing terminal:', e);
        }
        xtermRef.current = null;
        setTerminalInstance((current) => current === terminalToDispose ? null : current);
      }
      
      if (fitAddonRef.current) {
        try {
          fitAddonRef.current.dispose();
        } catch (e) {
          console.warn('Error disposing fit addon:', e);
        }
        fitAddonRef.current = null;
      }
      
      setIsInitialized(false);
    };
  }, [panel.id, initAttempt]); // Reinitialize only for a different panel or an explicit retry.

  // Shared activation refresh for both power modes: fires on tab activation and
  // window refocus (activationVisible = panelVisible && windowFocused). Initial,
  // remounted, output-gated, and recovery activations stay on full reset+replay.
  // A same-session activation can use fit/reconcile/refresh (masked only when
  // the fit would change the grid) only when this exact mounted xterm
  // previously completed the full path and output remained ungated.
  // Performance-mode refocus of any duration stays a silent repaint.
  // Declared after WebGL policy effects so the delayed backstop covers attach races.
  // Showing the tab, or coming back to the window, is using the terminal here: its first fit takes the
  // size. Kept apart from the refresh below, which also re-runs when nobody switched to anything.
  useLayoutEffect(() => {
    if (!isInitialized || !activationVisible) return;
    claimSizeRef.current = true;
    if (!sizeOwnerRef.current) return;
    needsFullActivationRefreshRef.current = true;
    hotActivationEligibleRef.current = false;
  }, [isInitialized, activationVisible]);

  useLayoutEffect(() => {
    if (!isInitialized || !fitAddonRef.current || !xtermRef.current) return;
    if (!activationVisible) {
      // Battery saver gates output, so refocus must rebuild from main. Panel
      // hides may retain a hot-path candidate captured by the WebGL policy effect
      // when this exact xterm stayed live.
      if (useBatterySaverTerminalVisibility) {
        needsFullActivationRefreshRef.current = true;
        hotActivationEligibleRef.current = false;
        hotActivationPendingRef.current = false;
      }
      return;
    }

    // A hot activation is narrowly limited to panel hide/show in performance
    // mode after this mounted xterm previously completed a full refresh. Initial
    // construction, remounts, output gating, and recovery paths remain full.
    const hotActivation = !useBatterySaverTerminalVisibility
      && hotActivationPendingRef.current
      && hotActivationEligibleRef.current;
    hotActivationPendingRef.current = false;
    const keptWebglReleased = keptWebglReleasedRef.current;
    keptWebglReleasedRef.current = false;
    const fullRefresh = !hotActivation && (useBatterySaverTerminalVisibility || needsFullActivationRefreshRef.current);

    // Full activations stay behind the opaque mask. A hot activation does too
    // unless fitting now would keep the current grid (same container and cell
    // size) and its kept WebGL renderer survived: then there is no refit or new
    // context to hide, and the live buffer shows as is.
    const proposed = hotActivation ? fitAddonRef.current?.proposeDimensions() : undefined;
    const fitIsNoOp = !!proposed && proposed.cols === xtermRef.current?.cols && proposed.rows === xtermRef.current?.rows;
    const masked = fullRefresh || (hotActivation && (!fitIsNoOp || keptWebglReleased));
    const releaseMask = masked ? refreshMask.acquire() : () => {};

    let lastWidth = 0;
    let retries = 0;
    const MAX_RETRIES = 10;

    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let delayedRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    let hideOverlayTimer: ReturnType<typeof setTimeout> | null = null;

    const focusAfterActivation = () => {
      if (!autoFocus || findBarHasFocus(panel.id)) return;
      const active = document.activeElement;
      if (keepsFocusOnActivation(active, active !== focusWhenShownRef.current)) return;
      xtermRef.current?.focus();
    };

    const fitAndRefresh = () => {
      if (cancelled || !fitAddonRef.current || !xtermRef.current || !terminalRef.current) return;

      const containerWidth = terminalRef.current.clientWidth;
      // If width is still changing or below viable threshold, the reflow isn't done — retry
      if ((containerWidth < MIN_VIABLE_RECT_PX || containerWidth !== lastWidth) && retries < MAX_RETRIES) {
        lastWidth = containerWidth;
        retries++;
        retryTimer = setTimeout(fitAndRefresh, 50);
        return;
      }

      // Never settled at a viable size — bail; the ResizeObserver finishes the job
      // once layout settles. Leave the ref armed so the next activation retries full.
      if (containerWidth < MIN_VIABLE_RECT_PX) {
        forwardToMainLog('warn', `[TerminalPanel] Activation refresh bailed for panel ${panel.id}: container ${containerWidth}px`);
        releaseMask();
        if (fullRefresh) focusAfterActivation();
        return;
      }

      void document.fonts.ready.then(async () => {
        if (cancelled || !fitAddonRef.current || !xtermRef.current) return;

        const depth = fullRefresh ? 'full' : hotActivation ? 'hot' : 'light';
        forwardToMainLog('info', `[TerminalPanel] Activation depth for panel ${panel.id}: ${depth}`);

        if (fullRefresh) {
          // Consume the flag only when the full refresh actually executes, so a
          // bail or an activate-then-blur cancellation leaves it armed.
          needsFullActivationRefreshRef.current = false;
          await handleRefreshTerminal();
          hotActivationEligibleRef.current = !useBatterySaverTerminalVisibility;
        } else if (hotActivation) {
          await reconcileMountedTerminal();
        } else {
          repaintTerminal();
        }
        await waitForNextPaint();
        if (cancelled) return;
        // Masked activations report from the overlay linger timer when the mask lifts.
        if (!masked) markPaneTerminalShown(panel.sessionId);

        if (fullRefresh || hotActivation) focusAfterActivation();

        delayedRefreshTimer = setTimeout(() => {
          void (async () => {
            if (cancelled || !fitAddonRef.current || !xtermRef.current || !terminalRef.current) return;
            forwardToMainLog('info', `[TerminalPanel] Delayed activation refresh for panel ${panel.id}`);
            if (fullRefresh) await handleRefreshTerminal();
            else if (hotActivation) await reconcileMountedTerminal();
            else repaintTerminal();
            if (!hotActivation) return;
            await waitForNextPaint();
            if (cancelled) return;
            // The live buffer has now completed both reconciles and the delayed
            // paint. The overlay's own linger still shields presentation; adding
            // the full-replay settle timer here only delays an already hot view.
            releaseMask();
          })();
        }, REFOCUS_DELAYED_REFRESH_MS);

        if (fullRefresh) {
          // Full refresh keeps the historical mask timing. Hot activation keeps
          // the mask through its delayed fit/reconcile/refresh backstop above.
          hideOverlayTimer = setTimeout(() => {
            if (!cancelled) releaseMask();
          }, TERMINAL_ACTIVATION_MASK_AFTER_PAINT_MS);
        }
      });
    };

    const animationFrame = requestAnimationFrame(fitAndRefresh);

    return () => {
      cancelled = true;
      cancelAnimationFrame(animationFrame);
      if (retryTimer) clearTimeout(retryTimer);
      if (delayedRefreshTimer) clearTimeout(delayedRefreshTimer);
      if (hideOverlayTimer) clearTimeout(hideOverlayTimer);
      releaseMask();
    };
  }, [activationVisible, panelVisible, useBatterySaverTerminalVisibility, panel.id, panel.sessionId, isInitialized, autoFocus, handleRefreshTerminal, reconcileMountedTerminal, repaintTerminal, forwardToMainLog, refreshMask]);

  useEffect(() => {
    const terminal = xtermRef.current;
    if (!terminal) return;
    const buffer = terminal.buffer.active;
    const distanceFromBottom = Math.max(0, buffer.baseY - buffer.viewportY);
    const wasNearBottom = isNearBottomRef.current || distanceFromBottom <= NEAR_BOTTOM_THRESHOLD_ROWS;
    const newTheme = shownTerminalTheme();
    terminal.options.theme = newTheme;
    terminal.options.minimumContrastRatio = getMinimumContrastRatio(highContrast);
    const rows = terminal.rows;
    if (rows > 0) {
      terminal.refresh(0, rows - 1);
      if (wasNearBottom) {
        terminal.scrollToBottom();
        isNearBottomRef.current = true;
        setShowScrollDown(false);
      } else {
        terminal.scrollToLine(Math.max(0, terminal.buffer.active.baseY - distanceFromBottom));
        isNearBottomRef.current = false;
        setShowScrollDown(true);
      }
    }
  }, [themeRevision, highContrast]);


  // Handle missing session context (show after all hooks have been called)
  if (!sessionContext) {
    return (
      <div className="flex items-center justify-center h-full text-red-500">
        Pane context not available
      </div>
    );
  }

  // Always render the terminal div to keep XTerm instance alive
  const retryInit = () => setInitAttempt(attempt => attempt + 1);
  const initFailure = <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-text-secondary">
    <p role="alert">Terminal could not load: {initError}</p>
    <button type="button" className="rounded bg-surface-secondary px-3 py-2 text-text-primary" onClick={retryInit}>Retry</button>
  </div>;

  return (
    <div
      ref={setTerminalSurfaceRef}
      data-pane-part="terminal"
      data-terminal-panel-id={panel.id}
      className="h-full w-full relative group/terminal"
      onMouseMove={onMouseMove}
      onPointerDownCapture={claimTerminalSize}
      onPasteCapture={claimTerminalSize}
      onCompositionStartCapture={claimTerminalSize}
    >
      {/* ph-no-capture keeps xterm out of session recordings: its WebGL canvas
          never replays, and replaying scrollback rewrites the scrollbar
          slider's style thousands of times, which the recorder would serialize. */}
      <div ref={terminalRef} className={`ph-no-capture h-full w-full${readOnly ? ' overflow-auto' : ''}`} data-terminal-font={terminalFontObservation} data-window-focused={windowFocused ? "true" : "false"} />
      {/* The bottom lines lie over the terminal's last rows and never resize it (no refit). */}
      <div className="absolute bottom-0 inset-x-0 z-30">
        {!readOnly && sizeOwner && <TerminalSizeOwnerLine label={sizeOwner.label} onFit={claimTerminalSize} />}
        {!readOnly && <TerminalDictationLine dictation={dictation} />}
        {refreshError && <div role="status" className="bg-surface-secondary px-3 py-2 text-xs text-text-secondary">
          Terminal restoration needs attention: {refreshError}
          <button type="button" className="ml-3 text-text-primary" onClick={() => void handleManualRefresh()}>Retry snapshot</button>
        </div>}
      </div>

      {/* Pane find bar: overlays the terminal, never resizes it (no refit); sits below the toolbar (top-1, h-6) */}
      <FindBar panelId={panel.id} className="top-8 right-3" />

      {/* Terminal toolbar: compact, revealed on hover or keyboard focus, and kept in view while this terminal dictates */}
      {isInitialized && (
        <div className={`absolute top-1 right-4 z-30 flex items-center group-hover/terminal:opacity-100 group-hover/terminal:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto transition-opacity ${dictation.phase === 'idle' ? 'opacity-0 pointer-events-none' : 'opacity-100 pointer-events-auto'}`}>
          {!readOnly && <TerminalDictationMic dictation={dictation} onPressed={() => xtermRef.current?.focus()} />}
          <input
            ref={uploadInputRef}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              pasteFilesRef.current?.(Array.from(e.target.files ?? []));
              e.target.value = '';
              xtermRef.current?.focus();
            }}
          />
          <button
            type="button"
            onClick={() => uploadInputRef.current?.click()}
            className={`needs-full-access ${TERMINAL_TOOLBAR_BUTTON}`}
            title="Upload files"
          >
            <span className={TERMINAL_TOOLBAR_CHIP}><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M6 8V2" />
              <path d="M3.5 4.5L6 2l2.5 2.5" />
              <path d="M2 8.5v1.5h8V8.5" />
            </svg></span>
          </button>
          <button
            type="button"
            onClick={() => { void handleManualRefresh(); }}
            className={TERMINAL_TOOLBAR_BUTTON}
            title="Refresh terminal"
          >
            <span className={TERMINAL_TOOLBAR_CHIP}><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M1.5 2v3h3" />
              <path d="M10.5 10v-3h-3" />
              <path d="M9.25 4.5A3.75 3.75 0 0 0 3 3.15L1.5 5" />
              <path d="M2.75 7.5A3.75 3.75 0 0 0 9 8.85L10.5 7" />
            </svg></span>
          </button>
          <button
            type="button"
            onClick={() => xtermRef.current?.scrollToTop()}
            className={TERMINAL_TOOLBAR_BUTTON}
            title="Scroll to top"
          >
            <span className={TERMINAL_TOOLBAR_CHIP}><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 7L6 4L9 7" />
            </svg></span>
          </button>
          <button
            type="button"
            onClick={() => {
              xtermRef.current?.scrollToBottom();
              isNearBottomRef.current = true;
            }}
            className={TERMINAL_TOOLBAR_BUTTON}
            title="Scroll to bottom"
          >
            <span className={TERMINAL_TOOLBAR_CHIP}><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 5L6 8L9 5" />
            </svg></span>
          </button>
        </div>
      )}

      {/* Jump-to-bottom pill — appears when scrolled up */}
      {showScrollDown && isInitialized && (
        <button
          onClick={() => {
            xtermRef.current?.scrollToBottom();
            isNearBottomRef.current = true;
            setShowScrollDown(false);
          }}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 z-30 flex items-center justify-center w-7 h-7 rounded-full bg-[color-mix(in_srgb,var(--color-text-primary)_6%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-text-primary)_8%,transparent)] text-text-tertiary hover:text-text-secondary transition-colors duration-150"
          title="Jump to bottom"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 6L7 9L10 6" />
          </svg>
        </button>
      )}

      {(overlayVisible || initError) && (
        // The terminal's own background, so lifting the mask changes nothing but the text.
        <div className={`absolute inset-0 z-10 bg-[var(--color-terminal-bg)]${maskFading ? ' skeleton-fade-out' : ''}`} data-testid="terminal-activation-mask" role={initError ? undefined : 'status'} aria-label={initError ? undefined : 'Loading terminal'}>
          {initError && signedOut ? <AccountSignedOutCard panel={panel} fallback={initFailure} onRetry={retryInit} /> : initError ? initFailure : !revealed && (firstLoad.holding || skeletonSeen) && <TerminalSkeleton chain={panel.sessionId} />}
        </div>
      )}


      {/* Terminal link overlays */}
      <TerminalLinkTooltip
        visible={tooltip.visible}
        x={tooltip.x}
        y={tooltip.y}
        linkText={tooltip.text}
        hint={tooltip.hint}
      />

      <TerminalPopover
        visible={filePopover.visible}
        x={filePopover.x}
        y={filePopover.y}
        onClose={closeFilePopover}
      >
        <PopoverButton onClick={handleOpenInEditor} disabled={filePopover.relativePath === null}>
          <span className="flex items-center gap-2">
            <FileEdit className="w-4 h-4" />
            Open in Editor
          </span>
        </PopoverButton>
        {filePopover.relativePath === null && (
          <p className="px-3 py-1 text-xs text-text-secondary">
            {filePopover.absolutePath ? 'Outside this worktree' : 'Home directory unavailable'}
          </p>
        )}
        <PopoverButton
          onClick={handleShowInExplorer}
          disabled={isRemoteMode || !filePopover.absolutePath}
          title={isRemoteMode ? 'Only available in local mode' : undefined}
        >
          <span className="flex items-center gap-2">
            <FolderOpen className="w-4 h-4" />
            Show in Explorer{isRemoteMode ? ' (local only)' : ''}
          </span>
        </PopoverButton>
      </TerminalPopover>

      <SelectionPopover
        visible={selectionPopover.visible}
        x={selectionPopover.x}
        y={selectionPopover.y}
        text={selectionPopover.text}
        terminal={terminalInstance}
        panelTitle={panel.title}
        workingDirectory={pathContext?.workingDirectory ?? workingDirectory}
        homeDirectory={pathContext?.homeDirectory ?? undefined}
        sessionId={panel.sessionId}
        isRemoteMode={isRemoteMode}
        onOpenInBrowser={handleOpenInBrowser}
        onClose={closeSelectionPopover}
      />

      {/* Terminal interceptor overlays */}
      {interceptorState && (
        <InterceptorDropdown
          visible={interceptorState.active}
          terminals={interceptorState.handlerState?.terminals ?? []}
          selectedIndex={interceptorState.handlerState?.selectedIndex ?? -1}
          lineCountPresetIndex={interceptorState.handlerState?.lineCountPresetIndex ?? 0}
          pasteMode={interceptorState.handlerState?.pasteMode ?? 'raw'}
          filterText={interceptorState.buffer}
          position={getDropdownPosition()}
        />
      )}
      <HostUploadList items={hostUploads.items} onCancel={hostUploads.cancel} />
      {toastMessage && (
        <InterceptorToast
          visible={!!toastMessage}
          message={toastMessage}
          onHide={() => setToastMessage(null)}
        />
      )}
    </div>
  );
});

TerminalPanel.displayName = 'TerminalPanel';

export default TerminalPanel;
